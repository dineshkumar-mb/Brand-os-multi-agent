import crypto from "crypto";
import os from "os";
import path from "path";
import {
  Platform,
  PublishMode,
  PublicationState,
  PublicationAggregateOutcome,
  SubOperationStatuses,
  buildScheduleSlotKey,
  computeContentFingerprints,
  createDefaultSubStatuses,
  deriveAggregateOutcome,
  hashAccountIdentifier,
  logStructuredEvent,
  redactSecrets,
} from "@brand-os/shared";
import { postHistoryTracker, analyticsService } from "@brand-os/analytics";
import { evaluateLinkedInContent, LinkedInContentCheckOptions } from "./linkedin-content";
import { FilePublicationLedger, IPublicationLedger, getGlobalPublicationLedger } from "./ledger-adapter";
import { publicationReconciliationService } from "./reconciliation";

const mockFetchLedgerMap = new WeakMap<Function, IPublicationLedger>();

export interface CoordinatedPublishRequest {
  platform: Platform;
  content: {
    id?: string;
    title?: string;
    fullText?: string;
    fullMarkdown?: string;
    introduction?: string;
    firstComment?: string;
    imageUrl?: string;
    imageHash?: string;
    hashtags?: string[];
    seoKeywords?: string[];
    category?: string;
    framework?: string;
    supportingTech?: string[];
    topicId?: string;
    projectId?: string;
    canonicalUrl?: string;
    hook?: string;
    [key: string]: any;
  };
  mode?: PublishMode;
  accountId?: string;
  organizationId?: string;
  pipelineId?: string;
  executionId?: string;
  correlationId?: string;
  scheduleSlot?: string;
  publicationDate?: string;
  forceRun?: boolean;
  skipSlotUniquenessCheck?: boolean;
  verifiedEvidenceTexts?: string[];
  allowMockTransportInTest?: boolean;
  ledger?: IPublicationLedger;
  historyTracker?: {
    reloadHistory: () => Array<{ platform?: string; fullText?: string; title?: string }>;
    addPublishedPost?: (record: any) => void;
  };
  fetchImpl?: typeof fetch;
  notificationDispatcher?: (event: {
    eventId: string;
    publicationId: string;
    eventType: string;
    payload: Record<string, unknown>;
  }) => Promise<{ emailOk: boolean; telegramOk: boolean; error?: string }>;
}

export interface CoordinatedPublishResult {
  success: boolean;
  publicationId: string;
  state: PublicationState;
  aggregateOutcome: PublicationAggregateOutcome;
  platform: Platform;
  accountHash: string;
  externalId: string;
  url: string;
  publishedAt: string;
  mode: "LIVE" | "SIMULATION";
  retries: number;
  latencyMs: number;
  reason?: string;
  message?: string;
  normalizedContentHash: string;
  exactContentHash: string;
  scheduleSlot: string;
  subStatuses: SubOperationStatuses;
  rawResponse?: any;
}

export class PublicationGuardError extends Error {
  public readonly code: string;
  public readonly state: PublicationState;

  constructor(code: string, state: PublicationState, message: string) {
    super(message);
    this.name = "PublicationGuardError";
    this.code = code;
    this.state = state;
  }
}

function isMockFetchFunction(fn: unknown): boolean {
  return typeof fn === "function" && Boolean((fn as any).mock || (fn as any)._isMockFunction);
}

function parseRetryAfterMs(headerVal: string | null | undefined, defaultMs: number): number {
  if (!headerVal) return defaultMs;
  const seconds = Number(headerVal.trim());
  if (!Number.isNaN(seconds) && seconds >= 0) {
    return Math.min(Math.max(seconds * 1000, 10), 60_000);
  }
  const dateMs = Date.parse(headerVal);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(dateMs - Date.now(), 10), 60_000);
  }
  return defaultMs;
}

export class PublicationCoordinator {
  private readonly defaultRetryDelayMs: number[];

  constructor(options?: { retryDelayMs?: number[] }) {
    this.defaultRetryDelayMs = options?.retryDelayMs || [2000, 5000, 12000];
  }

  private renderFinalText(platform: Platform, content: CoordinatedPublishRequest["content"]): string {
    if (platform === Platform.LINKEDIN) {
      return (content.fullText || content.title || "").trim();
    }
    return (
      content.fullMarkdown ||
      content.fullText ||
      `${content.title || ""}\n\n${content.introduction || ""}`
    ).trim();
  }

