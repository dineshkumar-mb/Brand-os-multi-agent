// Isolated health check, no publisher, notifications, migrations or writes.
import { probeRedis } from "../packages/preflight/src/redis-probe";

function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function safeErrorCode(err: unknown): string {
  const candidate = err as { code?: unknown; errorCode?: unknown; name?: unknown };
  for (const raw of [candidate?.code, candidate?.errorCode, candidate?.name]) {
    if (typeof raw === "string" && /^[A-Za-z0-9_]{1,48}$/.test(raw)) {
      return raw;
    }
  }
  return "UNKNOWN";
}

async function checkDatabase(): Promise<boolean> {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    console.log("PostgreSQL: MISSING_URL");
    return false;
  }
  try {
    const parsed = new URL(dbUrl);
    if (!["postgresql:", "postgres:"].includes(parsed.protocol)) {
      console.log("PostgreSQL: INVALID_URL_SCHEME");
      return false;
    }
  } catch {
    console.log("PostgreSQL: INVALID_URL");
    return false;
  }
  if (isLocalhostUrl(dbUrl)) {
    console.log("PostgreSQL: LOCALHOST_NOT_ALLOWED");
    return false;
  }
  let prisma: any;
  try {
    const { PrismaClient } = require("../packages/database/node_modules/@prisma/client");
    prisma = new PrismaClient();
  } catch (err) {
    console.log(`PostgreSQL: CLIENT_LOAD_FAILED (${safeErrorCode(err)})`);
    return false;
  }
  try {
    await prisma.$queryRawUnsafe("SELECT 1");
  } catch (err) {
    console.log(`PostgreSQL: CONNECTIVITY_FAILED (${safeErrorCode(err)})`);
    await prisma.$disconnect().catch(() => {});
    return false;
  }
  try {
    await prisma.$queryRawUnsafe('SELECT "publicationId", "leaseOwnerId", "leaseToken", "fencingVersion" FROM "publication_ledger" LIMIT 1');
    console.log("PostgreSQL: SELECT and ledger schema passed");
    return true;
  } catch (err) {
    console.log(`PostgreSQL: SCHEMA_FAILED (${safeErrorCode(err)})`);
    return false;
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

async function checkRedis(): Promise<boolean> {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    console.log("Redis: MISSING_URL");
    return false;
  }
  if (isLocalhostUrl(redisUrl)) {
    console.log("Redis: LOCALHOST_NOT_ALLOWED");
    return false;
  }
  const redis = await probeRedis(redisUrl);
  console.log("Redis:", redis.success ? "PONG" : redis.reason);
  return redis.success;
}

async function main() {
  const timer = setTimeout(() => {
    console.log("Dependency check: TIMEOUT");
    process.exit(1);
  }, 30000);
  try {
    const [database, redisOk] = await Promise.all([checkDatabase(), checkRedis()]);
    process.exitCode = database && redisOk ? 0 : 1;
  } catch {
    console.log("Dependency check: FAILED");
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
  }
}
void main();
