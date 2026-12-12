import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { getWorkspacePath } from "@brand-os/shared";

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

export interface LedgerRecord {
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

export interface OutboxRecord {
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

export interface ReserveInput {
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

export interface ReserveResult {
  acquired: boolean;
  outcome:
    | "RESERVED"
    | "SKIPPED_DUPLICATE"
    | "SKIPPED_ALREADY_PUBLISHED"
    | "RECONCILIATION_REQUIRED"
    | "IN_FLIGHT_CONFLICT";
  reason: string;
  record: LedgerRecord;
}

export interface IPublicationLedger {
  reservePublication(input: ReserveInput): Promise<ReserveResult>;
  markSubmitting(publicationId: string): Promise<LedgerRecord | null>;
  markPublished(
    publicationId: string,
    details: {
      externalPostId: string;
      externalPostUrl?: string;
      providerRequestId?: string;
      subStatuses?: Record<string, string>;
      partial?: boolean;
    }
  ): Promise<LedgerRecord | null>;
  markReconciliationRequired(publicationId: string, reason: string, uncertain?: boolean): Promise<LedgerRecord | null>;
  markFailed(
    publicationId: string,
    details: { retryable: boolean; reason: string; subStatuses?: Record<string, string> }
  ): Promise<LedgerRecord | null>;
  updateNotificationAndSubStatuses(
    publicationId: string,
    notificationStatus: "PENDING" | "SENT" | "WARNING" | "FAILED",
    subStatuses?: Record<string, string>
  ): Promise<LedgerRecord | null>;
  enqueueOutboxEvent(input: {
    eventId: string;
    publicationId: string;
    channel: "EMAIL" | "TELEGRAM" | "WEBHOOK";
    eventType: string;
    payload: Record<string, unknown>;
  }): Promise<{ created: boolean; record: OutboxRecord }>;
  markOutboxResult(eventId: string, success: boolean, errorMessage?: string): Promise<OutboxRecord | null>;
  listRecords(limit?: number): Promise<LedgerRecord[]>;
  listOutboxEvents(limit?: number): Promise<OutboxRecord[]>;
  hasPublishedNormalizedHash(
    platform: string,
    accountId: string,
    normalizedContentHash: string
  ): Promise<LedgerRecord | null>;
}

interface Snapshot {
  records: LedgerRecord[];
  outbox: OutboxRecord[];
}

function isBlockingState(status: LedgerState): boolean {
  return (
    status === "PUBLISHED" ||
    status === "PARTIALLY_COMPLETED" ||
    status === "UNKNOWN_OUTCOME" ||
    status === "RECONCILIATION_REQUIRED"
  );
}

/**
 * Self-contained atomic OS-lockfile durable ledger adapter used directly by @brand-os/publisher
 * when no external Prisma-backed ledger store is injected (or in isolated test sandboxes).
 */
export class FilePublicationLedger implements IPublicationLedger {
  private readonly filePath: string;
  private readonly lockPath: string;

  constructor(ledgerFilePath?: string) {
    this.filePath = ledgerFilePath
      ? path.resolve(ledgerFilePath)
      : getWorkspacePath("scratch", ".state", "publication_ledger.json");
    this.lockPath = `${this.filePath}.lock`;
  }

  private async withLock<T>(fn: (s: Snapshot) => { result: T; mutate?: boolean }): Promise<T> {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const deadline = Date.now() + 10_000;
    while (true) {
      try {
        const fd = fs.openSync(this.lockPath, "wx");
        try {
          fs.writeFileSync(fd, `${process.pid}:${Date.now()}`, "utf-8");
        } finally {
          fs.closeSync(fd);
        }
        break;
      } catch (err: any) {
        if (err?.code !== "EEXIST") throw err;
        try {
          const st = fs.statSync(this.lockPath);
          if (Date.now() - st.mtimeMs > 15_000) {
            fs.unlinkSync(this.lockPath);
            continue;
          }
        } catch {}
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for publication ledger lock: ${this.lockPath}`);
        }
        await new Promise((r) => setTimeout(r, 8 + Math.floor(Math.random() * 12)));
      }
    }

    try {
      let snap: Snapshot = { records: [], outbox: [] };
      if (fs.existsSync(this.filePath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf-8"));
          snap = {
            records: Array.isArray(parsed?.records) ? parsed.records : [],
            outbox: Array.isArray(parsed?.outbox) ? parsed.outbox : [],
          };
        } catch {}
      }
      const { result, mutate } = fn(snap);
      if (mutate) {
        const tmp = `${this.filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(snap, null, 2) + "\n", "utf-8");
        fs.renameSync(tmp, this.filePath);
      }
      return result;
    } finally {
      try {
        if (fs.existsSync(this.lockPath)) fs.unlinkSync(this.lockPath);
      } catch {}
    }
  }

