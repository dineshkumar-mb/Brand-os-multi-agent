const fs = require("fs");
const os = require("os");
const path = require("path");
const { PublicationLedgerStore, prisma } = require("../../dist/index.js");

async function main() {
  const args = process.argv.slice(2);
  const workerName =
    args.find((a) => a.startsWith("--worker="))?.split("=")[1] ||
    `proc-${process.pid}`;
  const slot =
    args.find((a) => a.startsWith("--slot="))?.split("=")[1] ||
    "Asia/Kolkata:2027-06-01:daily";
  const accountId =
    args.find((a) => a.startsWith("--account="))?.split("=")[1] ||
    "urn:li:person:multiprocess-test";
  const normalizedHash =
    args.find((a) => a.startsWith("--hash="))?.split("=")[1] ||
    "hash-multiprocess-shared";

  // Each spawned process uses a completely isolated local temp filesystem so disk files cannot coordinate locks.
  const isolatedTempDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `brandos-proc-iso-${workerName}-`)
  );

  try {
    const store = new PublicationLedgerStore({
      storageMode: "postgres",
      prismaClient: prisma,
      stateDir: isolatedTempDir,
      ledgerFilePath: path.join(isolatedTempDir, "isolated_never_shared.json"),
    });

    const res = await store.reservePublication({
      platform: "LINKEDIN",
      accountId,
      scheduleSlot: slot,
      publicationDate: "2027-06-01",
      pipelineId: `pipe-${workerName}`,
      executionId: `exec-${workerName}`,
      workerId: workerName,
      title: "Independent Process Test",
      originalContentHash: normalizedHash,
      normalizedContentHash: normalizedHash,
      semanticFingerprint: `fp-${normalizedHash}`,
    });

    let externalSubmitted = false;
    if (res.acquired) {
      await store.markSubmitting(res.record.publicationId, res.ownership);
      // Simulate brief external provider acceptance latency
      await new Promise((r) => setTimeout(r, 40));
      await store.markPublished(res.record.publicationId, {
        externalPostId: `urn:li:share:${workerName}-${Date.now()}`,
        externalPostUrl: `https://www.linkedin.com/feed/update/urn:li:share:${workerName}`,
        ownership: res.ownership,
      });
      externalSubmitted = true;
    }

    process.stdout.write(
      JSON.stringify({
        workerName,
        isolatedTempDir,
        acquired: res.acquired,
        outcome: res.outcome,
        externalSubmitted,
        publicationId: res.record.publicationId,
      }) + "\n"
    );
  } finally {
    fs.rmSync(isolatedTempDir, { recursive: true, force: true });
    await prisma.$disconnect().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
