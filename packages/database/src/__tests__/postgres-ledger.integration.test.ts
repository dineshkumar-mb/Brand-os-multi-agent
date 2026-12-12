import net from "net";
import path from "path";
import crypto from "crypto";
import { spawnSync } from "child_process";
import { spawn } from "child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  PublicationLedgerStore,
  ReservationStorageUnavailableError,
} from "../publication-ledger";

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  "postgresql://brandos_test:brandos_test_password@127.0.0.1:5433/brandos_test_db?schema=public";

const TEST_REDIS_HOST = process.env.TEST_REDIS_HOST || "127.0.0.1";
const TEST_REDIS_PORT = Number(process.env.TEST_REDIS_PORT || "6380");
const REQUIRE_LIVE_DB = process.env.REQUIRE_POSTGRES_INTEGRATION === "true";

async function probePostgresConnection(url: string): Promise<{ ok: boolean; error?: string }> {
  const client = new PrismaClient({ datasources: { db: { url } } });
  try {
    await client.$queryRawUnsafe("SELECT 1");
    // Ensure publication_ledger table exists
    await client.$queryRawUnsafe('SELECT count(*)::int FROM "publication_ledger"');
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    await client.$disconnect().catch(() => {});
  }
}

function sendRedisCommand(
  host: string,
  port: number,
  args: string[],
  timeoutMs: number = 1000
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Redis TCP timeout connecting to ${host}:${port}`));
    }, timeoutMs);

    socket.on("connect", () => {
      const payload =
        `*${args.length}\r\n` +
        args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("");
      socket.write(payload);
    });

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf-8");
      if (buffer.includes("\r\n")) {
        clearTimeout(timer);
        socket.end();
        resolve(buffer.trim());
      }
    });

    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function runSpawnedWorker(args: string[], envOverrides: Record<string, string>): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve) => {
    const scriptPath = path.resolve(__dirname, "spawned-db-worker.cjs");
    const child = spawn(process.execPath, [scriptPath, ...args], {
      env: { ...process.env, ...envOverrides },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString("utf-8")));
    child.stderr.on("data", (d) => (stderr += d.toString("utf-8")));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("Real PostgreSQL & Redis Distributed Publication Integration Suite", () => {
  let dbReady = false;
  let dbProbeError = "";
  let prismaTest: PrismaClient | null = null;

  beforeAll(async () => {
    const probe = await probePostgresConnection(TEST_DB_URL);
    dbReady = probe.ok;
    dbProbeError = probe.error || "";
    if (!dbReady && REQUIRE_LIVE_DB) {
      throw new Error(
        `REQUIRE_POSTGRES_INTEGRATION=true but PostgreSQL was unreachable at ${TEST_DB_URL}: ${dbProbeError}`
      );
    }
    if (dbReady) {
      prismaTest = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });
      await prismaTest.$connect();
    }
  });

  afterAll(async () => {
    if (prismaTest) {
      await prismaTest.publicationAttempt.deleteMany({}).catch(() => {});
      await prismaTest.notificationOutbox.deleteMany({}).catch(() => {});
      await prismaTest.publicationLedger.deleteMany({}).catch(() => {});
      await prismaTest.$disconnect().catch(() => {});
    }
  });

  beforeEach(async () => {
    if (dbReady && prismaTest) {
      await prismaTest.publicationAttempt.deleteMany({});
      await prismaTest.notificationOutbox.deleteMany({});
      await prismaTest.publicationLedger.deleteMany({});
    }
  });

  it("handles unreachable PostgreSQL connection strictly by failing closed", async () => {
    const deadPrisma = new PrismaClient({
      datasources: {
        db: { url: "postgresql://nobody:bad@127.0.0.1:5999/does_not_exist?connect_timeout=1" },
      },
    });
    const store = new PublicationLedgerStore({
      storageMode: "postgres",
      prismaClient: deadPrisma,
    });

    await expect(
      store.reservePublication({
        platform: "LINKEDIN",
        accountId: "urn:li:person:db-down",
        scheduleSlot: "Asia/Kolkata:2027-07-01:daily",
        publicationDate: "2027-07-01",
        originalContentHash: "orig-db-down",
        normalizedContentHash: "norm-db-down",
        semanticFingerprint: "fp-db-down",
      })
    ).rejects.toThrowError(ReservationStorageUnavailableError);

    await deadPrisma.$disconnect().catch(() => {});
  });

  it("handles Redis connection outage safely without blocking or duplicating PostgreSQL safety guarantees", async () => {
    await expect(
      sendRedisCommand("127.0.0.1", 6399, ["PING"], 400)
    ).rejects.toThrow();

    if (!dbReady || !prismaTest) {
      if (REQUIRE_LIVE_DB) throw new Error("Live DB expected");
      return;
    }

    const store = new PublicationLedgerStore({
      storageMode: "postgres",
      prismaClient: prismaTest,
    });
    const r = await store.reservePublication({
      platform: "LINKEDIN",
      accountId: "urn:li:person:redis-outage",
      scheduleSlot: "Asia/Kolkata:2027-07-02:daily",
      publicationDate: "2027-07-02",
      originalContentHash: "orig-ro",
      normalizedContentHash: "norm-ro",
      semanticFingerprint: "fp-ro",
    });
    expect(r.acquired).toBe(true);
  });

  it("enforces exclusive reservation across 2, 10, and 50 concurrent workers against real PostgreSQL", async (ctx) => {
    if (!dbReady || !prismaTest) {
      if (REQUIRE_LIVE_DB) throw new Error(dbProbeError);
      ctx.skip();
      return;
    }

    const store = new PublicationLedgerStore({
      storageMode: "postgres",
      prismaClient: prismaTest,
    });

    for (const workerCount of [2, 10, 50]) {
      const slot = `Asia/Kolkata:2027-07-${String(workerCount).padStart(2, "0")}:daily`;
      const hash = `norm-pg-${workerCount}-${crypto.randomBytes(3).toString("hex")}`;
      let mockedExternalPosts = 0;

      const results = await Promise.all(
        Array.from({ length: workerCount }, async (_, idx) => {
          const res = await store.reservePublication({
            platform: "LINKEDIN",
            accountId: "urn:li:person:pg-concurrency",
            scheduleSlot: slot,
            publicationDate: `2027-07-${String(workerCount).padStart(2, "0")}`,
            executionId: `pg-w-${workerCount}-${idx}`,
            workerId: `worker-${idx}`,
            originalContentHash: hash,
            normalizedContentHash: hash,
            semanticFingerprint: `fp-${hash}`,
          });
          if (res.acquired) {
            await store.markSubmitting(res.record.publicationId);
            mockedExternalPosts++;
            await store.markPublished(res.record.publicationId, {
              externalPostId: `urn:li:share:pg_${workerCount}_${idx}`,
            });
          }
          return res;
        })
      );

      expect(results.filter((r) => r.acquired).length).toBe(1);
      expect(mockedExternalPosts).toBe(1);

      const dbCount = await prismaTest.publicationLedger.count({
        where: { scheduleSlot: slot },
      });
      expect(dbCount).toBe(1);
    }
  }, 30000);

  it("coordinates independent Node.js OS processes with completely separate filesystems + simulated GHA & Worker via shared PostgreSQL", async (ctx) => {
    if (!dbReady || !prismaTest) {
      if (REQUIRE_LIVE_DB) throw new Error(dbProbeError);
      ctx.skip();
      return;
    }

    const slot = "Asia/Kolkata:2027-08-01:daily";
    const hash = `norm-multiproc-${crypto.randomBytes(4).toString("hex")}`;
    const actors = ["gha-runner-attempt-1", "gha-runner-rerun", "worker-container-a", "worker-container-b"];

    const spawned = await Promise.all(
      actors.map((actor) =>
        runSpawnedWorker(
          [
            `--worker=${actor}`,
            `--slot=${slot}`,
            `--account=urn:li:person:dinesh`,
            `--hash=${hash}`,
          ],
          { DATABASE_URL: TEST_DB_URL }
        )
      )
    );

    const parsed = spawned.map((s) => {
      expect(s.code).toBe(0);
      const lastLine = s.stdout.trim().split("\n").pop()!;
      return JSON.parse(lastLine);
    });

    const winners = parsed.filter((p) => p.acquired === true);
    const submissions = parsed.filter((p) => p.externalSubmitted === true);
    const isolatedDirs = new Set(parsed.map((p) => p.isolatedTempDir));

    expect(isolatedDirs.size).toBe(actors.length);
    expect(winners.length).toBe(1);
    expect(submissions.length).toBe(1);

    const row = await prismaTest.publicationLedger.findUnique({
      where: {
        platform_accountId_scheduleSlot: {
          platform: "LINKEDIN",
          accountId: "urn:li:person:dinesh",
          scheduleSlot: slot,
        },
      },
    });
    expect(row?.publicationStatus).toBe("PUBLISHED");
  }, 20000);

  it("distinguishes crash after provider acceptance (RECONCILIATION_REQUIRED) from pre-submit crash recovery on restart against PostgreSQL", async (ctx) => {
    if (!dbReady || !prismaTest) {
      if (REQUIRE_LIVE_DB) throw new Error(dbProbeError);
      ctx.skip();
      return;
    }

    const store = new PublicationLedgerStore({
      storageMode: "postgres",
      prismaClient: prismaTest,
    });

    // Scenario A: Crash after provider POST began (submittedAt set)
    const rA = await store.reservePublication({
      platform: "LINKEDIN",
      accountId: "urn:li:person:crash-test",
      scheduleSlot: "Asia/Kolkata:2027-08-10:daily",
      publicationDate: "2027-08-10",
      originalContentHash: "orig-crash-a",
      normalizedContentHash: "norm-crash-a",
      semanticFingerprint: "fp-crash-a",
      leaseMs: 1000,
    });
    expect(rA.acquired).toBe(true);
    await store.markSubmitting(rA.record.publicationId);

    // Expire lease in DB to simulate dead worker after network timeout
    await prismaTest.publicationLedger.update({
      where: { publicationId: rA.record.publicationId },
      data: { leaseExpiresAt: new Date(Date.now() - 10_000) },
    });

    const restartAfterPost = await store.reservePublication({
      platform: "LINKEDIN",
      accountId: "urn:li:person:crash-test",
      scheduleSlot: "Asia/Kolkata:2027-08-10:daily",
      publicationDate: "2027-08-10",
      originalContentHash: "orig-crash-a",
      normalizedContentHash: "norm-crash-a",
      semanticFingerprint: "fp-crash-a",
    });

    expect(restartAfterPost.acquired).toBe(false);
    expect(restartAfterPost.outcome).toBe("RECONCILIATION_REQUIRED");
    expect(restartAfterPost.record.publicationStatus).toBe("RECONCILIATION_REQUIRED");

    // Scenario B: Crash BEFORE external POST (submittedAt IS NULL) -> safe recovery once
    const rB = await store.reservePublication({
      platform: "LINKEDIN",
      accountId: "urn:li:person:crash-test",
      scheduleSlot: "Asia/Kolkata:2027-08-11:daily",
      publicationDate: "2027-08-11",
      originalContentHash: "orig-crash-b",
      normalizedContentHash: "norm-crash-b",
      semanticFingerprint: "fp-crash-b",
      leaseMs: 1000,
    });
    expect(rB.acquired).toBe(true);
    await prismaTest.publicationLedger.update({
      where: { publicationId: rB.record.publicationId },
      data: { leaseExpiresAt: new Date(Date.now() - 10_000) },
    });

    const restartBeforePost = await store.reservePublication({
      platform: "LINKEDIN",
      accountId: "urn:li:person:crash-test",
      scheduleSlot: "Asia/Kolkata:2027-08-11:daily",
      publicationDate: "2027-08-11",
      originalContentHash: "orig-crash-b",
      normalizedContentHash: "norm-crash-b",
      semanticFingerprint: "fp-crash-b",
    });

    expect(restartBeforePost.acquired).toBe(true);
    expect(restartBeforePost.record.attemptCount).toBe(2);
  });

  it("verifies isolated Redis availability when TEST_REDIS_HOST is up", async (ctx) => {
    try {
      const pong = await sendRedisCommand(TEST_REDIS_HOST, TEST_REDIS_PORT, ["PING"], 1000);
      expect(pong).toContain("PONG");
    } catch {
      if (REQUIRE_LIVE_DB) {
        throw new Error(`REQUIRE_POSTGRES_INTEGRATION=true but Redis unreachable at ${TEST_REDIS_HOST}:${TEST_REDIS_PORT}`);
      }
      ctx.skip();
    }
  });
});