  public async reservePublication(input: ReserveInput): Promise<ReserveResult> {
    const now = new Date();
    const nowIso = now.toISOString();
    const leaseExpiresIso = new Date(now.getTime() + (input.leaseMs ?? 120_000)).toISOString();

    return this.withLock<ReserveResult>((snap) => {
      const sameAccount = (r: LedgerRecord) => r.platform === input.platform && r.accountId === input.accountId;

      const dupContent = snap.records.find(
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
              reason: `Content hash (${dupContent.publicationId}) requires reconciliation (${dupContent.publicationStatus}).`,
              record: dupContent,
            },
          };
        }
        if (dupContent.publicationStatus === "RESERVED" || dupContent.publicationStatus === "PUBLISHING") {
          const expired = Boolean(dupContent.leaseExpiresAt && new Date(dupContent.leaseExpiresAt).getTime() <= now.getTime());
          if (dupContent.submittedAt) {
            dupContent.publicationStatus = "RECONCILIATION_REQUIRED";
            dupContent.reconciliationStatus = "PENDING";
            dupContent.failureReason = "Previous attempt submitted before crash/timeout; reconciliation required.";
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
          if (!expired) {
            return {
              result: {
                acquired: false,
                outcome: "IN_FLIGHT_CONFLICT",
                reason: `In-flight lock held by ${dupContent.publicationId} until ${dupContent.leaseExpiresAt}.`,
                record: dupContent,
              },
            };
          }
          dupContent.attemptCount += 1;
          dupContent.reservedAt = nowIso;
          dupContent.leaseExpiresAt = leaseExpiresIso;
          dupContent.lastAttemptAt = nowIso;
          dupContent.publicationStatus = "RESERVED";
          dupContent.failureReason = "Recovered expired pre-submission lease.";
          dupContent.updatedAt = nowIso;
          return {
            mutate: true,
            result: {
              acquired: true,
              outcome: "RESERVED",
              reason: "Recovered expired pre-submission reservation.",
              record: dupContent,
            },
          };
        }
        if (isBlockingState(dupContent.publicationStatus)) {
          return {
            result: {
              acquired: false,
              outcome: "SKIPPED_DUPLICATE",
              reason: `Normalized content hash already exists in durable ledger (${dupContent.publicationId}).`,
              record: dupContent,
            },
          };
        }
      }

      if (!input.skipSlotUniquenessCheck) {
        const slotMatch = snap.records.find(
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
                reason: `Slot ${input.scheduleSlot} already published for ${input.platform} (${slotMatch.externalPostId || slotMatch.publicationId}).`,
                record: slotMatch,
              },
            };
          }
          if (slotMatch.publicationStatus === "UNKNOWN_OUTCOME" || slotMatch.publicationStatus === "RECONCILIATION_REQUIRED") {
            return {
              result: {
                acquired: false,
                outcome: "RECONCILIATION_REQUIRED",
                reason: `Slot ${input.scheduleSlot} requires reconciliation before retry.`,
                record: slotMatch,
              },
            };
          }
          if (slotMatch.publicationStatus === "RESERVED" || slotMatch.publicationStatus === "PUBLISHING") {
            const expired = Boolean(slotMatch.leaseExpiresAt && new Date(slotMatch.leaseExpiresAt).getTime() <= now.getTime());
            if (slotMatch.submittedAt) {
              slotMatch.publicationStatus = "RECONCILIATION_REQUIRED";
              slotMatch.reconciliationStatus = "PENDING";
              slotMatch.failureReason = "Previous slot worker exited after submission; reconciliation required.";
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
            if (!expired) {
              return {
                result: {
                  acquired: false,
                  outcome: "IN_FLIGHT_CONFLICT",
                  reason: `Slot ${input.scheduleSlot} locked by ${slotMatch.publicationId}.`,
                  record: slotMatch,
                },
              };
            }
            slotMatch.attemptCount += 1;
            slotMatch.originalContentHash = input.originalContentHash;
            slotMatch.normalizedContentHash = input.normalizedContentHash;
            slotMatch.semanticFingerprint = input.semanticFingerprint;
            slotMatch.title = input.title ?? slotMatch.title;
            slotMatch.reservedAt = nowIso;
            slotMatch.leaseExpiresAt = leaseExpiresIso;
            slotMatch.lastAttemptAt = nowIso;
            slotMatch.publicationStatus = "RESERVED";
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
            slotMatch.originalContentHash = input.originalContentHash;
            slotMatch.normalizedContentHash = input.normalizedContentHash;
            slotMatch.semanticFingerprint = input.semanticFingerprint;
            slotMatch.title = input.title ?? slotMatch.title;
            slotMatch.reservedAt = nowIso;
            slotMatch.leaseExpiresAt = leaseExpiresIso;
            slotMatch.lastAttemptAt = nowIso;
            slotMatch.publicationStatus = "RESERVED";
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
                reason: `Slot ${input.scheduleSlot} is FAILED_PERMANENT (${slotMatch.failureReason || "non-retryable error"}).`,
                record: slotMatch,
              },
            };
          }
        }
      }

