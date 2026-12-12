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

export type LedgerStorageMode = "postgres" | "file";

export class ReservationStorageUnavailableError extends Error {
  public readonly code = "RESERVATION_STORAGE_UNAVAILABLE";

  constructor(message: string) {
    super(message);
    this.name = "ReservationStorageUnavailableError";
  }
}

export class LeaseOwnershipLostError extends Error {
  public readonly code = "LEASE_OWNERSHIP_LOST";

  constructor(message: string) {
    super(message);
    this.name = "LeaseOwnershipLostError";
  }
}

export interface LeaseOwnership {
  publicationId: string;
  leaseOwnerId: string;
  leaseToken: string;
  fencingVersion: number;
}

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
  leaseOwnerId?: string | null;
  leaseToken?: string | null;
  fencingVersion?: number;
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
  ownership?: LeaseOwnership;
}

interface LedgerSnapshot {
  records: PublicationLedgerRecord[];
  outbox: NotificationOutboxRecord[];
}

function defaultStateDir(): string {
  const root = process.env.BRAND_OS_ROOT || process.env.WORKSPACE_ROOT || process.cwd();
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

function mapPrismaRowToRecord(row: any): PublicationLedgerRecord {
  return {
    publicationId: row.publicationId,
    platform: row.platform,
    accountId: row.accountId,
    organizationId: row.organizationId ?? null,
    pipelineId: row.pipelineId ?? null,
    executionId: row.executionId ?? null,
    scheduleSlot: row.scheduleSlot,
    publicationDate: row.publicationDate,
    scheduledTimezone: row.scheduledTimezone || "Asia/Kolkata",
    contentId: row.contentId ?? null,
    topicId: row.topicId ?? null,
    projectId: row.projectId ?? null,
    title: row.title ?? null,
    originalContentHash: row.originalContentHash,
    normalizedContentHash: row.normalizedContentHash,
    semanticFingerprint: row.semanticFingerprint,
    canonicalUrl: row.canonicalUrl ?? null,
    imageHash: row.imageHash ?? null,
    publicationStatus: row.publicationStatus as LedgerState,
    attemptCount: Number(row.attemptCount || 0),
    externalPostId: row.externalPostId ?? null,
    externalPostUrl: row.externalPostUrl ?? null,
    providerRequestId: row.providerRequestId ?? null,
    reservedAt: row.reservedAt ? new Date(row.reservedAt).toISOString() : null,
    leaseExpiresAt: row.leaseExpiresAt ? new Date(row.leaseExpiresAt).toISOString() : null,
    leaseOwnerId: row.leaseOwnerId ?? null,
    leaseToken: row.leaseToken ?? null,
    fencingVersion: typeof row.fencingVersion === "number" ? row.fencingVersion : Number(row.fencingVersion || 1),
    submittedAt: row.submittedAt ? new Date(row.submittedAt).toISOString() : null,
    publishedAt: row.publishedAt ? new Date(row.publishedAt).toISOString() : null,
    lastAttemptAt: row.lastAttemptAt ? new Date(row.lastAttemptAt).toISOString() : null,
    failureReason: row.failureReason ?? null,
    reconciliationStatus: (row.reconciliationStatus || "NONE") as PublicationLedgerRecord["reconciliationStatus"],
    notificationStatus: (row.notificationStatus || "PENDING") as PublicationLedgerRecord["notificationStatus"],
    subStatuses: row.subStatuses && typeof row.subStatuses === "object" ? (row.subStatuses as Record<string, string>) : undefined,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : new Date().toISOString(),
  };
}

function mapOutboxRowToRecord(row: any): NotificationOutboxRecord {
  return {
    eventId: row.eventId,
    publicationId: row.publicationId,
    channel: row.channel as NotificationOutboxRecord["channel"],
    eventType: row.eventType,
    status: row.status as NotificationOutboxRecord["status"],
    attempts: Number(row.attempts || 0),
    payload: row.payload && typeof row.payload === "object" ? (row.payload as Record<string, unknown>) : {},
    lastError: row.lastError ?? null,
    sentAt: row.sentAt ? new Date(row.sentAt).toISOString() : null,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : new Date().toISOString(),
  };
}

function isUniqueConstraintError(err: any): boolean {
  return err?.code === "P2002" || Boolean(typeof err?.message === "string" && err.message.includes("Unique constraint failed"));
}

function resolveStorageMode(options?: {
  storageMode?: LedgerStorageMode;
  ledgerFilePath?: string;
  usePrisma?: boolean;
  allowFileInProd?: boolean;
}): LedgerStorageMode {
  if (options?.storageMode) {
    if (
      options.storageMode === "file" &&
      !options.allowFileInProd &&
      process.env.NODE_ENV === "production" &&
      process.env.PUBLISH_MODE?.toUpperCase() === "LIVE"
    ) {
      throw new ReservationStorageUnavailableError(
        "File-based publication ledger cannot be used for distributed production LIVE publishing. Configure PostgreSQL."
      );
    }
    return options.storageMode;
  }

  if (options?.usePrisma === true) return "postgres";
  if (options?.usePrisma === false && options?.ledgerFilePath) return "file";

  const isProdOrLive =
    process.env.NODE_ENV === "production" || process.env.PUBLISH_MODE?.toUpperCase() === "LIVE";
  const inVitest = Boolean(process.env.VITEST || process.env.NODE_ENV === "test");
  const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());

  if (options?.ledgerFilePath && !isProdOrLive) {
    return "file";
  }
  if (isProdOrLive || (!inVitest && hasDatabaseUrl)) {
    return "postgres";
  }
  return "file";
}

/**
 * Authoritative durable publication ledger & notification outbox.
 * Uses PostgreSQL (via Prisma transactions + unique constraints + conditional lease CAS)
 * for distributed production runs, and fails closed if database reservation storage
 * is unreachable. File-locked mode is reserved strictly for isolated development/unit tests.
 */
