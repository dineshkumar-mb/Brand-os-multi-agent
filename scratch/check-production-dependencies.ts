// Isolated health check, no publisher, notifications, migrations or writes.
import { probeRedis } from "../packages/preflight/src/redis-probe";

async function checkDatabase(): Promise<boolean> {
  if (!process.env.DATABASE_URL) {
    console.log("PostgreSQL: MISSING_URL");
    return false;
  }
  const { PrismaClient } = require("../packages/database/node_modules/@prisma/client");
  const prisma = new PrismaClient();
  try {
    await prisma.$queryRawUnsafe("SELECT 1");
    await prisma.$queryRawUnsafe('SELECT "publicationId", "leaseOwnerId", "leaseToken", "fencingVersion" FROM "publication_ledger" LIMIT 1');
    console.log("PostgreSQL: SELECT and ledger schema passed");
    return true;
  } catch {
    console.log("PostgreSQL: CONNECTIVITY_OR_SCHEMA_FAILED");
    return false;
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

async function main() {
  const timer = setTimeout(() => {
    console.log("Dependency check: TIMEOUT");
    process.exit(1);
  }, 30000);
  try {
    const [database, redis] = await Promise.all([checkDatabase(), probeRedis(process.env.REDIS_URL)]);
    console.log("Redis:", redis.success ? "PONG" : redis.reason);
    process.exitCode = database && redis.success ? 0 : 1;
  } catch {
    console.log("Dependency check: FAILED");
    process.exitCode = 1;
  } finally {
    clearTimeout(timer);
  }
}
void main();