      const rec: LedgerRecord = {
        publicationId: input.publicationId || `pub_${now.getTime()}_${crypto.randomBytes(4).toString("hex")}`,
        platform: input.platform,
        accountId: input.accountId,
        organizationId: input.organizationId ?? null,
        pipelineId: input.pipelineId ?? null,
        executionId: input.executionId ?? null,
        scheduleSlot: input.scheduleSlot,
        publicationDate: input.publicationDate,
        scheduledTimezone: input.scheduledTimezone || "Asia/Kolkata",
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
      snap.records.unshift(rec);
      return {
        mutate: true,
        result: {
          acquired: true,
          outcome: "RESERVED",
          reason: "Atomic reservation acquired.",
          record: rec,
        },
      };
    });
  }

  public async markSubmitting(publicationId: string): Promise<LedgerRecord | null> {
    const nowIso = new Date().toISOString();
    return this.withLock<LedgerRecord | null>((snap) => {
      const found = snap.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      found.publicationStatus = "PUBLISHING";
      found.submittedAt = nowIso;
      found.lastAttemptAt = nowIso;
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
  }

  public async markPublished(
    publicationId: string,
    details: { externalPostId: string; externalPostUrl?: string; providerRequestId?: string; subStatuses?: Record<string, string>; partial?: boolean }
  ): Promise<LedgerRecord | null> {
    const nowIso = new Date().toISOString();
    return this.withLock<LedgerRecord | null>((snap) => {
      const found = snap.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      found.publicationStatus = details.partial ? "PARTIALLY_COMPLETED" : "PUBLISHED";
      found.externalPostId = details.externalPostId;
      found.externalPostUrl = details.externalPostUrl ?? found.externalPostUrl ?? null;
      found.providerRequestId = details.providerRequestId ?? found.providerRequestId ?? null;
      found.publishedAt = found.publishedAt || nowIso;
      if (found.reconciliationStatus === "PENDING") found.reconciliationStatus = "RECONCILED";
      found.failureReason = null;
      if (details.subStatuses) found.subStatuses = details.subStatuses;
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
  }

  public async markReconciliationRequired(
    publicationId: string,
    reason: string,
    uncertain: boolean = true
  ): Promise<LedgerRecord | null> {
    const nowIso = new Date().toISOString();
    return this.withLock<LedgerRecord | null>((snap) => {
      const found = snap.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      found.publicationStatus = uncertain ? "RECONCILIATION_REQUIRED" : "UNKNOWN_OUTCOME";
      found.reconciliationStatus = "PENDING";
      found.failureReason = reason;
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
  }

  public async markFailed(
    publicationId: string,
    details: { retryable: boolean; reason: string; subStatuses?: Record<string, string> }
  ): Promise<LedgerRecord | null> {
    const nowIso = new Date().toISOString();
    return this.withLock<LedgerRecord | null>((snap) => {
      const found = snap.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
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
  }

  public async updateNotificationAndSubStatuses(
    publicationId: string,
    notificationStatus: "PENDING" | "SENT" | "WARNING" | "FAILED",
    subStatuses?: Record<string, string>
  ): Promise<LedgerRecord | null> {
    const nowIso = new Date().toISOString();
    return this.withLock<LedgerRecord | null>((snap) => {
      const found = snap.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      found.notificationStatus = notificationStatus;
      if (subStatuses) found.subStatuses = { ...(found.subStatuses || {}), ...subStatuses };
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
  }

  public async enqueueOutboxEvent(input: {
    eventId: string;
    publicationId: string;
    channel: "EMAIL" | "TELEGRAM" | "WEBHOOK";
    eventType: string;
    payload: Record<string, unknown>;
  }): Promise<{ created: boolean; record: OutboxRecord }> {
    const nowIso = new Date().toISOString();
    return this.withLock<{ created: boolean; record: OutboxRecord }>((snap) => {
      const existing = snap.outbox.find((o) => o.eventId === input.eventId);
      if (existing) return { result: { created: false, record: existing } };
      const rec: OutboxRecord = {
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
      snap.outbox.unshift(rec);
      return { mutate: true, result: { created: true, record: rec } };
    });
  }

  public async markOutboxResult(
    eventId: string,
    success: boolean,
    errorMessage?: string
  ): Promise<OutboxRecord | null> {
    const nowIso = new Date().toISOString();
    return this.withLock<OutboxRecord | null>((snap) => {
      const found = snap.outbox.find((o) => o.eventId === eventId);
      if (!found) return { result: null };
      found.attempts += 1;
      found.status = success ? "SENT" : found.attempts >= 5 ? "DEAD_LETTER" : "FAILED";
      found.lastError = success ? null : errorMessage || "Delivery failed";
      found.sentAt = success ? nowIso : found.sentAt;
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
  }

  public async listRecords(limit: number = 100): Promise<LedgerRecord[]> {
    return this.withLock((s) => ({ result: s.records.slice(0, limit) }));
  }

  public async listOutboxEvents(limit: number = 100): Promise<OutboxRecord[]> {
    return this.withLock((s) => ({ result: s.outbox.slice(0, limit) }));
  }

  public async hasPublishedNormalizedHash(
    platform: string,
    accountId: string,
    normalizedContentHash: string
  ): Promise<LedgerRecord | null> {
    return this.withLock<LedgerRecord | null>((s) => ({
      result:
        s.records.find(
          (r) =>
            r.platform === platform &&
            r.accountId === accountId &&
            r.normalizedContentHash === normalizedContentHash &&
            isBlockingState(r.publicationStatus)
        ) || null,
    }));
  }
}

let globalLedgerInstance: IPublicationLedger | null = null;

export function setGlobalPublicationLedger(ledger: IPublicationLedger): void {
  globalLedgerInstance = ledger;
}

export class DistributedLedgerNotConfiguredError extends Error {
  public readonly code = "RESERVATION_STORAGE_UNAVAILABLE";

  constructor(message: string) {
    super(message);
    this.name = "DistributedLedgerNotConfiguredError";
  }
}

export function getGlobalPublicationLedger(options?: { requireDistributed?: boolean }): IPublicationLedger {
  if (!globalLedgerInstance) {
    const inTest = Boolean(process.env.VITEST || process.env.NODE_ENV === "test");
    const isProdOrLive =
      process.env.NODE_ENV === "production" || process.env.PUBLISH_MODE?.toUpperCase() === "LIVE";

    if ((options?.requireDistributed || isProdOrLive) && !inTest) {
      throw new DistributedLedgerNotConfiguredError(
        "Distributed PostgreSQL publication ledger is not bound. Refusing live publication without authoritative database storage."
      );
    }

    const defaultPath = inTest
      ? path.join(os.tmpdir(), `brandos-vitest-ledger-${process.pid}-${crypto.randomBytes(4).toString("hex")}.json`)
      : undefined;
    globalLedgerInstance = new FilePublicationLedger(defaultPath);
  }
  return globalLedgerInstance;
}