export class PublicationLedgerStore {
  private readonly storageMode: LedgerStorageMode;
  private readonly ledgerFilePath: string;
  private readonly lockFilePath: string;
  private readonly prismaClient: any;

  constructor(options?: {
    ledgerFilePath?: string;
    stateDir?: string;
    usePrisma?: boolean;
    storageMode?: LedgerStorageMode;
    prismaClient?: any;
    allowFileInProd?: boolean;
  }) {
    const baseDir = options?.stateDir || defaultStateDir();
    this.ledgerFilePath = options?.ledgerFilePath
      ? path.resolve(options.ledgerFilePath)
      : path.resolve(baseDir, "publication_ledger.json");
    this.lockFilePath = `${this.ledgerFilePath}.lock`;
    this.storageMode = resolveStorageMode(options);
    this.prismaClient = options?.prismaClient !== undefined ? options.prismaClient : prisma;
  }

  public getStorageMode(): LedgerStorageMode {
    return this.storageMode;
  }

  public getLedgerFilePath(): string {
    return this.ledgerFilePath;
  }

  private assertPostgresClient(): any {
    if (!this.prismaClient || typeof this.prismaClient.$transaction !== "function" || !this.prismaClient.publicationLedger) {
      throw new ReservationStorageUnavailableError(
        "Authoritative PostgreSQL client is unavailable. Failing closed to protect against duplicate external publishing."
      );
    }
    return this.prismaClient;
  }

  private wrapPostgresError(operation: string, err: any): never {
    if (err instanceof ReservationStorageUnavailableError || err instanceof LeaseOwnershipLostError) throw err;
    const msg = err?.message || String(err);
    throw new ReservationStorageUnavailableError(
      `PostgreSQL reservation storage failure during ${operation}: ${msg}`
    );
  }

  private async getPostgresNow(dbOrTx: any): Promise<Date> {
    if (typeof dbOrTx.$queryRaw === "function") {
      try {
        const res = await dbOrTx.$queryRaw`SELECT CURRENT_TIMESTAMP AS now`;
        if (Array.isArray(res) && res[0]?.now) {
          return new Date(res[0].now);
        }
      } catch (err: any) {
        this.wrapPostgresError("getPostgresNow", err);
      }
    }
    return new Date();
  }

  private generateLeaseIdentity(input: ReservePublicationInput): { leaseOwnerId: string; leaseToken: string } {
    const ownerBase = input.workerId || input.executionId || `worker_${process.pid}`;
    const leaseOwnerId = `${ownerBase}_${crypto.randomBytes(4).toString("hex")}`;
    const leaseToken = crypto.randomBytes(16).toString("hex");
    return { leaseOwnerId, leaseToken };
  }

