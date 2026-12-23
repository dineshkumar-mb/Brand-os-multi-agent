import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "../../../..");

function readRepoFile(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf-8");
}

describe("TEST 8 — Production Workflow & Migration Configuration Safety Audit", () => {
  it("ensures daily-automated-post.yml uses secrets.DATABASE_URL with no localhost fallback, no ephemeral services, and no db:push", () => {
    const content = readRepoFile(".github/workflows/daily-automated-post.yml");

    expect(content).toMatch(/DATABASE_URL:\s*\$\{\{\s*secrets(?:\.DATABASE_URL|\['DATABASE_URL'\])\s*\}\}/);
    expect(content).toMatch(/REDIS_URL:\s*\$\{\{\s*secrets(?:\.REDIS_URL|\['REDIS_URL'\])\s*\}\}/);
    expect(content).toMatch(/JWT_SECRET:\s*\$\{\{\s*secrets(?:\.JWT_SECRET|\['JWT_SECRET'\])\s*\}\}/);
    expect(content).not.toMatch(/postgres:postgres@localhost/i);
    expect(content).not.toMatch(/postgresql:\/\/[^\n]*localhost:5432/i);
    expect(content).not.toContain("default_github_action_secret_token");
    expect(content).not.toMatch(/\bservices:\s*\n/m);
    expect(content).not.toMatch(/\bdb:push\b|prisma\s+db\s+push/i);
    expect(content).toContain("leaseOwnerId");
    expect(content).toContain("fencingVersion");
    expect(content).toContain("EXIT_CODE\" -eq 44");
  });

  it("ensures controlled production migration workflow uses prisma migrate deploy with explicit confirmation and secrets.DATABASE_URL", () => {
    const content = readRepoFile(".github/workflows/migrate-production-db.yml");

    expect(content).toContain("workflow_dispatch:");
    expect(content).toMatch(/DATABASE_URL:\s*\$\{\{\s*secrets(?:\.DATABASE_URL|\['DATABASE_URL'\])\s*\}\}/);
    expect(content).toContain("db:migrate:deploy");
    expect(content).not.toMatch(/\bdb:push\b|prisma\s+db\s+push/i);
    expect(content).not.toMatch(/postgresql:\/\/[^\n]*localhost:5432/i);
  });

  it("ensures self-healing and watchdog workflows block auto-retry on DB outage, Redis outage, and lease ownership loss via shared classifier", () => {
    const heal = readRepoFile(".github/workflows/self-healing-agent.yml");
    const watchdog = readRepoFile(".github/workflows/watchdog-auto-heal.yml");
    const classifier = readRepoFile(".github/workflows/classify-failure.py");

    expect(heal).toContain("python3 .github/workflows/classify-failure.py");
    expect(heal).toContain("steps.diagnose.outputs.retry_allowed == 'true'");
    expect(heal).not.toContain("parse_mode=Markdown");
    expect(watchdog).toContain("python3 .github/workflows/classify-failure.py");
    expect(watchdog).toContain("steps.check-auth-error.outputs.retry_allowed == 'true'");
    expect(classifier).toContain("RESERVATION_STORAGE_UNAVAILABLE");
    expect(classifier).toContain("REDIS_UNAVAILABLE");
    expect(classifier).toContain("LEASE_OWNERSHIP_LOST");
    expect(classifier).toContain("retry_allowed={str(strategy == 'RETRY_DEPS').lower()}");
  });

  it("ensures version-controlled PostgreSQL Prisma migrations exist without UTF-8 BOM", () => {
    const lockPath = path.join(REPO_ROOT, "packages/database/prisma/migrations/migration_lock.toml");
    const initSqlPath = path.join(
      REPO_ROOT,
      "packages/database/prisma/migrations/20261212000000_init_baseline/migration.sql"
    );
    const fenceSqlPath = path.join(
      REPO_ROOT,
      "packages/database/prisma/migrations/20261212140000_add_lease_ownership_fencing/migration.sql"
    );

    expect(fs.existsSync(lockPath)).toBe(true);
    expect(fs.existsSync(initSqlPath)).toBe(true);
    expect(fs.existsSync(fenceSqlPath)).toBe(true);

    const initRaw = fs.readFileSync(initSqlPath);
    const fenceRaw = fs.readFileSync(fenceSqlPath);
    // Verify no UTF-8 BOM (0xEF 0xBB 0xBF) that would break strict SQL runners
    expect(initRaw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
    expect(fenceRaw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);

    const fenceSql = fenceRaw.toString("utf-8");
    expect(fenceSql).toContain("leaseOwnerId");
    expect(fenceSql).toContain("leaseToken");
    expect(fenceSql).toContain("fencingVersion");
  });
});
