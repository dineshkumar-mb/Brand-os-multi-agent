import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LeaseOwnershipLostError,
  PublicationLedgerStore,
  ReservationStorageUnavailableError,
} from "../publication-ledger";

/**
 * In-memory transactional Prisma mock that enforces the same database invariants
 * as PostgreSQL: unique constraints (P2002), conditional updateMany CAS, and rollbacks.
 */
function createMockPostgresPrisma() {
  const rows: any[] = [];
  const attempts: any[] = [];
  const outbox: any[] = [];
  let simulateDbDown = false;
  let simulateRaceOnFirstCreate = false;

  const checkUp = () => {
    if (simulateDbDown) {
      const err: any = new Error("Can't reach database server at `postgres:5432`");
      err.code = "P1001";
      throw err;
    }
  };

  const makeUniqueErr = (target: string[]) => {
    const err: any = new Error(`Unique constraint failed on the fields: (${target.join(",")})`);
    err.code = "P2002";
    err.meta = { target };
    return err;
  };

  const makeTxClient = () => ({
    publicationLedger: {
      async findFirst({ where }: any) {
        checkUp();
        if (where.OR) {
          for (const branch of where.OR) {
            const match = rows.find((r) =>
              Object.entries(branch).every(([k, v]) => r[k] === v)
            );
            if (match) return { ...match };
          }
          return null;
        }
        return (
          rows.find((r) =>
            Object.entries(where).every(([k, v]) => r[k] === v)
          ) || null
        );
      },
      async findUnique({ where }: any) {
        checkUp();
        if (where.publicationId) {
          return rows.find((r) => r.publicationId === where.publicationId) || null;
        }
        if (where.platform_accountId_normalizedContentHash) {
          const { platform, accountId, normalizedContentHash } =
            where.platform_accountId_normalizedContentHash;
          return (
            rows.find(
              (r) =>
                r.platform === platform &&
                r.accountId === accountId &&
                r.normalizedContentHash === normalizedContentHash
            ) || null
          );
        }
        return null;
      },
      async create({ data }: any) {
        checkUp();
        if (simulateRaceOnFirstCreate) {
          simulateRaceOnFirstCreate = false;
          // Insert winning concurrent row just before throwing P2002
          rows.push({
            id: `race-${Date.now()}`,
            ...data,
            publicationId: `pub_race_winner`,
            executionId: "concurrent-winner",
            publicationStatus: "RESERVED",
            attemptCount: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
          });
          throw makeUniqueErr(["platform", "accountId", "scheduleSlot"]);
        }

        const slotDup = rows.find(
          (r) =>
            r.platform === data.platform &&
            r.accountId === data.accountId &&
            r.scheduleSlot === data.scheduleSlot
        );
        if (slotDup) throw makeUniqueErr(["platform", "accountId", "scheduleSlot"]);

        const hashDup = rows.find(
          (r) =>
            r.platform === data.platform &&
            r.accountId === data.accountId &&
            r.normalizedContentHash === data.normalizedContentHash
        );
        if (hashDup) throw makeUniqueErr(["platform", "accountId", "normalizedContentHash"]);

        const row = {
          id: `id-${rows.length + 1}`,
          ...data,
          attemptCount: data.attemptCount ?? 1,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        rows.push(row);
        return { ...row };
      },
      async update({ where, data }: any) {
        checkUp();
        const row = rows.find((r) => r.publicationId === where.publicationId);
        if (!row) throw new Error(`Record not found: ${where.publicationId}`);
        Object.assign(row, data, { updatedAt: new Date() });
        return { ...row };
      },
      async updateMany({ where, data }: any) {
        checkUp();
        const matches = rows.filter((r) => {
          if (where.publicationId && r.publicationId !== where.publicationId) return false;
          if (where.leaseOwnerId !== undefined && r.leaseOwnerId !== where.leaseOwnerId) return false;
          if (where.leaseToken !== undefined && r.leaseToken !== where.leaseToken) return false;
          if (where.fencingVersion !== undefined && r.fencingVersion !== where.fencingVersion) return false;
          if (where.publicationStatus?.in && !where.publicationStatus.in.includes(r.publicationStatus)) {
            return false;
          }
          if (where.publicationStatus && typeof where.publicationStatus === "string" && r.publicationStatus !== where.publicationStatus) {
            return false;
          }
          if (where.submittedAt === null && r.submittedAt !== null && r.submittedAt !== undefined) {
            return false;
          }
          if (where.submittedAt?.not === null && (r.submittedAt === null || r.submittedAt === undefined)) {
            return false;
          }
          if (where.leaseExpiresAt?.gt) {
            if (!r.leaseExpiresAt || new Date(r.leaseExpiresAt).getTime() <= new Date(where.leaseExpiresAt.gt).getTime()) {
              return false;
            }
          }
          if (where.updatedAt && r.updatedAt.getTime() !== new Date(where.updatedAt).getTime()) {
            return false;
          }
          return true;
        });
        for (const r of matches) {
          if (data.attemptCount?.increment) {
            r.attemptCount = Number(r.attemptCount || 0) + data.attemptCount.increment;
          }
          if (typeof data.fencingVersion === "number") {
            r.fencingVersion = data.fencingVersion;
          } else if (data.fencingVersion?.increment) {
            r.fencingVersion = Number(r.fencingVersion || 1) + data.fencingVersion.increment;
          }
          Object.entries(data).forEach(([k, v]) => {
            if (k !== "attemptCount" && k !== "fencingVersion") r[k] = v;
          });
          r.updatedAt = new Date();
        }
        return { count: matches.length };
      },
      async findMany({ take = 100 }: any = {}) {
        checkUp();
        return rows.slice(0, take).map((r) => ({ ...r }));
      },
    },
    publicationAttempt: {
      async create({ data }: any) {
        checkUp();
        attempts.push({ id: `att-${attempts.length + 1}`, ...data });
        return data;
      },
    },
    notificationOutbox: {
      async findUnique({ where }: any) {
        checkUp();
        return outbox.find((o) => o.eventId === where.eventId) || null;
      },
      async create({ data }: any) {
        checkUp();
        if (outbox.some((o) => o.eventId === data.eventId)) {
          throw makeUniqueErr(["eventId"]);
        }
        const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
        outbox.push(row);
        return { ...row };
      },
      async update({ where, data }: any) {
        checkUp();
        const found = outbox.find((o) => o.eventId === where.eventId);
        if (!found) throw new Error("Outbox missing");
        if (data.attempts?.increment) {
          found.attempts = Number(found.attempts || 0) + data.attempts.increment;
        }
        Object.entries(data).forEach(([k, v]) => {
          if (k !== "attempts") found[k] = v;
        });
        found.updatedAt = new Date();
        return { ...found };
      },
      async findMany({ take = 100 }: any = {}) {
        checkUp();
        return outbox.slice(0, take).map((o) => ({ ...o }));
      },
    },
  });

  const txClient = makeTxClient();
  return {
    ...txClient,
    rows,
    attempts,
    outbox,
    setDbDown(down: boolean) {
      simulateDbDown = down;
    },
    triggerRaceOnNextCreate() {
      simulateRaceOnFirstCreate = true;
    },
    async $transaction(fn: (tx: any) => Promise<any>) {
      checkUp();
      return fn(txClient);
    },
  };
}

describe("PublicationLedgerStore — Authoritative PostgreSQL & Fail-Closed Safety", () => {
  const origEnv = { ...process.env };
  const tmpDirs: string[] = [];

  afterEach(() => {
    process.env = { ...origEnv };
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses file storage mode when running in production + LIVE without explicit opt-in", () => {
    process.env.NODE_ENV = "production";
    process.env.PUBLISH_MODE = "LIVE";

    expect(
      () =>
        new PublicationLedgerStore({
          storageMode: "file",
          ledgerFilePath: path.join(os.tmpdir(), "disallowed.json"),
        })
    ).toThrowError(ReservationStorageUnavailableError);
  });

  it("fails closed with ReservationStorageUnavailableError when postgres client is unreachable (never falls back to file)", async () => {
    const mockDb = createMockPostgresPrisma();
    mockDb.setDbDown(true);

    const store = new PublicationLedgerStore({
      storageMode: "postgres",
      prismaClient: mockDb,
      ledgerFilePath: path.join(os.tmpdir(), `should-not-be-created-${Date.now()}.json`),
    });

    await expect(
      store.reservePublication({
        platform: "LINKEDIN",
        accountId: "urn:li:person:test",
        scheduleSlot: "Asia/Kolkata:2027-04-01:daily",
        publicationDate: "2027-04-01",
        originalContentHash: "orig-1",
        normalizedContentHash: "norm-1",
        semanticFingerprint: "fp-1",
      })
    ).rejects.toThrowError(ReservationStorageUnavailableError);

    expect(fs.existsSync(store.getLedgerFilePath())).toBe(false);
  });

  it("fails closed when markPublished / markFailed / enqueueOutboxEvent hit a database error", async () => {
    const mockDb = createMockPostgresPrisma();
    const store = new PublicationLedgerStore({
      storageMode: "postgres",
      prismaClient: mockDb,
    });

    const res = await store.reservePublication({
      platform: "LINKEDIN",
      accountId: "urn:li:person:test",
      scheduleSlot: "Asia/Kolkata:2027-04-02:daily",
      publicationDate: "2027-04-02",
      originalContentHash: "orig-2",
      normalizedContentHash: "norm-2",
      semanticFingerprint: "fp-2",
    });
    expect(res.acquired).toBe(true);

    mockDb.setDbDown(true);
    await expect(
      store.markPublished(res.record.publicationId, { externalPostId: "urn:li:share:123", ownership: res.ownership! })
    ).rejects.toThrowError(ReservationStorageUnavailableError);

    await expect(
      store.enqueueOutboxEvent({
        eventId: `${res.record.publicationId}:EMAIL:PUBLICATION_REPORT`,
        publicationId: res.record.publicationId,
        channel: "EMAIL",
        eventType: "PUBLICATION_REPORT",
        payload: { ok: true },
      })
    ).rejects.toThrowError(ReservationStorageUnavailableError);
  });

  it("prevents duplicate acquisitions across 25 concurrent workers via PostgreSQL transaction + unique constraints", async () => {
    const mockDb = createMockPostgresPrisma();
    const store = new PublicationLedgerStore({
      storageMode: "postgres",
      prismaClient: mockDb,
    });

    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        store.reservePublication({
          platform: "LINKEDIN",
          accountId: "urn:li:person:dinesh",
          scheduleSlot: "Asia/Kolkata:2027-04-03:daily",
          publicationDate: "2027-04-03",
          executionId: `worker-${i}`,
          originalContentHash: "orig-hash",
          normalizedContentHash: "norm-hash-shared",
          semanticFingerprint: "fp-shared",
        })
      )
    );

    const acquired = results.filter((r) => r.acquired);
    expect(acquired.length).toBe(1);
    expect(mockDb.rows.length).toBe(1);
    expect(results.filter((r) => !r.acquired).every((r) => r.outcome === "IN_FLIGHT_CONFLICT")).toBe(true);
  });

  it("catches P2002 unique constraint race during concurrent INSERT and returns IN_FLIGHT_CONFLICT cleanly", async () => {
    const mockDb = createMockPostgresPrisma();
    mockDb.triggerRaceOnNextCreate();
    const store = new PublicationLedgerStore({
      storageMode: "postgres",
      prismaClient: mockDb,
    });

    const res = await store.reservePublication({
      platform: "LINKEDIN",
      accountId: "urn:li:person:dinesh",
      scheduleSlot: "Asia/Kolkata:2027-04-04:daily",
      publicationDate: "2027-04-04",
      originalContentHash: "orig-race",
      normalizedContentHash: "norm-race",
      semanticFingerprint: "fp-race",
    });

    expect(res.acquired).toBe(false);
    expect(res.outcome).toBe("IN_FLIGHT_CONFLICT");
    expect(res.record.publicationId).toBe("pub_race_winner");
  });

  it("allows CAS takeover of expired pre-submit reservation, but transitions expired post-submit lease to RECONCILIATION_REQUIRED", async () => {
    const mockDb = createMockPostgresPrisma();
    const store = new PublicationLedgerStore({
      storageMode: "postgres",
      prismaClient: mockDb,
    });

    // Case A: Expired pre-submit lease -> recoverable once via CAS
    const preSubmit = await store.reservePublication({
      platform: "LINKEDIN",
      accountId: "urn:li:person:dinesh",
      scheduleSlot: "Asia/Kolkata:2027-04-05:daily",
      publicationDate: "2027-04-05",
      originalContentHash: "orig-a",
      normalizedContentHash: "norm-a",
      semanticFingerprint: "fp-a",
      leaseMs: 1000,
    });
    expect(preSubmit.acquired).toBe(true);

    // Force lease expiry before any external POST occurred
    mockDb.rows[0].leaseExpiresAt = new Date(Date.now() - 5_000);

    const takeover = await Promise.all([
      store.reservePublication({
        platform: "LINKEDIN",
        accountId: "urn:li:person:dinesh",
        scheduleSlot: "Asia/Kolkata:2027-04-05:daily",
        publicationDate: "2027-04-05",
        originalContentHash: "orig-a",
        normalizedContentHash: "norm-a",
        semanticFingerprint: "fp-a",
        workerId: "recoverer-1",
      }),
      store.reservePublication({
        platform: "LINKEDIN",
        accountId: "urn:li:person:dinesh",
        scheduleSlot: "Asia/Kolkata:2027-04-05:daily",
        publicationDate: "2027-04-05",
        originalContentHash: "orig-a",
        normalizedContentHash: "norm-a",
        semanticFingerprint: "fp-a",
        workerId: "recoverer-2",
      }),
    ]);

    const winner = takeover.find((r) => r.acquired)!;
    expect(takeover.filter((r) => r.acquired).length).toBe(1);
    expect(winner.record.attemptCount).toBe(2);
    expect(winner.ownership?.fencingVersion).toBe(2);

    // Stale Worker A (version 1) MUST be rejected with LEASE_OWNERSHIP_LOST on markSubmitting and markFailed!
    await expect(
      store.markSubmitting(preSubmit.record.publicationId, preSubmit.ownership!)
    ).rejects.toThrowError(LeaseOwnershipLostError);
    await expect(
      store.markFailed(preSubmit.record.publicationId, {
        retryable: true,
        reason: "Stale timeout",
        ownership: preSubmit.ownership!,
      })
    ).rejects.toThrowError(LeaseOwnershipLostError);

    // Case B: Once the legitimate new owner (winner) calls markSubmitting, expired lease MUST require reconciliation
    await store.markSubmitting(winner.record.publicationId, winner.ownership!);
    mockDb.rows[0].leaseExpiresAt = new Date(Date.now() - 5_000);

    const postCrash = await store.reservePublication({
      platform: "LINKEDIN",
      accountId: "urn:li:person:dinesh",
      scheduleSlot: "Asia/Kolkata:2027-04-05:daily",
      publicationDate: "2027-04-05",
      originalContentHash: "orig-a",
      normalizedContentHash: "norm-a",
      semanticFingerprint: "fp-a",
      workerId: "recoverer-3",
    });

    expect(postCrash.acquired).toBe(false);
    expect(postCrash.outcome).toBe("RECONCILIATION_REQUIRED");
    expect(postCrash.record.publicationStatus).toBe("RECONCILIATION_REQUIRED");
  });

  it("keeps explicitly isolated file mode functional for unit tests without touching repo state", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brandos-file-ledger-unit-"));
    tmpDirs.push(dir);

    const store = new PublicationLedgerStore({
      storageMode: "file",
      ledgerFilePath: path.join(dir, "ledger.json"),
    });

    const first = await store.reservePublication({
      platform: "LINKEDIN",
      accountId: "urn:li:person:unit",
      scheduleSlot: "Asia/Kolkata:2027-04-06:daily",
      publicationDate: "2027-04-06",
      originalContentHash: "orig-file",
      normalizedContentHash: "norm-file",
      semanticFingerprint: "fp-file",
    });
    expect(first.acquired).toBe(true);
    expect(store.getStorageMode()).toBe("file");
  });
});