  private extractOwnership(record: {
    publicationId: string;
    leaseOwnerId?: string | null;
    leaseToken?: string | null;
    fencingVersion?: number;
  }): LeaseOwnership {
    return {
      publicationId: record.publicationId,
      leaseOwnerId: record.leaseOwnerId || "",
      leaseToken: record.leaseToken || "",
      fencingVersion: Number(record.fencingVersion || 1),
    };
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
    const raw = fs.readFileSync(this.ledgerFilePath, "utf-8");
    const parsed = JSON.parse(raw);
    return {
      records: Array.isArray(parsed?.records) ? parsed.records : [],
      outbox: Array.isArray(parsed?.outbox) ? parsed.outbox : [],
    };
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
        } catch {}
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
      } catch {}
    }
  }

  private classifyExistingPostgresRow(
    row: any,
    matchKind: "CONTENT" | "SLOT",
    input: ReservePublicationInput
  ): ReservePublicationResult {
    const record = mapPrismaRowToRecord(row);
    const nowMs = Date.now();

    if (row.publicationStatus === "UNKNOWN_OUTCOME" || row.publicationStatus === "RECONCILIATION_REQUIRED") {
      return {
        acquired: false,
        outcome: "RECONCILIATION_REQUIRED",
        reason: `Existing publication (${row.publicationId}) is locked in ${row.publicationStatus}; reconcile before retrying.`,
        record,
      };
    }

    if (row.publicationStatus === "RESERVED" || row.publicationStatus === "PUBLISHING") {
      const expired = Boolean(row.leaseExpiresAt && new Date(row.leaseExpiresAt).getTime() <= nowMs);
      if (row.submittedAt) {
        if (!expired) {
          return {
            acquired: false,
            outcome: "IN_FLIGHT_CONFLICT",
            reason: `Another worker (${row.publicationId}) is actively submitting external request.`,
            record,
          };
        }
        return {
          acquired: false,
          outcome: "RECONCILIATION_REQUIRED",
          reason: `Existing publication (${row.publicationId}) submitted at ${new Date(row.submittedAt).toISOString()} before worker completion; reconciliation required.`,
          record,
        };
      }
      if (!row.leaseExpiresAt || !expired) {
        return {
          acquired: false,
          outcome: "IN_FLIGHT_CONFLICT",
          reason: `Another worker (${row.publicationId}) holds an active PostgreSQL lease until ${row.leaseExpiresAt}.`,
          record,
        };
      }
      return {
        acquired: false,
        outcome: "IN_FLIGHT_CONFLICT",
        reason: `Concurrent claim conflict on ${row.publicationId}.`,
        record,
      };
    }

    if (row.publicationStatus === "PUBLISHED" || row.publicationStatus === "PARTIALLY_COMPLETED") {
      return {
        acquired: false,
        outcome: matchKind === "CONTENT" ? "SKIPPED_DUPLICATE" : "SKIPPED_ALREADY_PUBLISHED",
        reason:
          matchKind === "CONTENT"
            ? `Normalized content hash already published in PostgreSQL ledger (${row.publicationId}, externalId=${row.externalPostId || "N/A"}).`
            : `Slot ${input.scheduleSlot} already published in PostgreSQL ledger (externalId=${row.externalPostId || "N/A"}).`,
        record,
      };
    }

    return {
      acquired: false,
      outcome: "SKIPPED_ALREADY_PUBLISHED",
      reason: `Publication (${row.publicationId}) blocked in PostgreSQL state ${row.publicationStatus}.`,
      record,
    };
  }

  private async reservePostgres(input: ReservePublicationInput): Promise<ReservePublicationResult> {
    const db = this.assertPostgresClient();
    const leaseMs = input.leaseMs ?? 120_000;
    const scheduledTimezone = input.scheduledTimezone || "Asia/Kolkata";
    const pubId = input.publicationId || `pub_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const { leaseOwnerId, leaseToken } = this.generateLeaseIdentity(input);

    try {
      return await db.$transaction(async (tx: any) => {
        const dbNow = await this.getPostgresNow(tx);
        const leaseExpiresAt = new Date(dbNow.getTime() + leaseMs);

        const tryReclaimExpiredPreSubmit = async (existingRow: any, scopeLabel: string): Promise<ReservePublicationResult> => {
          const expired = Boolean(existingRow.leaseExpiresAt && new Date(existingRow.leaseExpiresAt).getTime() <= dbNow.getTime());
          if (existingRow.submittedAt) {
            if (!expired) {
              return {
                acquired: false,
                outcome: "IN_FLIGHT_CONFLICT",
                reason: `Active worker (${existingRow.publicationId}) is currently submitting ${scopeLabel} request.`,
                record: mapPrismaRowToRecord(existingRow),
              };
            }
            await tx.publicationLedger.updateMany({
              where: {
                publicationId: existingRow.publicationId,
                fencingVersion: existingRow.fencingVersion,
                submittedAt: { not: null },
              },
              data: {
                publicationStatus: "RECONCILIATION_REQUIRED",
                reconciliationStatus: "PENDING",
                failureReason: "Previous worker submitted request before lease expired; reconciliation required.",
              },
            });
            const updated = await tx.publicationLedger.findUnique({ where: { publicationId: existingRow.publicationId } });
            return {
              acquired: false,
              outcome: "RECONCILIATION_REQUIRED",
              reason: updated?.failureReason || "Reconciliation required.",
              record: mapPrismaRowToRecord(updated || existingRow),
            };
          }

          if (expired) {
            let claimedCount = 0;
            if (typeof tx.$executeRaw === "function") {
              claimedCount = await tx.$executeRaw`
                UPDATE "publication_ledger"
                SET "attemptCount" = "attemptCount" + 1,
                    "title" = COALESCE(${input.title ?? null}, "title"),
                    "originalContentHash" = ${input.originalContentHash},
                    "normalizedContentHash" = ${input.normalizedContentHash},
                    "semanticFingerprint" = ${input.semanticFingerprint},
                    "leaseOwnerId" = ${leaseOwnerId},
                    "leaseToken" = ${leaseToken},
                    "fencingVersion" = "fencingVersion" + 1,
                    "executionId" = COALESCE(${input.executionId ?? null}, "executionId"),
                    "pipelineId" = COALESCE(${input.pipelineId ?? null}, "pipelineId"),
                    "publicationStatus" = 'RESERVED'::"PublicationLedgerState",
                    "reservedAt" = CURRENT_TIMESTAMP,
                    "leaseExpiresAt" = CURRENT_TIMESTAMP + (${leaseMs} * INTERVAL '1 millisecond'),
                    "lastAttemptAt" = CURRENT_TIMESTAMP,
                    "failureReason" = ${`Recovered expired pre-submission ${scopeLabel} lease.`},
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE "publicationId" = ${existingRow.publicationId}
                  AND "fencingVersion" = ${existingRow.fencingVersion}
                  AND "publicationStatus" IN ('RESERVED'::"PublicationLedgerState", 'PUBLISHING'::"PublicationLedgerState")
                  AND "submittedAt" IS NULL
                  AND "leaseExpiresAt" <= CURRENT_TIMESTAMP
              `;
            } else {
              const claim = await tx.publicationLedger.updateMany({
                where: {
                  publicationId: existingRow.publicationId,
                  fencingVersion: existingRow.fencingVersion,
                  updatedAt: existingRow.updatedAt,
                  submittedAt: null,
                },
                data: {
                  attemptCount: { increment: 1 },
                  title: input.title ?? existingRow.title,
                  originalContentHash: input.originalContentHash,
                  normalizedContentHash: input.normalizedContentHash,
                  semanticFingerprint: input.semanticFingerprint,
                  leaseOwnerId,
                  leaseToken,
                  fencingVersion: Number(existingRow.fencingVersion || 1) + 1,
                  reservedAt: dbNow,
                  leaseExpiresAt,
                  lastAttemptAt: dbNow,
                  executionId: input.executionId ?? existingRow.executionId,
                  pipelineId: input.pipelineId ?? existingRow.pipelineId,
                  publicationStatus: "RESERVED",
                  failureReason: `Recovered expired pre-submission ${scopeLabel} lease.`,
                },
              });
              claimedCount = claim.count;
            }

            const current = await tx.publicationLedger.findUnique({ where: { publicationId: existingRow.publicationId } });
            if (claimedCount === 1 && current) {
              const mapped = mapPrismaRowToRecord(current);
              return {
                acquired: true,
                outcome: "RESERVED",
                reason: `Recovered expired pre-submission PostgreSQL ${scopeLabel} lease.`,
                record: mapped,
                ownership: this.extractOwnership(mapped),
              };
            }
            return {
              acquired: false,
              outcome: "IN_FLIGHT_CONFLICT",
              reason: `Concurrent worker reclaimed expired ${scopeLabel} lease first.`,
              record: mapPrismaRowToRecord(current || existingRow),
            };
          }

          return this.classifyExistingPostgresRow(existingRow, scopeLabel === "content" ? "CONTENT" : "SLOT", input);
        };

        // 1. Check existing content hash uniqueness for (platform, accountId, normalizedContentHash)
        const dupContent = await tx.publicationLedger.findUnique({
          where: {
            platform_accountId_normalizedContentHash: {
              platform: input.platform,
              accountId: input.accountId,
              normalizedContentHash: input.normalizedContentHash,
            },
          },
        });

        if (dupContent) {
          if (dupContent.publicationStatus === "RESERVED" || dupContent.publicationStatus === "PUBLISHING") {
            return tryReclaimExpiredPreSubmit(dupContent, "content");
          }

          if (dupContent.publicationStatus === "FAILED_RETRYABLE" && input.allowRetryAfterPreSubmitFailure !== false && !dupContent.submittedAt) {
            const claim = await tx.publicationLedger.updateMany({
              where: {
                publicationId: dupContent.publicationId,
                publicationStatus: "FAILED_RETRYABLE",
                fencingVersion: dupContent.fencingVersion,
                submittedAt: null,
              },
              data: {
                attemptCount: { increment: 1 },
                leaseOwnerId,
                leaseToken,
                fencingVersion: { increment: 1 },
                reservedAt: dbNow,
                leaseExpiresAt,
                lastAttemptAt: dbNow,
                executionId: input.executionId ?? dupContent.executionId,
                pipelineId: input.pipelineId ?? dupContent.pipelineId,
                publicationStatus: "RESERVED",
                failureReason: null,
              },
            });
            const current = await tx.publicationLedger.findUnique({ where: { publicationId: dupContent.publicationId } });
            if (claim.count === 1 && current) {
              const mapped = mapPrismaRowToRecord(current);
              return {
                acquired: true,
                outcome: "RESERVED",
                reason: "Retrying confirmed pre-submission failure in PostgreSQL ledger.",
                record: mapped,
                ownership: this.extractOwnership(mapped),
              };
            }
          }

          return this.classifyExistingPostgresRow(dupContent, "CONTENT", input);
        }

        // 2. Check slot uniqueness for (platform, accountId, scheduleSlot)
        if (!input.skipSlotUniquenessCheck) {
          const slotMatch = await tx.publicationLedger.findUnique({
            where: {
              platform_accountId_scheduleSlot: {
                platform: input.platform,
                accountId: input.accountId,
                scheduleSlot: input.scheduleSlot,
              },
            },
          });

          if (slotMatch) {
            if (slotMatch.publicationStatus === "RESERVED" || slotMatch.publicationStatus === "PUBLISHING") {
              return tryReclaimExpiredPreSubmit(slotMatch, "slot");
            }

            if (slotMatch.publicationStatus === "FAILED_RETRYABLE" && input.allowRetryAfterPreSubmitFailure !== false && !slotMatch.submittedAt) {
              const claim = await tx.publicationLedger.updateMany({
                where: {
                  publicationId: slotMatch.publicationId,
                  publicationStatus: "FAILED_RETRYABLE",
                  fencingVersion: slotMatch.fencingVersion,
                  submittedAt: null,
                },
                data: {
                  attemptCount: { increment: 1 },
                  title: input.title ?? slotMatch.title,
                  originalContentHash: input.originalContentHash,
                  normalizedContentHash: input.normalizedContentHash,
                  semanticFingerprint: input.semanticFingerprint,
                  leaseOwnerId,
                  leaseToken,
                  fencingVersion: { increment: 1 },
                  reservedAt: dbNow,
                  leaseExpiresAt,
                  lastAttemptAt: dbNow,
                  executionId: input.executionId ?? slotMatch.executionId,
                  pipelineId: input.pipelineId ?? slotMatch.pipelineId,
                  publicationStatus: "RESERVED",
                  failureReason: null,
                },
              });
              const current = await tx.publicationLedger.findUnique({ where: { publicationId: slotMatch.publicationId } });
              if (claim.count === 1 && current) {
                const mapped = mapPrismaRowToRecord(current);
                return {
                  acquired: true,
                  outcome: "RESERVED",
                  reason: "Retrying confirmed pre-submission slot failure in PostgreSQL ledger.",
                  record: mapped,
                  ownership: this.extractOwnership(mapped),
                };
              }
            }

            return this.classifyExistingPostgresRow(slotMatch, "SLOT", input);
          }
        }

        // 3. Atomic INSERT guarded by DB unique constraints
        const created = await tx.publicationLedger.create({
          data: {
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
            leaseOwnerId,
            leaseToken,
            fencingVersion: 1,
            reservedAt: dbNow,
            leaseExpiresAt,
            lastAttemptAt: dbNow,
            reconciliationStatus: "NONE",
            notificationStatus: "PENDING",
          },
        });

        await tx.publicationAttempt.create({
          data: {
            publicationId: created.publicationId,
            attemptNumber: 1,
            workerId: leaseOwnerId,
            stage: "RESERVE",
            status: "RESERVED",
          },
        });

        const mapped = mapPrismaRowToRecord(created);
        return {
          acquired: true,
          outcome: "RESERVED",
          reason: "Atomic PostgreSQL reservation acquired.",
          record: mapped,
          ownership: this.extractOwnership(mapped),
        };
      });
    } catch (err: any) {
      if (isUniqueConstraintError(err)) {
        // Concurrent worker won INSERT race: re-query authoritative PostgreSQL winner safely
        const winningByHash = await db.publicationLedger
          .findUnique({
            where: {
              platform_accountId_normalizedContentHash: {
                platform: input.platform,
                accountId: input.accountId,
                normalizedContentHash: input.normalizedContentHash,
              },
            },
          })
          .catch(() => null);
        if (winningByHash) {
          return this.classifyExistingPostgresRow(winningByHash, "CONTENT", input);
        }
        const winningBySlot = await db.publicationLedger
          .findUnique({
            where: {
              platform_accountId_scheduleSlot: {
                platform: input.platform,
                accountId: input.accountId,
                scheduleSlot: input.scheduleSlot,
              },
            },
          })
          .catch(() => null);
        if (winningBySlot) {
          return this.classifyExistingPostgresRow(winningBySlot, "SLOT", input);
        }
        throw new ReservationStorageUnavailableError(
          `Unique constraint race detected in PostgreSQL without resolvable winner row: ${err?.message}`
        );
      }
      this.wrapPostgresError("reservePublication", err);
    }
  }

  /**
   * Atomically reserves a slot + content hash for (platform, accountId).
   */
  public async reservePublication(input: ReservePublicationInput): Promise<ReservePublicationResult> {
    if (this.storageMode === "postgres") {
      return this.reservePostgres(input);
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const leaseMs = input.leaseMs ?? 120_000;
    const leaseExpiresIso = new Date(now.getTime() + leaseMs).toISOString();
    const scheduledTimezone = input.scheduledTimezone || "Asia/Kolkata";

    return this.withFileLock<ReservePublicationResult>((snapshot) => {
      const sameAccount = (r: PublicationLedgerRecord) => r.platform === input.platform && r.accountId === input.accountId;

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
            if (!leaseExpired) {
              return {
                result: {
                  acquired: false,
                  outcome: "IN_FLIGHT_CONFLICT",
                  reason: `Active worker (${dupContent.publicationId}) is currently submitting external request.`,
                  record: dupContent,
                },
              };
            }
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
          const newIdentity = this.generateLeaseIdentity(input);
          dupContent.attemptCount += 1;
          dupContent.leaseOwnerId = newIdentity.leaseOwnerId;
          dupContent.leaseToken = newIdentity.leaseToken;
          dupContent.fencingVersion = Number(dupContent.fencingVersion || 1) + 1;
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
              ownership: this.extractOwnership(dupContent),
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
              if (!leaseExpired) {
                return {
                  result: {
                    acquired: false,
                    outcome: "IN_FLIGHT_CONFLICT",
                    reason: `Active worker (${slotMatch.publicationId}) is currently submitting slot request.`,
                    record: slotMatch,
                  },
                };
              }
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
            const newIdentity = this.generateLeaseIdentity(input);
            slotMatch.attemptCount += 1;
            slotMatch.title = input.title || slotMatch.title;
            slotMatch.originalContentHash = input.originalContentHash;
            slotMatch.normalizedContentHash = input.normalizedContentHash;
            slotMatch.semanticFingerprint = input.semanticFingerprint;
            slotMatch.leaseOwnerId = newIdentity.leaseOwnerId;
            slotMatch.leaseToken = newIdentity.leaseToken;
            slotMatch.fencingVersion = Number(slotMatch.fencingVersion || 1) + 1;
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
                ownership: this.extractOwnership(slotMatch),
              },
            };
          }
          if (slotMatch.publicationStatus === "FAILED_RETRYABLE" && input.allowRetryAfterPreSubmitFailure !== false) {
            const newIdentity = this.generateLeaseIdentity(input);
            slotMatch.attemptCount += 1;
            slotMatch.title = input.title || slotMatch.title;
            slotMatch.originalContentHash = input.originalContentHash;
            slotMatch.normalizedContentHash = input.normalizedContentHash;
            slotMatch.semanticFingerprint = input.semanticFingerprint;
            slotMatch.leaseOwnerId = newIdentity.leaseOwnerId;
            slotMatch.leaseToken = newIdentity.leaseToken;
            slotMatch.fencingVersion = Number(slotMatch.fencingVersion || 1) + 1;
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
                ownership: this.extractOwnership(slotMatch),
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

      const pubId = input.publicationId || `pub_${now.getTime()}_${crypto.randomBytes(4).toString("hex")}`;
      const newIdentity = this.generateLeaseIdentity(input);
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
        leaseOwnerId: newIdentity.leaseOwnerId,
        leaseToken: newIdentity.leaseToken,
        fencingVersion: 1,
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
          reason: "Atomic file reservation acquired.",
          record,
          ownership: this.extractOwnership(record),
        },
      };
    });
  }

  private assertValidOwnershipObject(ownership?: LeaseOwnership): asserts ownership is LeaseOwnership {
    if (!ownership || !ownership.leaseOwnerId || !ownership.leaseToken || !ownership.fencingVersion) {
      throw new LeaseOwnershipLostError("LEASE_OWNERSHIP_LOST: Missing lease ownership credentials for fenced transition.");
    }
  }

  public async renewLease(
    publicationId: string,
    ownership: LeaseOwnership,
    leaseMs: number = 120_000
  ): Promise<PublicationLedgerRecord> {
    this.assertValidOwnershipObject(ownership);

    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      try {
        let updatedCount = 0;
        if (typeof db.$executeRaw === "function") {
          updatedCount = await db.$executeRaw`
            UPDATE "publication_ledger"
            SET "leaseExpiresAt" = CURRENT_TIMESTAMP + (${leaseMs} * INTERVAL '1 millisecond'),
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE "publicationId" = ${publicationId}
              AND "leaseOwnerId" = ${ownership.leaseOwnerId}
              AND "leaseToken" = ${ownership.leaseToken}
              AND "fencingVersion" = ${ownership.fencingVersion}
              AND "publicationStatus" = 'RESERVED'::"PublicationLedgerState"
              AND "submittedAt" IS NULL
              AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" > CURRENT_TIMESTAMP)
          `;
        } else {
          const dbNow = await this.getPostgresNow(db);
          const nextExpiry = new Date(dbNow.getTime() + leaseMs);
          const res = await db.publicationLedger.updateMany({
            where: {
              publicationId,
              leaseOwnerId: ownership.leaseOwnerId,
              leaseToken: ownership.leaseToken,
              fencingVersion: ownership.fencingVersion,
              publicationStatus: "RESERVED",
              submittedAt: null,
              leaseExpiresAt: { gt: dbNow },
            },
            data: { leaseExpiresAt: nextExpiry },
          });
          updatedCount = res.count;
        }
        if (updatedCount !== 1) {
          throw new LeaseOwnershipLostError(
            `LEASE_OWNERSHIP_LOST: Failed to renew lease for ${publicationId} (owner=${ownership.leaseOwnerId}, version=${ownership.fencingVersion}).`
          );
        }
        const row = await db.publicationLedger.findUnique({ where: { publicationId } });
        return mapPrismaRowToRecord(row);
      } catch (err: any) {
        this.wrapPostgresError("renewLease", err);
      }
    }

    const nowMs = Date.now();
    const nextIso = new Date(nowMs + leaseMs).toISOString();
    return this.withFileLock<PublicationLedgerRecord>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (
        !found ||
        found.leaseOwnerId !== ownership.leaseOwnerId ||
        found.leaseToken !== ownership.leaseToken ||
        found.fencingVersion !== ownership.fencingVersion ||
        found.publicationStatus !== "RESERVED" ||
        found.submittedAt ||
        (found.leaseExpiresAt && new Date(found.leaseExpiresAt).getTime() <= nowMs)
      ) {
        throw new LeaseOwnershipLostError(
          `LEASE_OWNERSHIP_LOST: Stale or expired ownership cannot renew lease for ${publicationId}.`
        );
      }
      found.leaseExpiresAt = nextIso;
      found.updatedAt = new Date().toISOString();
      return { mutate: true, result: found };
    });
  }

  public async markSubmitting(publicationId: string, ownership: LeaseOwnership): Promise<PublicationLedgerRecord | null> {
    this.assertValidOwnershipObject(ownership);

    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      try {
        let updatedCount = 0;
        if (typeof db.$executeRaw === "function") {
          updatedCount = await db.$executeRaw`
            UPDATE "publication_ledger"
            SET "publicationStatus" = 'PUBLISHING'::"PublicationLedgerState",
                "submittedAt" = CURRENT_TIMESTAMP,
                "lastAttemptAt" = CURRENT_TIMESTAMP,
                "updatedAt" = CURRENT_TIMESTAMP
            WHERE "publicationId" = ${publicationId}
              AND "leaseOwnerId" = ${ownership.leaseOwnerId}
              AND "leaseToken" = ${ownership.leaseToken}
              AND "fencingVersion" = ${ownership.fencingVersion}
              AND "publicationStatus" = 'RESERVED'::"PublicationLedgerState"
              AND "submittedAt" IS NULL
              AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" > CURRENT_TIMESTAMP)
          `;
        } else {
          const dbNow = await this.getPostgresNow(db);
          const res = await db.publicationLedger.updateMany({
            where: {
              publicationId,
              leaseOwnerId: ownership.leaseOwnerId,
              leaseToken: ownership.leaseToken,
              fencingVersion: ownership.fencingVersion,
              publicationStatus: "RESERVED",
              submittedAt: null,
              leaseExpiresAt: { gt: dbNow },
            },
            data: {
              publicationStatus: "PUBLISHING",
              submittedAt: dbNow,
              lastAttemptAt: dbNow,
            },
          });
          updatedCount = res.count;
        }
        if (updatedCount !== 1) {
          throw new LeaseOwnershipLostError(
            `LEASE_OWNERSHIP_LOST: Stale or expired reservation (${publicationId}, owner=${ownership.leaseOwnerId}, version=${ownership.fencingVersion}) refused transition to PUBLISHING.`
          );
        }
        const updated = await db.publicationLedger.findUnique({ where: { publicationId } });
        return updated ? mapPrismaRowToRecord(updated) : null;
      } catch (err: any) {
        this.wrapPostgresError("markSubmitting", err);
      }
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    return this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (!found) {
        throw new LeaseOwnershipLostError(`LEASE_OWNERSHIP_LOST: Publication ${publicationId} missing.`);
      }
      if (
        found.leaseOwnerId !== ownership.leaseOwnerId ||
        found.leaseToken !== ownership.leaseToken ||
        found.fencingVersion !== ownership.fencingVersion ||
        found.publicationStatus !== "RESERVED" ||
        found.submittedAt ||
        (found.leaseExpiresAt && new Date(found.leaseExpiresAt).getTime() <= nowMs)
      ) {
        throw new LeaseOwnershipLostError(
          `LEASE_OWNERSHIP_LOST: Stale or expired ownership (${publicationId}, version=${ownership.fencingVersion}) refused transition to PUBLISHING.`
        );
      }
      found.publicationStatus = "PUBLISHING";
      found.submittedAt = nowIso;
      found.lastAttemptAt = nowIso;
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
  }

  public async markPublished(
    publicationId: string,
    details: {
      externalPostId: string;
      externalPostUrl?: string;
      providerRequestId?: string;
      subStatuses?: Record<string, string>;
      partial?: boolean;
      ownership?: LeaseOwnership;
      reconciledFromPending?: boolean;
      expectedFencingVersion?: number;
    }
  ): Promise<PublicationLedgerRecord | null> {
    if (!details.reconciledFromPending) {
      this.assertValidOwnershipObject(details.ownership);
    }

    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      const now = await this.getPostgresNow(db);
      try {
        const existing = await db.publicationLedger.findUnique({ where: { publicationId } });
        if (!existing) return null;

        const nextStatus = details.partial ? "PARTIALLY_COMPLETED" : "PUBLISHED";
        const whereClause: any = details.ownership
          ? {
              publicationId,
              leaseOwnerId: details.ownership.leaseOwnerId,
              leaseToken: details.ownership.leaseToken,
              fencingVersion: details.ownership.fencingVersion,
              publicationStatus: { in: ["RESERVED", "PUBLISHING", "PUBLISHED", "PARTIALLY_COMPLETED"] },
            }
          : {
              publicationId,
              ...(details.expectedFencingVersion !== undefined ? { fencingVersion: details.expectedFencingVersion } : {}),
              publicationStatus: { in: ["RECONCILIATION_REQUIRED", "UNKNOWN_OUTCOME"] },
            };

        const res = await db.publicationLedger.updateMany({
          where: whereClause,
          data: {
            publicationStatus: nextStatus,
            externalPostId: details.externalPostId,
            externalPostUrl: details.externalPostUrl ?? existing.externalPostUrl ?? null,
            providerRequestId: details.providerRequestId ?? existing.providerRequestId ?? null,
            publishedAt: existing.publishedAt || now,
            reconciliationStatus: existing.reconciliationStatus === "PENDING" ? "RECONCILED" : existing.reconciliationStatus,
            failureReason: null,
            subStatuses: details.subStatuses ?? existing.subStatuses ?? undefined,
          },
        });

        if (res.count !== 1) {
          throw new LeaseOwnershipLostError(
            `LEASE_OWNERSHIP_LOST: Ownership validation failed during markPublished for ${publicationId}.`
          );
        }
        const updated = await db.publicationLedger.findUnique({ where: { publicationId } });
        return updated ? mapPrismaRowToRecord(updated) : null;
      } catch (err: any) {
        this.wrapPostgresError("markPublished", err);
      }
    }

    const nowIso = new Date().toISOString();
    return this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      if (details.ownership) {
        if (
          found.leaseOwnerId !== details.ownership.leaseOwnerId ||
          found.leaseToken !== details.ownership.leaseToken ||
          found.fencingVersion !== details.ownership.fencingVersion ||
          !["RESERVED", "PUBLISHING", "PUBLISHED", "PARTIALLY_COMPLETED"].includes(found.publicationStatus)
        ) {
          throw new LeaseOwnershipLostError(`LEASE_OWNERSHIP_LOST: Stale owner refused markPublished for ${publicationId}.`);
        }
      } else if (!["RECONCILIATION_REQUIRED", "UNKNOWN_OUTCOME"].includes(found.publicationStatus)) {
        throw new LeaseOwnershipLostError(`LEASE_OWNERSHIP_LOST: Cannot reconcile record in status ${found.publicationStatus}.`);
      }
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
    uncertain: boolean = true,
    ownership?: LeaseOwnership
  ): Promise<PublicationLedgerRecord | null> {
    this.assertValidOwnershipObject(ownership);

    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      try {
        const res = await db.publicationLedger.updateMany({
          where: {
            publicationId,
            leaseOwnerId: ownership.leaseOwnerId,
            leaseToken: ownership.leaseToken,
            fencingVersion: ownership.fencingVersion,
            publicationStatus: { in: ["RESERVED", "PUBLISHING", "UNKNOWN_OUTCOME"] },
          },
          data: {
            publicationStatus: uncertain ? "RECONCILIATION_REQUIRED" : "UNKNOWN_OUTCOME",
            reconciliationStatus: "PENDING",
            failureReason: reason,
          },
        });
        if (res.count !== 1) {
          throw new LeaseOwnershipLostError(
            `LEASE_OWNERSHIP_LOST: Stale owner refused markReconciliationRequired for ${publicationId}.`
          );
        }
        const updated = await db.publicationLedger.findUnique({ where: { publicationId } });
        return updated ? mapPrismaRowToRecord(updated) : null;
      } catch (err: any) {
        this.wrapPostgresError("markReconciliationRequired", err);
      }
    }

    const nowIso = new Date().toISOString();
    return this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      if (
        found.leaseOwnerId !== ownership.leaseOwnerId ||
        found.leaseToken !== ownership.leaseToken ||
        found.fencingVersion !== ownership.fencingVersion ||
        !["RESERVED", "PUBLISHING", "UNKNOWN_OUTCOME"].includes(found.publicationStatus)
      ) {
        throw new LeaseOwnershipLostError(`LEASE_OWNERSHIP_LOST: Stale owner refused markReconciliationRequired for ${publicationId}.`);
      }
      found.publicationStatus = uncertain ? "RECONCILIATION_REQUIRED" : "UNKNOWN_OUTCOME";
      found.reconciliationStatus = "PENDING";
      found.failureReason = reason;
      found.updatedAt = nowIso;
      return { mutate: true, result: found };
    });
  }

  public async markFailed(
    publicationId: string,
    details: { retryable: boolean; reason: string; subStatuses?: Record<string, string>; ownership: LeaseOwnership }
  ): Promise<PublicationLedgerRecord | null> {
    this.assertValidOwnershipObject(details.ownership);

    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      try {
        const res = await db.publicationLedger.updateMany({
          where: {
            publicationId,
            leaseOwnerId: details.ownership.leaseOwnerId,
            leaseToken: details.ownership.leaseToken,
            fencingVersion: details.ownership.fencingVersion,
            publicationStatus: { in: ["RESERVED", "PUBLISHING"] },
          },
          data: {
            publicationStatus: details.retryable ? "FAILED_RETRYABLE" : "FAILED_PERMANENT",
            failureReason: details.reason,
            ...(details.subStatuses ? { subStatuses: details.subStatuses } : {}),
          },
        });
        if (res.count !== 1) {
          throw new LeaseOwnershipLostError(
            `LEASE_OWNERSHIP_LOST: Stale owner refused markFailed for ${publicationId}; existing status preserved.`
          );
        }
        const updated = await db.publicationLedger.findUnique({ where: { publicationId } });
        return updated ? mapPrismaRowToRecord(updated) : null;
      } catch (err: any) {
        this.wrapPostgresError("markFailed", err);
      }
    }

    const nowIso = new Date().toISOString();
    return this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      if (
        found.leaseOwnerId !== details.ownership.leaseOwnerId ||
        found.leaseToken !== details.ownership.leaseToken ||
        found.fencingVersion !== details.ownership.fencingVersion ||
        !["RESERVED", "PUBLISHING"].includes(found.publicationStatus)
      ) {
        throw new LeaseOwnershipLostError(
          `LEASE_OWNERSHIP_LOST: Stale owner refused markFailed for ${publicationId}; existing status preserved.`
        );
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
  ): Promise<PublicationLedgerRecord | null> {
    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      try {
        const existing = await db.publicationLedger.findUnique({ where: { publicationId } });
        if (!existing) return null;
        const mergedSub = subStatuses
          ? { ...(existing.subStatuses && typeof existing.subStatuses === "object" ? existing.subStatuses : {}), ...subStatuses }
          : existing.subStatuses;
        const updated = await db.publicationLedger.update({
          where: { publicationId },
          data: {
            notificationStatus,
            subStatuses: mergedSub ?? undefined,
          },
        });
        return mapPrismaRowToRecord(updated);
      } catch (err: any) {
        this.wrapPostgresError("updateNotificationAndSubStatuses", err);
      }
    }

    const nowIso = new Date().toISOString();
    return this.withFileLock<PublicationLedgerRecord | null>((snapshot) => {
      const found = snapshot.records.find((r) => r.publicationId === publicationId);
      if (!found) return { result: null };
      found.notificationStatus = notificationStatus;
      if (subStatuses) {
        found.subStatuses = { ...(found.subStatuses || {}), ...subStatuses };
      }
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
  }): Promise<{ created: boolean; record: NotificationOutboxRecord }> {
    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      try {
        const created = await db.notificationOutbox.create({
          data: {
            eventId: input.eventId,
            publicationId: input.publicationId,
            channel: input.channel,
            eventType: input.eventType,
            status: "PENDING",
            attempts: 0,
            payload: input.payload,
          },
        });
        return { created: true, record: mapOutboxRowToRecord(created) };
      } catch (err: any) {
        if (isUniqueConstraintError(err)) {
          const existing = await db.notificationOutbox.findUnique({ where: { eventId: input.eventId } });
          if (existing) return { created: false, record: mapOutboxRowToRecord(existing) };
        }
        this.wrapPostgresError("enqueueOutboxEvent", err);
      }
    }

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
    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      try {
        const existing = await db.notificationOutbox.findUnique({ where: { eventId } });
        if (!existing) return null;
        const nextAttempts = Number(existing.attempts || 0) + 1;
        const updated = await db.notificationOutbox.update({
          where: { eventId },
          data: {
            attempts: nextAttempts,
            status: success ? "SENT" : nextAttempts >= 5 ? "DEAD_LETTER" : "FAILED",
            lastError: success ? null : errorMessage || "Delivery failed",
            sentAt: success ? new Date() : existing.sentAt,
          },
        });
        return mapOutboxRowToRecord(updated);
      } catch (err: any) {
        this.wrapPostgresError("markOutboxResult", err);
      }
    }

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
    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      try {
        const rows = await db.publicationLedger.findMany({
          orderBy: { createdAt: "desc" },
          take: limit,
        });
        return rows.map(mapPrismaRowToRecord);
      } catch (err: any) {
        this.wrapPostgresError("listRecords", err);
      }
    }

    return this.withFileLock((snapshot) => ({
      result: snapshot.records.slice(0, limit),
    }));
  }

  public async listOutboxEvents(limit: number = 100): Promise<NotificationOutboxRecord[]> {
    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      try {
        const rows = await db.notificationOutbox.findMany({
          orderBy: { createdAt: "desc" },
          take: limit,
        });
        return rows.map(mapOutboxRowToRecord);
      } catch (err: any) {
        this.wrapPostgresError("listOutboxEvents", err);
      }
    }

    return this.withFileLock((snapshot) => ({
      result: snapshot.outbox.slice(0, limit),
    }));
  }

  public async hasPublishedNormalizedHash(
    platform: string,
    accountId: string,
    normalizedContentHash: string
  ): Promise<PublicationLedgerRecord | null> {
    if (this.storageMode === "postgres") {
      const db = this.assertPostgresClient();
      try {
        const found = await db.publicationLedger.findUnique({
          where: {
            platform_accountId_normalizedContentHash: {
              platform,
              accountId,
              normalizedContentHash,
            },
          },
        });
        if (!found) return null;
        return isBlockingPublishedOrActiveStatus(found.publicationStatus as LedgerState)
          ? mapPrismaRowToRecord(found)
          : null;
      } catch (err: any) {
        this.wrapPostgresError("hasPublishedNormalizedHash", err);
      }
    }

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

let defaultStoreInstance: PublicationLedgerStore | null = null;

export function getPublicationLedgerStore(): PublicationLedgerStore {
  if (!defaultStoreInstance) {
    defaultStoreInstance = new PublicationLedgerStore();
  }
  return defaultStoreInstance;
}

export const publicationLedgerStore = new Proxy({} as PublicationLedgerStore, {
  get(_target, prop) {
    const inst = getPublicationLedgerStore() as any;
    const val = inst[prop];
    return typeof val === "function" ? val.bind(inst) : val;
  },
});