  private async resolveLinkedInAuthor(
    accessToken: string,
    fetchFn: typeof fetch
  ): Promise<{ primaryAccountId: string; authorsToTry: string[]; fatalAuthError?: string }> {
    const authorsToTry: string[] = [];
    const personEnv = process.env.LINKEDIN_PERSON_URN?.trim();
    const orgEnv = process.env.LINKEDIN_ORGANIZATION_ID?.trim();

    if (personEnv) {
      authorsToTry.push(personEnv.startsWith("urn:") ? personEnv : `urn:li:person:${personEnv}`);
    }

    if (authorsToTry.length === 0) {
      try {
        const userinfoRes = await fetchFn("https://api.linkedin.com/v2/userinfo", {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (userinfoRes.status === 401 || userinfoRes.status === 403) {
          return {
            primaryAccountId: "unauthorized-linkedin",
            authorsToTry: [],
            fatalAuthError: `LinkedIn userinfo rejected token (HTTP ${userinfoRes.status}). Refresh LINKEDIN_ACCESS_TOKEN.`,
          };
        }
        if (userinfoRes.ok) {
          const data: any = await userinfoRes.json().catch(() => ({}));
          if (data?.sub) {
            authorsToTry.push(`urn:li:person:${data.sub}`);
          }
        } else {
          const meRes = await fetchFn("https://api.linkedin.com/v2/me", {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (meRes.status === 401 || meRes.status === 403) {
            return {
              primaryAccountId: "unauthorized-linkedin",
              authorsToTry: [],
              fatalAuthError: `LinkedIn /v2/me rejected token (HTTP ${meRes.status}). Refresh LINKEDIN_ACCESS_TOKEN.`,
            };
          }
          if (meRes.ok) {
            const meData: any = await meRes.json().catch(() => ({}));
            if (meData?.id) {
              authorsToTry.push(`urn:li:person:${meData.id}`);
            }
          }
        }
      } catch {
        // Defer cleanly if fallback org or person env is configured
      }
    }

    if (orgEnv) {
      const orgUrn = orgEnv.startsWith("urn:") ? orgEnv : `urn:li:organization:${orgEnv}`;
      if (!authorsToTry.includes(orgUrn)) authorsToTry.push(orgUrn);
    }

    return {
      primaryAccountId: authorsToTry[0] || "unresolved-linkedin",
      authorsToTry,
    };
  }

  public async publish(req: CoordinatedPublishRequest): Promise<CoordinatedPublishResult> {
    const startTime = Date.now();
    const correlationId = req.correlationId || `corr_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const executionId = req.executionId || `exec_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const pipelineId = req.pipelineId || executionId;
    const publicationId = `pub_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const subStatuses = createDefaultSubStatuses();
    const primaryKey = req.platform.toLowerCase() as "linkedin" | "medium" | "devto";
    subStatuses[primaryKey] = "PENDING";

    const fetchFn = req.fetchImpl || fetch;
    const inTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === "test");

    const envModeRaw = process.env.PUBLISH_MODE?.toUpperCase();
    const requestedMode: PublishMode =
      req.mode ||
      (envModeRaw === "LIVE"
        ? PublishMode.LIVE
        : envModeRaw === "SIMULATION"
        ? PublishMode.SIMULATION
        : PublishMode.AUTO);

    // Step 1: Test / Security Gate — live network requests are blocked in Vitest/test unless fetch is explicitly mocked!
    const inTest = inTestEnv;
    const hasMockTransport = Boolean(req.allowMockTransportInTest && req.fetchImpl) || isMockFetchFunction(globalThis.fetch);
    const canUseNetwork = !inTest || hasMockTransport;

    const tokenForPlatform =
      req.platform === Platform.LINKEDIN
        ? process.env.LINKEDIN_ACCESS_TOKEN?.trim()
        : req.platform === Platform.MEDIUM
        ? process.env.MEDIUM_INTEGRATION_TOKEN?.trim()
        : process.env.DEVTO_API_KEY?.trim();

    if (requestedMode === PublishMode.LIVE && !tokenForPlatform && !(req.allowMockTransportInTest && req.fetchImpl)) {
      const errMsg = `${req.platform} credential is missing or empty in LIVE publish mode.`;
      logStructuredEvent({
        correlationId,
        pipelineId,
        publicationId,
        executionId,
        platform: req.platform,
        stage: "PERMISSION_CHECK",
        status: PublicationState.FAILED_PERMANENT,
        errorCategory: "MISSING_CREDENTIALS",
        message: errMsg,
      });
      throw new PublicationGuardError("MISSING_CREDENTIALS", PublicationState.FAILED_PERMANENT, errMsg);
    }

    const isLiveExecution =
      canUseNetwork &&
      (requestedMode === PublishMode.LIVE || (requestedMode === PublishMode.AUTO && Boolean(tokenForPlatform)));

    let ledger = req.ledger;
    if (!ledger) {
      if (inTestEnv && isMockFetchFunction(fetchFn)) {
        ledger = mockFetchLedgerMap.get(fetchFn);
        if (!ledger) {
          ledger = new FilePublicationLedger(
            path.join(os.tmpdir(), `brandos-vitest-mock-${process.pid}-${crypto.randomBytes(4).toString("hex")}.json`)
          );
          mockFetchLedgerMap.set(fetchFn, ledger);
        }
      } else {
        try {
          ledger = getGlobalPublicationLedger({ requireDistributed: isLiveExecution && !inTestEnv });
        } catch (ledgerErr: any) {
          throw new PublicationGuardError(
            "RESERVATION_STORAGE_UNAVAILABLE",
            PublicationState.FAILED_PERMANENT,
            ledgerErr?.message || "Distributed PostgreSQL publication ledger is not bound."
          );
        }
      }
    }
    if (!ledger) {
      throw new PublicationGuardError(
        "RESERVATION_STORAGE_UNAVAILABLE",
        PublicationState.FAILED_PERMANENT,
        "Durable reservation ledger is unavailable; failing closed before external publication."
      );
    }
    if (
      isLiveExecution &&
      !inTestEnv &&
      !(req.allowMockTransportInTest && req.fetchImpl) &&
      typeof (ledger as any).getStorageMode === "function" &&
      (ledger as any).getStorageMode() === "file"
    ) {
      throw new PublicationGuardError(
        "RESERVATION_STORAGE_UNAVAILABLE",
        PublicationState.FAILED_PERMANENT,
        "Refusing LIVE publication against file-based ledger. Shared PostgreSQL ledger is required."
      );
    }

    // Step 2: Account resolution
    let accountId = (req.accountId || req.organizationId || "").trim();
    let linkedInAuthorsToTry: string[] = [];

    if (req.platform === Platform.LINKEDIN) {
      if (isLiveExecution && tokenForPlatform) {
        if (accountId) {
          linkedInAuthorsToTry = [accountId];
        } else {
          const resolved = await this.resolveLinkedInAuthor(tokenForPlatform, fetchFn);
          if (resolved.fatalAuthError) {
            subStatuses.linkedin = "FAILED_PERMANENT";
            logStructuredEvent({
              correlationId,
              pipelineId,
              publicationId,
              executionId,
              platform: req.platform,
              stage: "AUTH_CHECK",
              status: PublicationState.FAILED_PERMANENT,
              errorCategory: "AUTH_ERROR",
              message: resolved.fatalAuthError,
            });
            return {
              success: false,
              publicationId,
              state: PublicationState.FAILED_PERMANENT,
              aggregateOutcome: "FAILED_PERMANENT",
              platform: req.platform,
              accountHash: hashAccountIdentifier(resolved.primaryAccountId),
              externalId: "",
              url: "",
              publishedAt: new Date().toISOString(),
              mode: "LIVE",
              retries: 0,
              latencyMs: Date.now() - startTime,
              reason: resolved.fatalAuthError,
              message: resolved.fatalAuthError,
              normalizedContentHash: "",
              exactContentHash: "",
              scheduleSlot: req.scheduleSlot || buildScheduleSlotKey().scheduleSlot,
              subStatuses,
            };
          }
          accountId = resolved.primaryAccountId;
          linkedInAuthorsToTry = resolved.authorsToTry;
        }
      } else {
        accountId = accountId || process.env.LINKEDIN_PERSON_URN?.trim() || "default-linkedin";
      }
    } else {
      accountId = accountId || `default-${req.platform.toLowerCase()}`;
    }

    const accountHash = hashAccountIdentifier(accountId);
    const slotInfo = buildScheduleSlotKey();
    const scheduleSlot = req.scheduleSlot || slotInfo.scheduleSlot;
    const publicationDate = req.publicationDate || slotInfo.publicationDate;

    // Step 3: Render final text
    const renderedText = this.renderFinalText(req.platform, req.content);
    const fingerprints = computeContentFingerprints(renderedText);

    logStructuredEvent({
      correlationId,
      pipelineId,
      publicationId,
      executionId,
      platform: req.platform,
      accountHash,
      contentHash: fingerprints.normalizedContentHash,
      scheduleSlot,
      stage: "CONTENT_RENDERED",
      status: PublicationState.VALIDATING,
    });

    // Step 4 & 6 & 7: Technical credibility, internal repetition, historical & near-duplicate validation
    // Notice forceRun NEVER bypasses content duplication or quality validation!
    const activeHistoryTracker = req.historyTracker || postHistoryTracker;
    const historyRecords = activeHistoryTracker
      .reloadHistory()
      .filter((r) => !r.platform || r.platform === req.platform);
    const previousTexts = historyRecords
      .map((r) => r.fullText || r.title || "")
      .filter(Boolean);

    const checkOptions: LinkedInContentCheckOptions = {
      verifiedEvidenceTexts: req.verifiedEvidenceTexts,
      allowHypotheticalNumbers: true,
      enforceEvidenceValidation: isLiveExecution,
      enforceNearDuplicateCheck: true,
    };

    const evalResult = evaluateLinkedInContent(renderedText, previousTexts, checkOptions);
    if (!evalResult.passed) {
      const firstReason = evalResult.rejectionReasons[0];
      const isDuplicate = firstReason.toLowerCase().includes("already");
      const failState = isDuplicate ? PublicationState.SKIPPED_DUPLICATE : PublicationState.REJECTED;
      subStatuses[primaryKey] = isDuplicate ? "SKIPPED_DUPLICATE" : "FAILED_PERMANENT";

      logStructuredEvent({
        correlationId,
        pipelineId,
        publicationId,
        executionId,
        platform: req.platform,
        accountHash,
        contentHash: fingerprints.normalizedContentHash,
        scheduleSlot,
        stage: "PRE_PUBLISH_VALIDATION",
        status: failState,
        errorCategory: isDuplicate ? "DUPLICATE_CONTENT" : "CONTENT_QUALITY_REJECTED",
        message: firstReason,
      });

      if (isLiveExecution) {
        throw new PublicationGuardError(
          isDuplicate ? "DUPLICATE_CONTENT" : "CONTENT_QUALITY_REJECTED",
          failState,
          firstReason
        );
      }

      return {
        success: false,
        publicationId,
        state: failState,
        aggregateOutcome: isDuplicate ? "SKIPPED_DUPLICATE" : "REJECTED",
        platform: req.platform,
        accountHash,
        externalId: "",
        url: "",
        publishedAt: new Date().toISOString(),
        mode: isLiveExecution ? "LIVE" : "SIMULATION",
        retries: 0,
        latencyMs: Date.now() - startTime,
        reason: firstReason,
        message: firstReason,
        normalizedContentHash: fingerprints.normalizedContentHash,
        exactContentHash: fingerprints.exactContentHash,
        scheduleSlot,
        subStatuses,
      };
    }

    // Step 10: Atomic ledger reservation
    const reservation = await ledger.reservePublication({
      publicationId,
      platform: req.platform,
      accountId,
      organizationId: req.organizationId ?? null,
      pipelineId,
      executionId,
      scheduleSlot,
      publicationDate,
      scheduledTimezone: slotInfo.timezone,
      contentId: req.content.id ?? null,
      topicId: req.content.topicId ?? null,
      projectId: req.content.projectId ?? null,
      title: req.content.title ?? null,
      originalContentHash: fingerprints.exactContentHash,
      normalizedContentHash: fingerprints.normalizedContentHash,
      semanticFingerprint: fingerprints.semanticFingerprint,
      canonicalUrl: req.content.canonicalUrl ?? null,
      imageHash: req.content.imageHash ?? null,
      workerId: `${process.pid}`,
      allowRetryAfterPreSubmitFailure: true,
      skipSlotUniquenessCheck: req.skipSlotUniquenessCheck,
    });

    if (!reservation.acquired) {
      const blockedState =
        reservation.outcome === "RECONCILIATION_REQUIRED"
          ? PublicationState.RECONCILIATION_REQUIRED
          : reservation.outcome === "SKIPPED_DUPLICATE"
          ? PublicationState.SKIPPED_DUPLICATE
          : PublicationState.SKIPPED_ALREADY_PUBLISHED;

      subStatuses[primaryKey] =
        blockedState === PublicationState.RECONCILIATION_REQUIRED
          ? "RECONCILIATION_REQUIRED"
          : blockedState === PublicationState.SKIPPED_DUPLICATE
          ? "SKIPPED_DUPLICATE"
          : "SKIPPED_ALREADY_PUBLISHED";

      // If locked in RECONCILIATION_REQUIRED and live creds exist, try read-only reconciliation first
      if (blockedState === PublicationState.RECONCILIATION_REQUIRED && isLiveExecution && req.platform === Platform.LINKEDIN) {
        const recResult = await publicationReconciliationService.reconcileLinkedInRecord(
          reservation.record,
          ledger,
          { accessToken: tokenForPlatform, fetchImpl: fetchFn }
        );
        if (recResult.reconciled && recResult.externalPostId) {
          subStatuses[primaryKey] = "SKIPPED_ALREADY_PUBLISHED";
          return {
            success: false,
            publicationId: reservation.record.publicationId,
            state: PublicationState.SKIPPED_ALREADY_PUBLISHED,
            aggregateOutcome: "SKIPPED_ALREADY_PUBLISHED",
            platform: req.platform,
            accountHash,
            externalId: recResult.externalPostId,
            url: recResult.externalPostUrl || "",
            publishedAt: reservation.record.publishedAt || new Date().toISOString(),
            mode: "LIVE",
            retries: 0,
            latencyMs: Date.now() - startTime,
            reason: recResult.message,
            message: recResult.message,
            normalizedContentHash: fingerprints.normalizedContentHash,
            exactContentHash: fingerprints.exactContentHash,
            scheduleSlot,
            subStatuses,
          };
        }
      }

      logStructuredEvent({
        correlationId,
        pipelineId,
        publicationId: reservation.record.publicationId,
        executionId,
        platform: req.platform,
        accountHash,
        contentHash: fingerprints.normalizedContentHash,
        scheduleSlot,
        stage: "ATOMIC_RESERVATION",
        status: blockedState,
        errorCategory: reservation.outcome,
        message: reservation.reason,
      });

      if (isLiveExecution && blockedState === PublicationState.SKIPPED_DUPLICATE) {
        throw new PublicationGuardError("DUPLICATE_CONTENT", blockedState, reservation.reason);
      }

      return {
        success: false,
        publicationId: reservation.record.publicationId,
        state: blockedState,
        aggregateOutcome: deriveAggregateOutcome(
          req.platform === Platform.MEDIUM ? "MEDIUM" : req.platform === Platform.DEVTO ? "DEVTO" : "LINKEDIN",
          blockedState,
          subStatuses
        ),
        platform: req.platform,
        accountHash,
        externalId: reservation.record.externalPostId || "",
        url: reservation.record.externalPostUrl || "",
        publishedAt: reservation.record.publishedAt || new Date().toISOString(),
        mode: isLiveExecution ? "LIVE" : "SIMULATION",
        retries: 0,
        latencyMs: Date.now() - startTime,
        reason: reservation.reason,
        message: reservation.reason,
        normalizedContentHash: fingerprints.normalizedContentHash,
        exactContentHash: fingerprints.exactContentHash,
        scheduleSlot,
        subStatuses,
      };
    }

    const activePubId = reservation.record.publicationId;
    const ownership = reservation.ownership || {
      publicationId: activePubId,
      leaseOwnerId: reservation.record.leaseOwnerId || "",
      leaseToken: reservation.record.leaseToken || "",
      fencingVersion: Number(reservation.record.fencingVersion || 1),
    };
    subStatuses[primaryKey] = "RESERVED";

    // Explicit Simulation path (never records fake live IDs into production history!)
    if (!isLiveExecution) {
      const simExtId =
        req.platform === Platform.LINKEDIN
          ? `sim:urn:li:share:${crypto.randomBytes(5).toString("hex")}`
          : `sim_${req.platform.toLowerCase()}_${crypto.randomBytes(5).toString("hex")}`;
      const simUrl =
        req.platform === Platform.LINKEDIN
          ? `https://www.linkedin.com/feed/update/${simExtId}`
          : req.platform === Platform.MEDIUM
          ? `https://medium.com/p/${simExtId}`
          : `https://dev.to/sim/${simExtId}`;

      subStatuses[primaryKey] = "PUBLISHED";
      subStatuses.historyPersistence = "SKIPPED";
      subStatuses.analyticsCollection = "SKIPPED";
      subStatuses.telegramNotification = "SKIPPED";

      await ledger.markPublished(activePubId, {
        externalPostId: simExtId,
        externalPostUrl: simUrl,
        subStatuses: subStatuses as unknown as Record<string, string>,
        ownership,
      });

      return {
        success: true,
        publicationId: activePubId,
        state: PublicationState.PUBLISHED,
        aggregateOutcome: "PUBLISHED",
        platform: req.platform,
        accountHash,
        externalId: simExtId,
        url: simUrl,
        publishedAt: new Date().toISOString(),
        mode: "SIMULATION",
        retries: 0,
        latencyMs: Date.now() - startTime,
        message: "Simulation Mode: Validated, normalized, and reserved safely without live network publish.",
        normalizedContentHash: fingerprints.normalizedContentHash,
        exactContentHash: fingerprints.exactContentHash,
        scheduleSlot,
        subStatuses,
      };
    }

    // Step 11: LIVE External API Submission
    let externalId = "";
    let externalUrl = "";
    let rawResponse: any = null;
    let totalRetries = 0;

    try {
      if (req.platform === Platform.LINKEDIN) {
        if (linkedInAuthorsToTry.length === 0) {
          await ledger.markFailed(activePubId, {
            retryable: false,
            reason: "No valid LinkedIn author URN resolved.",
            subStatuses: { ...subStatuses, linkedin: "FAILED_PERMANENT" },
            ownership,
          });
          throw new PublicationGuardError(
            "UNRESOLVED_AUTHOR",
            PublicationState.FAILED_PERMANENT,
            "No valid LinkedIn author URN resolved. Configure LINKEDIN_ORGANIZATION_ID or LINKEDIN_PERSON_URN."
          );
        }

        const author = linkedInAuthorsToTry[0];
        let assetUrn: string | null = null;
        const imageUrl = req.content.imageUrl?.trim();
        const isHttpUrl = Boolean(imageUrl && (imageUrl.startsWith("http://") || imageUrl.startsWith("https://")));

        if (imageUrl) {
          assetUrn = await this.uploadLinkedInImageSafe(tokenForPlatform || "", author, imageUrl, fetchFn);
          subStatuses.imageUpload = assetUrn ? "SUCCESS" : "FAILED";
        } else {
          subStatuses.imageUpload = "NOT_APPLICABLE";
        }

        const shareContent: any = {
          shareCommentary: { text: renderedText },
          shareMediaCategory: assetUrn ? "IMAGE" : isHttpUrl ? "ARTICLE" : "NONE",
        };
        if (assetUrn) {
          shareContent.media = [
            { status: "READY", media: assetUrn, title: { text: req.content.title || "Engineering Note" } },
          ];
        } else if (isHttpUrl) {
          shareContent.media = [
            {
              status: "READY",
              description: { text: req.content.title || "Engineering Note" },
              originalUrl: imageUrl,
              title: { text: req.content.title || "Engineering Note" },
            },
          ];
        }

        const body = {
          author,
          lifecycleState: "PUBLISHED",
          specificContent: { "com.linkedin.ugc.ShareContent": shareContent },
          visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" },
        };

        // Mark submitted right before the first live POST attempt!
        // Fail closed if authoritative storage cannot persist submission stamp or lease ownership was lost.
        await ledger.markSubmitting(activePubId, ownership);
        subStatuses.linkedin = "RESERVED";

        for (let attempt = 0; attempt <= this.defaultRetryDelayMs.length; attempt++) {
          if (attempt > 0) {
            totalRetries++;
          }

          let response: Response;
          try {
            response = await fetchFn("https://api.linkedin.com/v2/ugcPosts", {
              method: "POST",
              headers: {
                Authorization: `Bearer ${tokenForPlatform}`,
                "Content-Type": "application/json",
                "X-RestLi-Protocol-Version": "2.0.0",
              },
              body: JSON.stringify(body),
            });
          } catch (netErr: any) {
            // Network timeout / disconnect after POST might have landed on provider -> reconcile, NEVER auto-retry POST!
            const msg = `Verify LinkedIn activity before retrying: ${redactSecrets(netErr?.message || "timeout")}`;
            subStatuses.linkedin = "RECONCILIATION_REQUIRED";
            await ledger.markReconciliationRequired(activePubId, msg, true, ownership);
            await this.dispatchOutboxNotification(req, ledger, activePubId, "RECONCILIATION_REQUIRED", {
              platform: req.platform,
              publicationId: activePubId,
              reason: msg,
            }, subStatuses);

            logStructuredEvent({
              correlationId,
              pipelineId,
              publicationId: activePubId,
              executionId,
              platform: req.platform,
              accountHash,
              contentHash: fingerprints.normalizedContentHash,
              scheduleSlot,
              stage: "EXTERNAL_SUBMISSION",
              status: PublicationState.RECONCILIATION_REQUIRED,
              errorCategory: "AMBIGUOUS_NETWORK_OUTCOME",
              retryCount: totalRetries,
              message: msg,
            });

            return {
              success: false,
              publicationId: activePubId,
              state: PublicationState.RECONCILIATION_REQUIRED,
              aggregateOutcome: "RECONCILIATION_REQUIRED",
              platform: req.platform,
              accountHash,
              externalId: "",
              url: "",
              publishedAt: new Date().toISOString(),
              mode: "LIVE",
              retries: totalRetries,
              latencyMs: Date.now() - startTime,
              reason: msg,
              message: msg,
              normalizedContentHash: fingerprints.normalizedContentHash,
              exactContentHash: fingerprints.exactContentHash,
              scheduleSlot,
              subStatuses,
            };
          }

          if (response.ok) {
            rawResponse = await response.json().catch(() => null);
            const restliId = response.headers?.get?.("x-restli-id") || rawResponse?.id || "";
            if (!restliId) {
              const missingIdMsg = "Verify LinkedIn activity before retrying: LinkedIn returned 2xx without an external post ID.";
              subStatuses.linkedin = "RECONCILIATION_REQUIRED";
              await ledger.markReconciliationRequired(activePubId, missingIdMsg, true, ownership);
              return {
                success: false,
                publicationId: activePubId,
                state: PublicationState.RECONCILIATION_REQUIRED,
                aggregateOutcome: "RECONCILIATION_REQUIRED",
                platform: req.platform,
                accountHash,
                externalId: "",
                url: "",
                publishedAt: new Date().toISOString(),
                mode: "LIVE",
                retries: totalRetries,
                latencyMs: Date.now() - startTime,
                reason: missingIdMsg,
                message: missingIdMsg,
                normalizedContentHash: fingerprints.normalizedContentHash,
                exactContentHash: fingerprints.exactContentHash,
                scheduleSlot,
                subStatuses,
              };
            }

            externalId = restliId;
            externalUrl = `https://www.linkedin.com/feed/update/${externalId}`;
            subStatuses.linkedin = "PUBLISHED";

            // First comment (non-fatal side effect)
            const firstCommentText = typeof req.content.firstComment === "string" ? req.content.firstComment.trim() : "";
            if (firstCommentText) {
              try {
                const cRes = await fetchFn(
                  `https://api.linkedin.com/v2/socialActions/${encodeURIComponent(externalId)}/comments`,
                  {
                    method: "POST",
                    headers: {
                      Authorization: `Bearer ${tokenForPlatform}`,
                      "Content-Type": "application/json",
                      "X-RestLi-Protocol-Version": "2.0.0",
                    },
                    body: JSON.stringify({ actor: author, message: { text: firstCommentText } }),
                  }
                );
                subStatuses.commentProcessing = cRes.ok ? "SUCCESS" : "FAILED";
              } catch {
                subStatuses.commentProcessing = "FAILED";
              }
            }
            break;
          }

          const errText = redactSecrets(await response.text().catch(() => ""));

          // HTTP 429 rate-limit: obey Retry-After and retry boundedly (explicit provider throttle)
          if (response.status === 429 && attempt < this.defaultRetryDelayMs.length) {
            const waitMs = parseRetryAfterMs(response.headers?.get?.("retry-after"), this.defaultRetryDelayMs[attempt]);
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }

          // Ambiguous 5xx or DUPLICATE_POST -> NEVER blind-retry, enter RECONCILIATION_REQUIRED
          if (response.status >= 500 || errText.includes("DUPLICATE_POST")) {
            const reason = `Verify LinkedIn activity before retrying: LinkedIn response HTTP ${response.status}.`;
            subStatuses.linkedin = "RECONCILIATION_REQUIRED";
            await ledger.markReconciliationRequired(activePubId, reason, true, ownership);
            return {
              success: false,
              publicationId: activePubId,
              state: PublicationState.RECONCILIATION_REQUIRED,
              aggregateOutcome: "RECONCILIATION_REQUIRED",
              platform: req.platform,
              accountHash,
              externalId: "",
              url: "",
              publishedAt: new Date().toISOString(),
              mode: "LIVE",
              retries: totalRetries,
              latencyMs: Date.now() - startTime,
              reason,
              message: reason,
              normalizedContentHash: fingerprints.normalizedContentHash,
              exactContentHash: fingerprints.exactContentHash,
              scheduleSlot,
              subStatuses,
              rawResponse: { status: response.status, details: errText },
            };
          }

          // Auth errors (401/403) or client policy errors -> FAILED_PERMANENT (never loop/spam retries)
          const permanent = response.status === 401 || response.status === 403 || response.status === 400 || response.status === 422;
          subStatuses.linkedin = permanent ? "FAILED_PERMANENT" : "FAILED_RETRYABLE";
          const reason = `LinkedIn API HTTP ${response.status}: ${errText.slice(0, 300)}`;
          await ledger.markFailed(activePubId, {
            retryable: !permanent,
            reason,
            subStatuses: subStatuses as unknown as Record<string, string>,
            ownership,
          });

          return {
            success: false,
            publicationId: activePubId,
            state: permanent ? PublicationState.FAILED_PERMANENT : PublicationState.FAILED_RETRYABLE,
            aggregateOutcome: permanent ? "FAILED_PERMANENT" : "FAILED_RETRYABLE",
            platform: req.platform,
            accountHash,
            externalId: "",
            url: "",
            publishedAt: new Date().toISOString(),
            mode: "LIVE",
            retries: totalRetries,
            latencyMs: Date.now() - startTime,
            reason,
            message: reason,
            normalizedContentHash: fingerprints.normalizedContentHash,
            exactContentHash: fingerprints.exactContentHash,
            scheduleSlot,
            subStatuses,
            rawResponse: { status: response.status, details: errText },
          };
        }
      } else if (req.platform === Platform.MEDIUM) {
        await ledger.markSubmitting(activePubId, ownership);
        const meRes = await fetchFn("https://api.medium.com/v1/me", {
          headers: { Authorization: `Bearer ${tokenForPlatform}`, Accept: "application/json" },
        });
        if (!meRes.ok) {
          const permanent = meRes.status === 401 || meRes.status === 403;
          subStatuses.medium = permanent ? "FAILED_PERMANENT" : "FAILED_RETRYABLE";
          const reason = `Medium /v1/me HTTP ${meRes.status}`;
          await ledger.markFailed(activePubId, { retryable: !permanent, reason, ownership });
          return {
            success: false,
            publicationId: activePubId,
            state: permanent ? PublicationState.FAILED_PERMANENT : PublicationState.FAILED_RETRYABLE,
            aggregateOutcome: permanent ? "FAILED_PERMANENT" : "FAILED_RETRYABLE",
            platform: req.platform,
            accountHash,
            externalId: "",
            url: "",
            publishedAt: new Date().toISOString(),
            mode: "LIVE",
            retries: 0,
            latencyMs: Date.now() - startTime,
            reason,
            message: reason,
            normalizedContentHash: fingerprints.normalizedContentHash,
            exactContentHash: fingerprints.exactContentHash,
            scheduleSlot,
            subStatuses,
          };
        }
        const meData: any = await meRes.json();
        const userId = meData?.data?.id;
        const postTags = (req.content.seoKeywords || req.content.hashtags || ["software-engineering"]).slice(0, 5);
        const retryableMed = [429];
        const medBackoffs = inTest ? [5, 10, 15] : this.defaultRetryDelayMs;
        let postRes: Response | null = null;
        for (let mAttempt = 0; mAttempt <= medBackoffs.length; mAttempt++) {
          if (mAttempt > 0) {
            totalRetries++;
            await new Promise((r) => setTimeout(r, medBackoffs[mAttempt - 1]));
          }
          postRes = await fetchFn(`https://api.medium.com/v1/users/${userId}/posts`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${tokenForPlatform}`,
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              title: req.content.title || "Engineering Note",
              contentFormat: "markdown",
              content: renderedText,
              tags: postTags,
              publishStatus: "public",
            }),
          });
          if (postRes.ok || !retryableMed.includes(postRes.status)) break;
        }
        if (!postRes || !postRes.ok) {
          const st = postRes?.status || 500;
          const isAmbiguous = st >= 500;
          subStatuses.medium = isAmbiguous ? "RECONCILIATION_REQUIRED" : "FAILED_PERMANENT";
          const reason = `Medium create post HTTP ${st}`;
          if (isAmbiguous) await ledger.markReconciliationRequired(activePubId, reason, true, ownership);
          else await ledger.markFailed(activePubId, { retryable: false, reason, ownership });
          return {
            success: false,
            publicationId: activePubId,
            state: isAmbiguous ? PublicationState.RECONCILIATION_REQUIRED : PublicationState.FAILED_PERMANENT,
            aggregateOutcome: isAmbiguous ? "RECONCILIATION_REQUIRED" : "FAILED_PERMANENT",
            platform: req.platform,
            accountHash,
            externalId: "",
            url: "",
            publishedAt: new Date().toISOString(),
            mode: "LIVE",
            retries: totalRetries,
            latencyMs: Date.now() - startTime,
            reason,
            message: reason,
            normalizedContentHash: fingerprints.normalizedContentHash,
            exactContentHash: fingerprints.exactContentHash,
            scheduleSlot,
            subStatuses,
          };
        }
        rawResponse = await postRes.json().catch(() => ({}));
        externalId = String(rawResponse?.data?.id || `med_${Date.now()}`);
        externalUrl = rawResponse?.data?.url || `https://medium.com/p/${externalId}`;
        subStatuses.medium = "PUBLISHED";
      } else if (req.platform === Platform.DEVTO) {
        await ledger.markSubmitting(activePubId, ownership);
        const cleanTags = (req.content.seoKeywords || req.content.hashtags || ["software", "typescript"])
          .map((t: string) => t.replace(/[^a-zA-Z0-9]/g, "").toLowerCase())
          .filter(Boolean)
          .slice(0, 4);
        const isHttpUrl = Boolean(req.content.imageUrl && /^https?:\/\//i.test(req.content.imageUrl));
        const res = await fetchFn("https://dev.to/api/articles", {
          method: "POST",
          headers: {
            "api-key": tokenForPlatform || "",
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            article: {
              title: req.content.title || "Engineering Note",
              published: true,
              body_markdown: renderedText,
              tags: cleanTags,
              main_image: isHttpUrl ? req.content.imageUrl : undefined,
            },
          }),
        });
        if (!res.ok) {
          const isAmbiguous = res.status >= 500;
          subStatuses.devto = isAmbiguous ? "RECONCILIATION_REQUIRED" : "FAILED_PERMANENT";
          const reason = `Dev.to API HTTP ${res.status}`;
          if (isAmbiguous) await ledger.markReconciliationRequired(activePubId, reason, true, ownership);
          else await ledger.markFailed(activePubId, { retryable: false, reason, ownership });
          return {
            success: false,
            publicationId: activePubId,
            state: isAmbiguous ? PublicationState.RECONCILIATION_REQUIRED : PublicationState.FAILED_PERMANENT,
            aggregateOutcome: isAmbiguous ? "RECONCILIATION_REQUIRED" : "FAILED_PERMANENT",
            platform: req.platform,
            accountHash,
            externalId: "",
            url: "",
            publishedAt: new Date().toISOString(),
            mode: "LIVE",
            retries: 0,
            latencyMs: Date.now() - startTime,
            reason,
            message: reason,
            normalizedContentHash: fingerprints.normalizedContentHash,
            exactContentHash: fingerprints.exactContentHash,
            scheduleSlot,
            subStatuses,
          };
        }
        rawResponse = await res.json().catch(() => ({}));
        externalId = String(rawResponse?.id || "");
        externalUrl = rawResponse?.url || `https://dev.to/article/${externalId}`;
        subStatuses.devto = "PUBLISHED";
      }
    } catch (err: any) {
      if (err instanceof PublicationGuardError) throw err;
      if (err?.code === "LEASE_OWNERSHIP_LOST") {
        logStructuredEvent({
          correlationId,
          pipelineId,
          publicationId: activePubId,
          executionId,
          platform: req.platform,
          accountHash,
          contentHash: fingerprints.normalizedContentHash,
          scheduleSlot,
          stage: "LEASE_FENCING",
          status: PublicationState.SKIPPED_ALREADY_PUBLISHED,
          errorCategory: "LEASE_OWNERSHIP_LOST",
          message: redactSecrets(err?.message || "Lease ownership lost to newer worker."),
        });
        throw new PublicationGuardError(
          "LEASE_OWNERSHIP_LOST",
          PublicationState.SKIPPED_ALREADY_PUBLISHED,
          redactSecrets(err?.message || "Lease ownership lost before submission.")
        );
      }
      if (err?.code === "RESERVATION_STORAGE_UNAVAILABLE") {
        throw new PublicationGuardError(
          "RESERVATION_STORAGE_UNAVAILABLE",
          PublicationState.FAILED_PERMANENT,
          redactSecrets(err?.message || "PostgreSQL reservation storage unavailable.")
        );
      }
      const msg = redactSecrets(err?.message || "Unexpected publishing error");
      await ledger.markReconciliationRequired(activePubId, msg, true, ownership).catch(() => {});
      throw err;
    }

    if (!externalId) {
      await ledger.markReconciliationRequired(activePubId, "No externalPostId returned after submission.", true, ownership);
      return {
        success: false,
        publicationId: activePubId,
        state: PublicationState.RECONCILIATION_REQUIRED,
        aggregateOutcome: "RECONCILIATION_REQUIRED",
        platform: req.platform,
        accountHash,
        externalId: "",
        url: "",
        publishedAt: new Date().toISOString(),
        mode: "LIVE",
        retries: totalRetries,
        latencyMs: Date.now() - startTime,
        reason: "External post ID missing; manual reconciliation required.",
        normalizedContentHash: fingerprints.normalizedContentHash,
        exactContentHash: fingerprints.exactContentHash,
        scheduleSlot,
        subStatuses,
      };
    }

    // Step 12: Immediately persist accepted externalPostId to durable ledger BEFORE history/analytics/notifications
    await ledger.markPublished(activePubId, {
      externalPostId: externalId,
      externalPostUrl: externalUrl,
      subStatuses: subStatuses as unknown as Record<string, string>,
      partial: false,
      ownership,
    });

    // Step 13: Independent history persistence (non-fatal to publication truth!)
    try {
      const historyTarget = req.historyTracker || postHistoryTracker;
      historyTarget.addPublishedPost?.({
        id: externalId,
        title: req.content.title || "Engineering Note",
        platform: req.platform,
        category: req.content.category,
        framework: req.content.framework,
        supportingTech: req.content.supportingTech,
        keywords: req.content.seoKeywords,
        hook: req.content.hook,
        fullText: renderedText,
        publishedAt: new Date().toISOString(),
      });
      subStatuses.historyPersistence = "SUCCESS";
    } catch {
      subStatuses.historyPersistence = "FAILED";
    }

    // Step 14: Independent analytics recording (non-fatal to publication truth!)
    try {
      analyticsService.recordPublishedPost({
        id: externalId,
        title: req.content.title || "Engineering Note",
        category: req.content.category,
        framework: req.content.framework,
      });
      subStatuses.analyticsCollection = "SUCCESS";
    } catch {
      subStatuses.analyticsCollection = "FAILED";
    }

    // Step 15: Independent Notification Outbox dispatch (failures NEVER un-publish or trigger retry!)
    await this.dispatchOutboxNotification(
      req,
      ledger,
      activePubId,
      "PUBLISHED",
      {
        platform: req.platform,
        publicationId: activePubId,
        externalPostId: externalId,
        postUrl: externalUrl,
        topic: req.content.title || "Engineering Note",
        historyPersistence: subStatuses.historyPersistence,
      },
      subStatuses
    );

    const anyWarning =
      subStatuses.historyPersistence === "FAILED" ||
      subStatuses.analyticsCollection === "FAILED" ||
      subStatuses.emailNotification === "FAILED" ||
      subStatuses.telegramNotification === "FAILED";

    const finalState = anyWarning ? PublicationState.PARTIALLY_COMPLETED : PublicationState.PUBLISHED;
    const aggregateOutcome = deriveAggregateOutcome(
      req.platform === Platform.MEDIUM ? "MEDIUM" : req.platform === Platform.DEVTO ? "DEVTO" : "LINKEDIN",
      finalState,
      subStatuses
    );

    await ledger.markPublished(activePubId, {
      externalPostId: externalId,
      externalPostUrl: externalUrl,
      subStatuses: subStatuses as unknown as Record<string, string>,
      partial: anyWarning,
      ownership,
    });

    logStructuredEvent({
      correlationId,
      pipelineId,
      publicationId: activePubId,
      executionId,
      platform: req.platform,
      accountHash,
      contentHash: fingerprints.normalizedContentHash,
      scheduleSlot,
      stage: "PUBLICATION_CONFIRMED",
      status: aggregateOutcome,
      retryCount: totalRetries,
      externalPostId: externalId,
    });

    return {
      success: true,
      publicationId: activePubId,
      state: finalState,
      aggregateOutcome,
      platform: req.platform,
      accountHash,
      externalId,
      url: externalUrl,
      publishedAt: new Date().toISOString(),
      mode: "LIVE",
      retries: totalRetries,
      latencyMs: Date.now() - startTime,
      message:
        aggregateOutcome === "PUBLISHED_WITH_NOTIFICATION_WARNING"
          ? "Published successfully externally; notification delivery failed and was queued for retry without republishing."
          : `Successfully published to ${req.platform} (${externalId}).`,
      normalizedContentHash: fingerprints.normalizedContentHash,
      exactContentHash: fingerprints.exactContentHash,
      scheduleSlot,
      subStatuses,
      rawResponse,
    };
  }

  private async dispatchOutboxNotification(
    req: CoordinatedPublishRequest,
    ledger: IPublicationLedger,
    publicationId: string,
    eventType: string,
    payload: Record<string, unknown>,
    subStatuses: SubOperationStatuses
  ): Promise<void> {
    const emailEventId = `${publicationId}:EMAIL:${eventType}`;
    const tgEventId = `${publicationId}:TELEGRAM:${eventType}`;

    await ledger.enqueueOutboxEvent({
      eventId: emailEventId,
      publicationId,
      channel: "EMAIL",
      eventType,
      payload,
    });
    await ledger.enqueueOutboxEvent({
      eventId: tgEventId,
      publicationId,
      channel: "TELEGRAM",
      eventType,
      payload,
    });

    if (req.notificationDispatcher) {
      try {
        const res = await req.notificationDispatcher({
          eventId: emailEventId,
          publicationId,
          eventType,
          payload,
        });
        subStatuses.emailNotification = res.emailOk ? "SUCCESS" : "FAILED";
        subStatuses.telegramNotification = res.telegramOk ? "SUCCESS" : "FAILED";
        await ledger.markOutboxResult(emailEventId, res.emailOk, res.error);
        await ledger.markOutboxResult(tgEventId, res.telegramOk, res.error);
        await ledger.updateNotificationAndSubStatuses(
          publicationId,
          res.emailOk && res.telegramOk ? "SENT" : "WARNING",
          subStatuses as unknown as Record<string, string>
        );
      } catch (err: any) {
        subStatuses.emailNotification = "FAILED";
        subStatuses.telegramNotification = "FAILED";
        const msg = redactSecrets(err?.message || "Notification error");
        await ledger.markOutboxResult(emailEventId, false, msg);
        await ledger.markOutboxResult(tgEventId, false, msg);
        await ledger.updateNotificationAndSubStatuses(
          publicationId,
          "WARNING",
          subStatuses as unknown as Record<string, string>
        );
      }
      return;
    }

    // Default safe no-network outbox marker when notificationDispatcher isn't wired into coordinator
    subStatuses.emailNotification = "NOT_APPLICABLE";
    subStatuses.telegramNotification = "PENDING";
    await ledger.updateNotificationAndSubStatuses(
      publicationId,
      "PENDING",
      subStatuses as unknown as Record<string, string>
    );
  }

  private async uploadLinkedInImageSafe(
    accessToken: string,
    author: string,
    imageUrl: string,
    fetchFn: typeof fetch
  ): Promise<string | null> {
    try {
      const registerRes = await fetchFn("https://api.linkedin.com/v2/assets?action=registerUpload", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          registerUploadRequest: {
            recipes: ["urn:li:digitalmediaRecipe:feedshare-image"],
            owner: author,
            serviceRelationships: [{ relationshipType: "OWNER", identifier: "urn:li:userGeneratedContent" }],
          },
        }),
      });
      if (!registerRes.ok) return null;
      const regData: any = await registerRes.json().catch(() => null);
      const uploadUrl = regData?.value?.uploadMechanism?.["com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"]?.uploadUrl;
      const assetUrn = regData?.value?.asset;
      if (!uploadUrl || !assetUrn) return null;

      let imageBuffer: Buffer | null = null;
      if (imageUrl.startsWith("data:image/svg+xml")) {
        const commaIdx = imageUrl.indexOf(",");
        const meta = imageUrl.slice(0, commaIdx);
        const raw = imageUrl.slice(commaIdx + 1);
        const svgStr = meta.includes(";base64") ? Buffer.from(raw, "base64").toString("utf8") : decodeURIComponent(raw);
        const { Resvg } = await import("@resvg/resvg-js");
        const pngData = new Resvg(svgStr, { fitTo: { mode: "width", value: 1200 } }).render();
        imageBuffer = Buffer.from(pngData.asPng());
      } else if (imageUrl.startsWith("data:image/")) {
        const b64 = imageUrl.split(",")[1];
        if (b64) imageBuffer = Buffer.from(b64, "base64");
      } else if (/^https?:\/\//i.test(imageUrl)) {
        const imgRes = await fetchFn(imageUrl);
        if (imgRes.ok) imageBuffer = Buffer.from(await imgRes.arrayBuffer());
      }

      if (!imageBuffer || imageBuffer.length === 0) return null;

      const uploadRes = await fetchFn(uploadUrl, {
        method: "PUT",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/octet-stream" },
        body: new Uint8Array(imageBuffer),
      });
      return uploadRes.ok ? assetUrn : null;
    } catch {
      return null;
    }
  }
}

export const publicationCoordinator = new PublicationCoordinator();
