const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { runHistoryRecovery } = require("../reconcile_history.ts");
const { computeContentFingerprints } = require("../../packages/shared/src/publication-safety.ts");

function makeIsolatedRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "brandos-hist-recovery-"));
}

test("1. Dry-run and report-only never mutate isolated history copies while detecting duplicates, missing IDs, stale records, and deleted posts", async () => {
  const root = makeIsolatedRoot();
  try {
    const dupText = "LLMs fail at financial arithmetic when prompt context lacks deterministic validators.";
    const deletedText = "MCP integration post that was manually deleted on LinkedIn after duplicate release.";

    const rootHistory = [
      {
        id: "urn:li:share:7486750714623414001",
        title: "Financial Arithmetic Copy 1",
        platform: "LINKEDIN",
        fullText: dupText,
        publishedAt: "2026-11-10T10:00:00.000Z",
      },
      {
        id: "urn:li:share:7486750714623414002",
        title: "Financial Arithmetic Copy 2",
        platform: "LINKEDIN",
        fullText: dupText,
        publishedAt: "2026-11-10T11:00:00.000Z",
      },
      {
        id: "",
        title: "Missing External URN Entry",
        platform: "LINKEDIN",
        fullText: "Unique engineering note missing provider URN.",
        publishedAt: "not-a-valid-date",
      },
      {
        id: "urn:li:share:7486750714623414003",
        title: "Manually Deleted Duplicate",
        platform: "LINKEDIN",
        fullText: deletedText,
        historicalStatus: "HISTORICAL_DUPLICATE_DELETED",
        publishedAt: "2026-11-05T08:00:00.000Z",
      },
      {
        id: "sim_local_99999",
        title: "Simulation Entry",
        platform: "LINKEDIN",
        fullText: "Synthetic local run record.",
        publishedAt: "2026-11-04T08:00:00.000Z",
      },
    ];

    const primaryPath = path.join(root, "post_history.json");
    const rawBefore = JSON.stringify(rootHistory, null, 2);
    fs.writeFileSync(primaryPath, rawBefore, "utf-8");

    const dry = await runHistoryRecovery({ mode: "dry-run", workspaceRoot: root });
    assert.equal(dry.applied, false);
    assert.equal(dry.uniqueIdsCount, 5);
    assert.equal(dry.duplicateNormalizedGroups.length, 1);
    assert.equal(dry.duplicateNormalizedGroups[0].count, 2);
    assert.equal(dry.missingExternalIds.length, 1);
    assert.equal(dry.staleRecordsDetected.length, 1);
    assert.equal(dry.manuallyDeletedRecordsDetected.length, 1);
    assert.equal(dry.simulationRecordsDetected.length, 1);
    assert.equal(fs.readFileSync(primaryPath, "utf-8"), rawBefore);

    const reportOnly = await runHistoryRecovery({ mode: "report-only", workspaceRoot: root });
    assert.equal(reportOnly.applied, false);
    assert.equal(fs.readFileSync(primaryPath, "utf-8"), rawBefore);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("2. Corrupted JSON files are reported safely without crashing or wiping valid backups", async () => {
  const root = makeIsolatedRoot();
  try {
    const primaryPath = path.join(root, "post_history.json");
    fs.writeFileSync(primaryPath, "{ broken json [", "utf-8");

    const res = await runHistoryRecovery({ mode: "apply", workspaceRoot: root });
    assert.equal(res.corruptedFiles.length, 1);
    assert.equal(res.applied, false);
    assert.equal(fs.readFileSync(primaryPath, "utf-8"), "{ broken json [");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("3. --apply creates isolated backup, preserves deleted post hashes, flags missing IDs for reconciliation, and skips simulation IDs", async () => {
  const root = makeIsolatedRoot();
  try {
    const deletedText = "Deleted duplicate LinkedIn post whose normalized hash must stay blocked forever.";
    const primaryPath = path.join(root, "post_history.json");
    const serverDir = path.join(root, "server");
    fs.mkdirSync(serverDir, { recursive: true });

    fs.writeFileSync(
      primaryPath,
      JSON.stringify([
        {
          id: "urn:li:share:7486750714623414090",
          title: "Manually Deleted Post",
          platform: "LINKEDIN",
          fullText: deletedText,
          deletedManually: true,
          publishedAt: "2026-11-12T06:00:00.000Z",
        },
        {
          id: "sim:run:123",
          title: "Simulation Entry",
          platform: "LINKEDIN",
          fullText: "Do not promote simulation entries into live ledger.",
          publishedAt: "2026-11-12T07:00:00.000Z",
        },
      ]),
      "utf-8"
    );

    fs.writeFileSync(
      path.join(serverDir, "post_history.json"),
      JSON.stringify([
        {
          title: "Missing Provider ID",
          platform: "LINKEDIN",
          fullText: "Published response lost external share ID on network timeout.",
          publishedAt: "2026-11-13T06:00:00.000Z",
        },
      ]),
      "utf-8"
    );

    const applyRes = await runHistoryRecovery({ mode: "apply", workspaceRoot: root });
    assert.equal(applyRes.applied, true);
    assert.ok(applyRes.backupDirectory && fs.existsSync(applyRes.backupDirectory));

    const ledgerPath = path.join(root, "scratch", ".state", "publication_ledger.json");
    const ledgerSnap = JSON.parse(fs.readFileSync(ledgerPath, "utf-8"));

    // Simulation ID excluded from durable live ledger; manually deleted & missing-ID entries preserved
    assert.equal(ledgerSnap.records.length, 2);

    const expectedDeletedHash = computeContentFingerprints(deletedText).normalizedContentHash;
    const deletedRow = ledgerSnap.records.find((r) => r.normalizedContentHash === expectedDeletedHash);
    assert.ok(deletedRow);
    assert.equal(deletedRow.failureReason, "HISTORICAL_DUPLICATE_DELETED");
    assert.equal(deletedRow.externalPostId, "urn:li:share:7486750714623414090");

    const missingIdRow = ledgerSnap.records.find((r) => r.publicationStatus === "RECONCILIATION_REQUIRED");
    assert.ok(missingIdRow);
    assert.equal(missingIdRow.externalPostId, null);
    assert.equal(missingIdRow.reconciliationStatus, "PENDING");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
