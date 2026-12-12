import fs from "fs";
import path from "path";
import crypto from "crypto";
import { prisma } from "./index";

export type LedgerState =
  | "DRAFT"
  | "VALIDATING"
  | "REJECTED"
  | "APPROVED"
  | "RESERVED"
  | "PUBLISHING"
  | "PUBLISHED"
  | "PARTIALLY_COMPLETED"
  | "FAILED_RETRYABLE"
  | "FAILED_PERMANENT"
  | "SKIPPED_DUPLICATE"
  | "SKIPPED_ALREADY_PUBLISHED"
  | "UNKNOWN_OUTCOME"
  | "RECONCILIATION_REQUIRED";

export interface PublicationLedgerRecord {
  publicationId: string;
  platform: string;
  accountId: string;
  organizationId?: string | null;
  pipelineId?: string | null;
  executionId?: string | null;
  scheduleSlot: string;
  publicationDate: string;
  scheduledTimezone: string;
  contentId?: string | null;
  topicId?: string | null;
  projectId?: string | null;
  title?: string | null;
  originalContentHash: string;
  normalizedContentHash: string;
  semanticFingerprint: string;
  canonicalUrl?: string | null;
  imageHash?: string | null;
  publicationStatus: LedgerState;
  attemptCount: number;
  externalPostId?: string | null;
  externalPostUrl?: string | null;
  providerRequestId?: string | null;
  reservedAt?: string | null;
  leaseExpiresAt?: string | null;
  submittedAt?: string | null;
  publishedAt?: string | null;
  lastAttemptAt?: string | null;
  failureReason?: string | null;
  reconciliationStatus: "NONE" | "PENDING" | "RECONCILED" | "MANUAL_REVIEW_REQUIRED";
  notificationStatus: "PENDING" | "SENT" | "WARNING" | "FAILED";
  subStatuses?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationOutboxRecord {
  eventId: string;
  publicationId: string;
  channel: "EMAIL" | "TELEGRAM" | "WEBHOOK";
  eventType: string;
  status: "PENDING" | "SENT" | "FAILED" | "DEAD_LETTER";
  attempts: number;
  payload: Record<string, unknown>;
  lastError?: string | null;
  sentAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReservePublicationInput {
  publicationId?: string;
  platform: string;
  accountId: string;
  organizationId?: string | null;
  pipelineId?: string | null;
  executionId?: string | null;
  scheduleSlot: string;
  publicationDate: string;
  scheduledTimezone?: string;
  contentId?: string | null;
  topicId?: string | null;
  projectId?: string | null;
  title?: string | null;
  originalContentHash: string;
  normalizedContentHash: string;
  semanticFingerprint: string;
  canonicalUrl?: string | null;
  imageHash?: string | null;
  workerId?: string;
  leaseMs?: number;
  allowRetryAfterPreSubmitFailure?: boolean;
  skipSlotUniquenessCheck?: boolean;
}

export interface ReservePublicationResult {
  acquired: boolean;
  outcome:
    | "RESERVED"
    | "SKIPPED_DUPLICATE"
    | "SKIPPED_ALREADY_PUBLISHED"
    | "RECONCILIATION_REQUIRED"
    | "IN_FLIGHT_CONFLICT";
  reason: string;
  record: PublicationLedgerRecord;
}

interface LedgerSnapshot {
  records: PublicationLedgerRecord[];
  outbox: NotificationOutboxRecord[];
}

function defaultStateDir(): string {
  const root =
    process.env.BRAND_OS_ROOT ||
    process.env.WORKSPACE_ROOT ||
    process.cwd();
  return path.resolve(root, "scratch", ".state");
}

function isBlockingPublishedOrActiveStatus(status: LedgerState): boolean {
  return (
    status === "PUBLISHED" ||
    status === "PARTIALLY_COMPLETED" ||
    status === "UNKNOWN_OUTCOME" ||
    status === "RECONCILIATION_REQUIRED"
  );
}

/**
 * Durable, atomic account-scoped publication ledger & notification outbox.
 * Synchronizes atomic file storage (with OS-level O_CREAT|O_EXCL advisory locks
 * + atomic rename) and mirrors to PostgreSQL via Prisma when available.
 */
export class PublicationLedgerStore {
  private readonly ledgerFilePath: string;
  private readonly lockFilePath: string;
  private readonly usePrisma: boolean;

  constructor(options?: { ledgerFilePath?: string; stateDir?: string; usePrisma?: boolean }) {
    const baseDir = options?.stateDir || defaultStateDir();
    this.ledgerFilePath = options?.ledgerFilePath
      ? path.resolve(options.ledgerFilePath)
      : path.resolve(baseDir, "publication_ledger.json");
    this.lockFilePath = `${this.ledgerFilePath}.lock`;
    this.usePrisma =
      options?.usePrisma !== undefined
        ? options.usePrisma
        : Boolean(prisma) && process.env.NODE_ENV !== "test" && !process.env.VITEST;
  }

  public getLedgerFilePath(): string {
    return this.ledgerFilePath;
  }

  private ensureParentDir(): void {
    const dir = path.dirname(this.ledgerFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  private readSnapshotUnsafe(): LedgerSnapshot {
    this.ensureParentDir();
    if (!fs.existsSync(this.ledgerFilePath)) {
      return { records: [], outbox: [] };
    }
    try {
      const raw = fs.readFileSync(this.ledgerFilePath, "utf-8");
      const parsed = JSON.parse(raw);
      return {
        records: Array.isArray(parsed?.records) ? parsed.records : [],
        outbox: Array.isArray(parsed?.outbox) ? parsed.outbox : [],
      };
    } catch {
      return { records: [], outbox: [] };
    }
  }

  private writeSnapshotUnsafe(snapshot: LedgerSnapshot): void {
    this.ensureParentDir();
    const tmpPath = `${this.ledgerFilePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2) + "\n", "utf-8");
    fs.renameSync(tmpPath, this.ledgerFilePath);
  }

  private async withFileLock<T>(fn: (snapshot: LedgerSnapshot) => { result: T; mutate?: boolean }): Promise<T> {
    this.ensureParentDir();
    const deadline = Date.now() + 10_000;
    const staleLockMs = 15_000;

    while (true) {
      try {
        const fd = fs.openSync(this.lockFilePath, "wx");
        try {
          fs.writeFileSync(fd, `${process.pid}:${Date.now()}`, "utf-8");
        } finally {
          fs.closeSync(fd);
        }
        break;
      } catch (err: any) {
        if (err?.code !== "EEXIST") throw err;
        try {
          const stat = fs.statSync(this.lockFilePath);
          if (Date.now() - stat.mtimeMs > staleLockMs) {
            fs.unlinkSync(this.lockFilePath);
            continue;
          }
        } catch {
          // Lock disappeared concurrently
        }
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for publication ledger lock: ${this.lockFilePath}`);
        }
        await new Promise((r) => setTimeout(r, 8 + Math.floor(Math.random() * 15)));
      }
    }

    try {
      const snapshot = this.readSnapshotUnsafe();
      const { result, mutate } = fn(snapshot);
      if (mutate) {
        this.writeSnapshotUnsafe(snapshot);
      }
      return result;
    } finally {
      try {
        if (fs.existsSync(this.lockFilePath)) {
          fs.unlinkSync(this.lockFilePath);
        }
      } catch {
        // Ignore cleanup race
      }
    }
  }

