// Standalone Node test suite for CI & multi-process concurrency verification
// Run with Node 22: node --experimental-strip-types --test scratch/__tests__/publish-safety.node.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const { FilePublicationLedger } = require("../../packages/publisher/src/ledger-adapter.ts");
const {
  computeContentFingerprints,
  validateTechnicalContentQuality,
  redactSecrets,
} = require("../../packages/shared/src/publication-safety.ts");

test("real OS multi-process workers acquire strictly one atomic reservation on shared ledger", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brandos-multiproc-"));
  const ledgerPath = path.join(dir, "ledger.json");
  const fp = computeContentFingerprints("Multi-process OS lock check for BrandOS durable publication ledger.");

  const workerScript = `
    const { FilePublicationLedger } = require(${JSON.stringify(path.resolve(__dirname, "../../packages/publisher/src/ledger-adapter.ts"))});
    (async () => {
      const ledger = new FilePublicationLedger(${JSON.stringify(ledgerPath)});
      const res = await ledger.reservePublication({
        platform: "LINKEDIN",
        accountId: "urn:li:person:multiproc",
        scheduleSlot: "Asia/Kolkata:2027-02-01:daily",
        publicationDate: "2027-02-01",
        originalContentHash: ${JSON.stringify(fp.exactContentHash)},
        normalizedContentHash: ${JSON.stringify(fp.normalizedContentHash)},
        semanticFingerprint: ${JSON.stringify(fp.semanticFingerprint)},
      });
      process.stdout.write(JSON.stringify({ acquired: res.acquired, outcome: res.outcome }));
    })();
  `;

  try {
    const children = Array.from({ length: 6 }, () =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--experimental-strip-types", "-e", workerScript], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        let err = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (err += d));
        child.on("close", (code) => {
          if (code !== 0) reject(new Error(`Worker exited ${code}: ${err}`));
          else resolve(JSON.parse(out));
        });
      })
    );

    const results = await Promise.all(children);
    const acquiredCount = results.filter((r) => r.acquired).length;
    assert.equal(acquiredCount, 1);

    const ledger = new FilePublicationLedger(ledgerPath);
    const records = await ledger.listRecords();
    assert.equal(records.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("evidence validator blocks fabricated metrics and employer misattribution", () => {
  const metricRes = validateTechnicalContentQuality("Saved 40% sprint planning time on TaskFlow.");
  assert.equal(metricRes.passed, false);

  const empRes = validateTechnicalContentQuality("At Innotrat Labs, I built BrandOS autonomous publishing.");
  assert.equal(empRes.passed, false);
});

test("secret redaction strips Bearer tokens and Postgres DSN passwords", () => {
  const clean = redactSecrets("Authorization: Bearer secretTok123456789 postgres://u:pass123@localhost:5432/db");
  assert.equal(clean.includes("secretTok123456789"), false);
  assert.equal(clean.includes("pass123"), false);
});