  private async syncRecordToPrisma(record: PublicationLedgerRecord): Promise<void> {
    if (!this.usePrisma || !prisma?.publicationLedger) return;
    try {
      await prisma.publicationLedger.upsert({
        where: { publicationId: record.publicationId },
        create: {
          publicationId: record.publicationId,
          platform: record.platform,
          accountId: record.accountId,
          organizationId: record.organizationId ?? null,
          pipelineId: record.pipelineId ?? null,
          executionId: record.executionId ?? null,
          scheduleSlot: record.scheduleSlot,
          publicationDate: record.publicationDate,
          scheduledTimezone: record.scheduledTimezone,
          contentId: record.contentId ?? null,
          topicId: record.topicId ?? null,
          projectId: record.projectId ?? null,
          title: record.title ?? null,
          originalContentHash: record.originalContentHash,
          normalizedContentHash: record.normalizedContentHash,
          semanticFingerprint: record.semanticFingerprint,
          canonicalUrl: record.canonicalUrl ?? null,
          imageHash: record.imageHash ?? null,
          publicationStatus: record.publicationStatus,
          attemptCount: record.attemptCount,
          externalPostId: record.externalPostId ?? null,
          externalPostUrl: record.externalPostUrl ?? null,
          providerRequestId: record.providerRequestId ?? null,
          reservedAt: record.reservedAt ? new Date(record.reservedAt) : null,
          leaseExpiresAt: record.leaseExpiresAt ? new Date(record.leaseExpiresAt) : null,
          submittedAt: record.submittedAt ? new Date(record.submittedAt) : null,
          publishedAt: record.publishedAt ? new Date(record.publishedAt) : null,
          lastAttemptAt: record.lastAttemptAt ? new Date(record.lastAttemptAt) : null,
          failureReason: record.failureReason ?? null,
          reconciliationStatus: record.reconciliationStatus,
          notificationStatus: record.notificationStatus,
          subStatuses: record.subStatuses ?? undefined,
        },
        update: {
          publicationStatus: record.publicationStatus,
          attemptCount: record.attemptCount,
          externalPostId: record.externalPostId ?? null,
          externalPostUrl: record.externalPostUrl ?? null,
          providerRequestId: record.providerRequestId ?? null,
          reservedAt: record.reservedAt ? new Date(record.reservedAt) : null,
          leaseExpiresAt: record.leaseExpiresAt ? new Date(record.leaseExpiresAt) : null,
          submittedAt: record.submittedAt ? new Date(record.submittedAt) : null,
          publishedAt: record.publishedAt ? new Date(record.publishedAt) : null,
          lastAttemptAt: record.lastAttemptAt ? new Date(record.lastAttemptAt) : null,
          failureReason: record.failureReason ?? null,
          reconciliationStatus: record.reconciliationStatus,
          notificationStatus: record.notificationStatus,
          subStatuses: record.subStatuses ?? undefined,
        },
      });
    } catch {
      // Postgres offline in standalone/CI test environments: atomic file ledger remains authoritative.
    }
  }

  /**
   * Atomically reserves a slot + content hash for (platform, accountId).
   * Handles concurrent races, stale pre-submission lease recovery, and post-submission crash protection.
   */
  public async reservePublication(input: ReservePublicationInput): Promise<ReservePublicationResult> {
    const now = new Date();
    const nowIso = now.toISOString();
    const leaseMs = input.leaseMs ?? 120_000;
    const leaseExpiresIso = new Date(now.getTime() + leaseMs).toISOString();
    const scheduledTimezone = input.scheduledTimezone || "Asia/Kolkata";

    const res = await this.withFileLock<ReservePublicationResult>((snapshot) => {
      const sameAccount = (r: PublicationLedgerRecord) =>
        r.platform === input.platform && r.accountId === input.accountId;

      // 1. Check content duplicate against any prior published, partially completed, in-flight, or unknown record
      const dupContent = snapshot.records.find(
        (r) =>
          sameAccount(r) &&
          r.normalizedContentHash === input.normalizedContentHash &&
          r.publicationStatus !== "REJECTED" &&
          r.publicationStatus !== "SKIPPED_DUPLICATE" &&
          r.publicationStatus !== "SKIPPED_ALREADY_PUBLISHED" &&
          r.publicationStatus !== "FAILED_RETRYABLE"
      );

      if (dupContent) {
        if (dupContent.publicationStatus === "UNKNOWN_OUTCOME" || dupContent.publicationStatus === "RECONCILIATION_REQUIRED") {
          return {
            result: {
              acquired: false,
              outcome: "RECONCILIATION_REQUIRED",
              reason: `Identical content (${dupContent.publicationId}) has uncertain provider outcome (${dupContent.publicationStatus}); reconcile before retrying.`,
              record: dupContent,
            },
          };
        }
        if (dupContent.publicationStatus === "RESERVED" || dupContent.publicationStatus === "PUBLISHING") {
          const leaseExpired = Boolean(dupContent.leaseExpiresAt && new Date(dupContent.leaseExpiresAt).getTime() <= now.getTime());
          if (dupContent.submittedAt) {
            dupContent.publicationStatus = "RECONCILIATION_REQUIRED";
            dupContent.reconciliationStatus = "PENDING";
            dupContent.failureReason = "Previous worker crashed or timed out after API submission; reconciliation required.";
            dupContent.updatedAt = nowIso;
            return {
              mutate: true,
              result: {
                acquired: false,
                outcome: "RECONCILIATION_REQUIRED",
                reason: dupContent.failureReason,
                record: dupContent,
              },
            };
          }
          if (!leaseExpired) {
            return {
              result: {
                acquired: false,
                outcome: "IN_FLIGHT_CONFLICT",
                reason: `Another worker (${dupContent.publicationId}) holds an active reservation lease until ${dupContent.leaseExpiresAt}.`,
                record: dupContent,
              },
            };
          }
          // Pre-submit lease expired cleanly: take over reservation in place!
          dupContent.attemptCount += 1;
          dupContent.reservedAt = nowIso;
          dupContent.leaseExpiresAt = leaseExpiresIso;
          dupContent.lastAttemptAt = nowIso;
          dupContent.executionId = input.executionId || dupContent.executionId;
          dupContent.pipelineId = input.pipelineId || dupContent.pipelineId;
          dupContent.publicationStatus = "RESERVED";
          dupContent.failureReason = "Recovered expired pre-submission reservation.";
          dupContent.updatedAt = nowIso;
          return {
            mutate: true,
            result: {
              acquired: true,
              outcome: "RESERVED",
              reason: "Recovered stale pre-submission reservation.",
              record: dupContent,
            },
          };
        }

        if (isBlockingPublishedOrActiveStatus(dupContent.publicationStatus)) {
          return {
            result: {
              acquired: false,
              outcome: "SKIPPED_DUPLICATE",
              reason: `Normalized content hash already published for ${input.platform} account (${dupContent.publicationId}, externalId=${dupContent.externalPostId || "N/A"}).`,
              record: dupContent,
            },
          };
        }
      }

      // 2. Check scheduleSlot uniqueness for (platform, accountId, scheduleSlot)
      if (!input.skipSlotUniquenessCheck) {
        const slotMatch = snapshot.records.find(
          (r) =>
            sameAccount(r) &&
            r.scheduleSlot === input.scheduleSlot &&
            r.publicationStatus !== "REJECTED" &&
            r.publicationStatus !== "SKIPPED_DUPLICATE" &&
            r.publicationStatus !== "SKIPPED_ALREADY_PUBLISHED"
        );

        if (slotMatch) {
          if (slotMatch.publicationStatus === "PUBLISHED" || slotMatch.publicationStatus === "PARTIALLY_COMPLETED") {
            return {
              result: {
                acquired: false,
                outcome: "SKIPPED_ALREADY_PUBLISHED",
                reason: `Slot ${input.scheduleSlot} already published on ${input.platform} (externalId=${slotMatch.externalPostId || "N/A"}).`,
                record: slotMatch,
              },
            };
          }
          if (slotMatch.publicationStatus === "UNKNOWN_OUTCOME" || slotMatch.publicationStatus === "RECONCILIATION_REQUIRED") {
            return {
              result: {
                acquired: false,
                outcome: "RECONCILIATION_REQUIRED",
                reason: `Slot ${input.scheduleSlot} requires reconciliation before retrying.`,
                record: slotMatch,
              },
            };
          }
          if (slotMatch.publicationStatus === "RESERVED" || slotMatch.publicationStatus === "PUBLISHING") {
            const leaseExpired = Boolean(slotMatch.leaseExpiresAt && new Date(slotMatch.leaseExpiresAt).getTime() <= now.getTime());
            if (slotMatch.submittedAt) {
              slotMatch.publicationStatus = "RECONCILIATION_REQUIRED";
              slotMatch.reconciliationStatus = "PENDING";
              slotMatch.failureReason = "Previous worker exited after submitting slot request; reconciliation required.";
              slotMatch.updatedAt = nowIso;
              return {
                mutate: true,
                result: {
                  acquired: false,
                  outcome: "RECONCILIATION_REQUIRED",
                  reason: slotMatch.failureReason,
                  record: slotMatch,
                },
              };
            }
            if (!leaseExpired) {
              return {
                result: {
                  acquired: false,
                  outcome: "IN_FLIGHT_CONFLICT",
                  reason: `Slot ${input.scheduleSlot} is currently locked by ${slotMatch.publicationId}.`,
                  record: slotMatch,
                },
              };
            }
            // Recover expired pre-submission slot lease
            slotMatch.attemptCount += 1;
            slotMatch.title = input.title || slotMatch.title;
            slotMatch.originalContentHash = input.originalContentHash;
            slotMatch.normalizedContentHash = input.normalizedContentHash;
            slotMatch.semanticFingerprint = input.semanticFingerprint;
            slotMatch.publicationStatus = "RESERVED";
            slotMatch.reservedAt = nowIso;
            slotMatch.leaseExpiresAt = leaseExpiresIso;
            slotMatch.lastAttemptAt = nowIso;
            slotMatch.failureReason = "Recovered expired pre-submission slot lease.";
            slotMatch.updatedAt = nowIso;
            return {
              mutate: true,
              result: {
                acquired: true,
                outcome: "RESERVED",
                reason: "Recovered expired slot reservation.",
                record: slotMatch,
              },
            };
          }
          if (slotMatch.publicationStatus === "FAILED_RETRYABLE" && input.allowRetryAfterPreSubmitFailure !== false) {
            slotMatch.attemptCount += 1;
            slotMatch.title = input.title || slotMatch.title;
            slotMatch.originalContentHash = input.originalContentHash;
            slotMatch.normalizedContentHash = input.normalizedContentHash;
            slotMatch.semanticFingerprint = input.semanticFingerprint;
            slotMatch.publicationStatus = "RESERVED";
            slotMatch.reservedAt = nowIso;
            slotMatch.leaseExpiresAt = leaseExpiresIso;
            slotMatch.lastAttemptAt = nowIso;
            slotMatch.updatedAt = nowIso;
            return {
              mutate: true,
              result: {
                acquired: true,
                outcome: "RESERVED",
                reason: "Retrying confirmed pre-submission failure.",
                record: slotMatch,
              },
            };
          }
          if (slotMatch.publicationStatus === "FAILED_PERMANENT") {
            return {
              result: {
                acquired: false,
                outcome: "SKIPPED_ALREADY_PUBLISHED",
                reason: `Slot ${input.scheduleSlot} marked FAILED_PERMANENT (${slotMatch.failureReason || "auth/policy error"}); fix configuration before retrying.`,
                record: slotMatch,
              },
            };
          }
        }
      }

      // 3. Create new durable reservation
      const pubId =
        input.publicationId ||
        `pub_${now.getTime()}_${crypto.randomBytes(4).toString("hex")}`;
      const record: PublicationLedgerRecord = {
        publicationId: pubId,
        platform: input.platform,
        accountId: input.accountId,
        organizationId: input.organizationId ?? null,
        pipelineId: input.pipelineId ?? null,
        executionId: input.executionId ?? null,
        scheduleSlot: input.scheduleSlot,
        publicationDate: input.publicationDate,
        scheduledTimezone,
        contentId: input.contentId ?? null,
        topicId: input.topicId ?? null,
        projectId: input.projectId ?? null,
        title: input.title ?? null,
        originalContentHash: input.originalContentHash,
        normalizedContentHash: input.normalizedContentHash,
        semanticFingerprint: input.semanticFingerprint,
        canonicalUrl: input.canonicalUrl ?? null,
        imageHash: input.imageHash ?? null,
        publicationStatus: "RESERVED",
        attemptCount: 1,
        externalPostId: null,
        externalPostUrl: null,
        providerRequestId: null,
        reservedAt: nowIso,
        leaseExpiresAt: leaseExpiresIso,
        submittedAt: null,
        publishedAt: null,
        lastAttemptAt: nowIso,
        failureReason: null,
        reconciliationStatus: "NONE",
        notificationStatus: "PENDING",
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      snapshot.records.unshift(record);
      return {
        mutate: true,
        result: {
          acquired: true,
          outcome: "RESERVED",
          reason: "Atomic reservation acquired.",
          record,
        },
      };
    });

    if (res.acquired) {
      await this.syncRecordToPrisma(res.record);
    }
    return res;
  }

  public async markSubmitting(publicationId: string): Promise<PublicationLedgerRecord | null> {
    const nowIso = new Date().toISOString();
    const rec = await this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      found.publicationStatus = "PUBLISHING";
      found.submittedAt = nowIso;
      found.lastAttemptAt = nowIso;
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
    if (rec) await this.syncRecordToPrisma(rec);
    return rec;
  }

  public async markPublished(
    publicationId: string,
    details: {
      externalPostId: string;
      externalPostUrl?: string;
      providerRequestId?: string;
      subStatuses?: Record<string, string>;
      partial?: boolean;
    }
  ): Promise<PublicationLedgerRecord | null> {
    const nowIso = new Date().toISOString();
    const rec = await this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      found.publicationStatus = details.partial ? "PARTIALLY_COMPLETED" : "PUBLISHED";
      found.externalPostId = details.externalPostId;
      found.externalPostUrl = details.externalPostUrl ?? found.externalPostUrl ?? null;
      found.providerRequestId = details.providerRequestId ?? found.providerRequestId ?? null;
      found.publishedAt = found.publishedAt || nowIso;
      found.reconciliationStatus = found.reconciliationStatus === "PENDING" ? "RECONCILED" : found.reconciliationStatus;
      found.failureReason = null;
      if (details.subStatuses) found.subStatuses = details.subStatuses;
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
    if (rec) await this.syncRecordToPrisma(rec);
    return rec;
  }

  public async markReconciliationRequired(
    publicationId: string,
    reason: string,
    uncertain: boolean = true
  ): Promise<PublicationLedgerRecord | null> {
    const nowIso = new Date().toISOString();
    const rec = await this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      found.publicationStatus = uncertain ? "RECONCILIATION_REQUIRED" : "UNKNOWN_OUTCOME";
      found.reconciliationStatus = "PENDING";
      found.failureReason = reason;
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
    if (rec) await this.syncRecordToPrisma(rec);
    return rec;
  }

  public async markFailed(
    publicationId: string,
    details: { retryable: boolean; reason: string; subStatuses?: Record<string, string> }
  ): Promise<PublicationLedgerRecord | null> {
    const nowIso = new Date().toISOString();
    const rec = await this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      // Never downgrade an already accepted external post to failed!
      if (found.publicationStatus === "PUBLISHED" || found.publicationStatus === "PARTIALLY_COMPLETED" || found.externalPostId) {
        found.publicationStatus = "PARTIALLY_COMPLETED";
        found.failureReason = details.reason;
        if (details.subStatuses) found.subStatuses = details.subStatuses;
        found.updatedAt = nowIso;
        return { mutate: true, result: found };
      }
      found.publicationStatus = details.retryable ? "FAILED_RETRYABLE" : "FAILED_PERMANENT";
      found.failureReason = details.reason;
      if (details.subStatuses) found.subStatuses = details.subStatuses;
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
    if (rec) await this.syncRecordToPrisma(rec);
    return rec;
  }

  public async updateNotificationAndSubStatuses(
    publicationId: string,
    notificationStatus: "PENDING" | "SENT" | "WARNING" | "FAILED",
    subStatuses?: Record<string, string>
  ): Promise<PublicationLedgerRecord | null> {
    const nowIso = new Date().toISOString();
    const rec = await this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      found.notificationStatus = notificationStatus;
      if (subStatuses) {
        found.subStatuses = { ...(found.subStatuses || {}), ...subStatuses };
      }
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
    if (rec) await this.syncRecordToPrisma(rec);
    return rec;
  }

  public async enqueueOutboxEvent(input: {
    eventId: string;
    publicationId: string;
    channel: "EMAIL" | "TELEGRAM" | "WEBHOOK";
    eventType: string;
    payload: Record<string, unknown>;
  }): Promise<{ created: boolean; record: NotificationOutboxRecord }> {
    const nowIso = new Date().toISOString();
    return this.withFileLock<{ created: boolean; record: NotificationOutboxRecord }>((snapshot) => {
      const existing = snapshot.outbox.find((o) => o.eventId === input.eventId);
      if (existing) {
        return { result: { created: false, record: existing } };
      }
      const record: NotificationOutboxRecord = {
        eventId: input.eventId,
        publicationId: input.publicationId,
        channel: input.channel,
        eventType: input.eventType,
        status: "PENDING",
        attempts: 0,
        payload: input.payload,
        lastError: null,
        sentAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      snapshot.outbox.unshift(record);
      return { mutate: true, result: { created: true, record } };
    });
  }

  public async markOutboxResult(
    eventId: string,
    success: boolean,
    errorMessage?: string
  ): Promise<NotificationOutboxRecord | null> {
    const nowIso = new Date().toISOString();
    return this.withFileLock<NotificationOutboxRecord | null>((snapshot) => {
      const existing = snapshot.outbox.find((o) => o.eventId === eventId);
      if (!existing) return { result: null };
      existing.attempts += 1;
      existing.status = success ? "SENT" : existing.attempts >= 5 ? "DEAD_LETTER" : "FAILED";
      existing.lastError = success ? null : errorMessage || "Delivery failed";
      existing.sentAt = success ? nowIso : existing.sentAt;
      existing.updatedAt = nowIso;
      return { mutate: true, result: existing };
    });
  }

  public async listRecords(limit: number = 100): Promise<PublicationLedgerRecord[]> {
    return this.withFileLock((snapshot) => ({
      result: snapshot.records.slice(0, limit),
    }));
  }

  public async listOutboxEvents(limit: number = 100): Promise<NotificationOutboxRecord[]> {
    return this.withFileLock((snapshot) => ({
      result: snapshot.outbox.slice(0, limit),
    }));
  }

  public async hasPublishedNormalizedHash(
    platform: string,
    accountId: string,
    normalizedContentHash: string
  ): Promise<PublicationLedgerRecord | null> {
    return this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find(
        (r) =>
          r.platform === platform &&
          r.accountId === accountId &&
          r.normalizedContentHash === normalizedContentHash &&
          isBlockingPublishedOrActiveStatus(r.publicationStatus)
      );
      return { result: found || null };
    });
  }
}

export const publicationLedgerStore = new PublicationLedgerStore();
