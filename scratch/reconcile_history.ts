import fs from "fs";
import path from "path";
import {
  computeContentFingerprints,
  getLocalDateInTimezone,
  getWorkspacePath,
} from "../packages/shared/src/index";

interface HistoryEntry {
  id: string;
  title?: string;
  platform?: string;
  category?: string;
  framework?: string;
  fullText?: string;
  publishedAt?: string;
  exactContentHash?: string;
  normalizedContentHash?: string;
  semanticFingerprint?: string;
  historicalStatus?: string;
  [k: string]: any;
}

interface RecoveryReport {
  mode: "dry-run" | "report-only" | "apply";
  generatedAt: string;
  sourcesScanned: string[];
  totalRawRecords: number;
  uniqueIdsCount: number;
  duplicateNormalizedGroups: Array<{ normalizedHash: string; titles: string[]; ids: string[]; count: number }>;
  simulationRecordsDetected: string[];
  missingExternalIds: string[];
  missingFingerprintsEnriched: number;
  backupDirectory?: string;
  applied?: boolean;
}

function parseMode(argv: string[]): "dry-run" | "report-only" | "apply" {
  if (argv.includes("--apply")) return "apply";
  if (argv.includes("--report-only")) return "report-only";
  return "dry-run";
}

function isLikelySimulationId(id: string): boolean {
  if (!id) return true;
  if (id.startsWith("sim:") || id.startsWith("sim_") || id.startsWith("dup_") || id.startsWith("post_fallback_")) {
    return true;
  }
  // LinkedIn genuine share URNs use 19-digit Snowflake IDs; older synthetic test IDs used 9 digits
  const shareMatch = id.match(/^urn:li:share:(\d+)$/);
  if (shareMatch && shareMatch[1].length <= 12) {
    return true;
  }
  return false;
}

export async function runHistoryRecovery(options?: {
  mode?: "dry-run" | "report-only" | "apply";
  workspaceRoot?: string;
}): Promise<RecoveryReport> {
  const mode = options?.mode || parseMode(process.argv.slice(2));
  const root = options?.workspaceRoot ? path.resolve(options.workspaceRoot) : getWorkspacePath();

  const candidateFiles = [
    path.join(root, "post_history.json"),
    path.join(root, "server", "post_history.json"),
    path.join(root, "worker", "post_history.json"),
  ].filter((f) => fs.existsSync(f));

  const ledgerFile = path.join(root, "scratch", ".state", "publication_ledger.json");
  const mergedById = new Map<string, HistoryEntry>();
  const sourcesScanned: string[] = [...candidateFiles];
  let totalRawRecords = 0;

  for (const file of candidateFiles) {
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
    if (!Array.isArray(parsed)) continue;
    totalRawRecords += parsed.length;
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const id = String(item.id || `missing_id_${mergedById.size + 1}`);
      if (!mergedById.has(id)) {
        mergedById.set(id, { ...item, id });
      }
    }
  }

  const byNormHash = new Map<string, HistoryEntry[]>();
  const simulationRecordsDetected: string[] = [];
  const missingExternalIds: string[] = [];
  let missingFingerprintsEnriched = 0;

  const enrichedRecords: HistoryEntry[] = [];
  for (const rec of mergedById.values()) {
    const text = (rec.fullText || rec.title || "").trim();
    const fp = computeContentFingerprints(text);

    if (!rec.exactContentHash || !rec.normalizedContentHash || !rec.semanticFingerprint) {
      missingFingerprintsEnriched++;
    }

    const isSim = isLikelySimulationId(rec.id);
    if (isSim) simulationRecordsDetected.push(rec.id);
    if (!rec.id || rec.id.startsWith("missing_id_")) missingExternalIds.push(rec.id);

    const enriched: HistoryEntry = {
      ...rec,
      exactContentHash: rec.exactContentHash || fp.exactContentHash,
      normalizedContentHash: rec.normalizedContentHash || fp.normalizedContentHash,
      semanticFingerprint: rec.semanticFingerprint || fp.semanticFingerprint,
      publicationDateIST: rec.publishedAt
        ? getLocalDateInTimezone(new Date(rec.publishedAt), "Asia/Kolkata")
        : undefined,
      historicalStatus: rec.historicalStatus || (isSim ? "SIMULATION_RECORD" : "LIVE_VERIFIED"),
    };

    const group = byNormHash.get(enriched.normalizedContentHash!) || [];
    group.push(enriched);
    byNormHash.set(enriched.normalizedContentHash!, group);
    enrichedRecords.push(enriched);
  }

  const duplicateNormalizedGroups: RecoveryReport["duplicateNormalizedGroups"] = [];
  for (const [normHash, items] of byNormHash.entries()) {
    if (items.length > 1) {
      duplicateNormalizedGroups.push({
        normalizedHash: normHash,
        titles: Array.from(new Set(items.map((x) => x.title || "Untitled"))),
        ids: items.map((x) => x.id),
        count: items.length,
      });
    }
  }

  enrichedRecords.sort(
    (a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime()
  );

  const report: RecoveryReport = {
    mode,
    generatedAt: new Date().toISOString(),
    sourcesScanned,
    totalRawRecords,
    uniqueIdsCount: enrichedRecords.length,
    duplicateNormalizedGroups,
    simulationRecordsDetected,
    missingExternalIds,
    missingFingerprintsEnriched,
    applied: false,
  };

  if (mode === "apply") {
    const backupDir = path.join(root, "scratch", ".backups", `history_${Date.now()}`);
    fs.mkdirSync(backupDir, { recursive: true });
    for (const file of candidateFiles) {
      const rel = path.relative(root, file).replace(/[\\/]/g, "__");
      fs.copyFileSync(file, path.join(backupDir, rel));
    }
    if (fs.existsSync(ledgerFile)) {
      fs.copyFileSync(ledgerFile, path.join(backupDir, "publication_ledger.json"));
    }

    // Write enriched consolidated post_history.json preserving EVERY historical receipt & fingerprint
    const primaryHistoryFile = path.join(root, "post_history.json");
    const tmpHistory = `${primaryHistoryFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmpHistory, JSON.stringify(enrichedRecords, null, 2) + "\n", "utf-8");
    fs.renameSync(tmpHistory, primaryHistoryFile);

    // Seed durable publication ledger with non-simulation historical fingerprints (without altering external IDs)
    fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
    let ledgerSnap: { records: any[]; outbox: any[] } = { records: [], outbox: [] };
    if (fs.existsSync(ledgerFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(ledgerFile, "utf-8"));
        ledgerSnap = {
          records: Array.isArray(parsed?.records) ? parsed.records : [],
          outbox: Array.isArray(parsed?.outbox) ? parsed.outbox : [],
        };
      } catch {}
    }

    const existingHashes = new Set(ledgerSnap.records.map((r: any) => `${r.platform}:${r.accountId}:${r.normalizedContentHash}`));
    const defaultAccount = process.env.LINKEDIN_PERSON_URN?.trim() || "default-linkedin";
    for (const entry of enrichedRecords) {
      if (entry.historicalStatus === "SIMULATION_RECORD") continue;
      const platform = entry.platform || "LINKEDIN";
      const key = `${platform}:${defaultAccount}:${entry.normalizedContentHash}`;
      if (existingHashes.has(key)) continue;
      existingHashes.add(key);

      const dateIST = entry.publicationDateIST || "1970-01-01";
      ledgerSnap.records.push({
        publicationId: `migrated_${entry.id.replace(/[^a-zA-Z0-9]/g, "_")}`,
        platform,
        accountId: defaultAccount,
        scheduleSlot: `Asia/Kolkata:${dateIST}:migrated:${entry.id.slice(-8)}`,
        publicationDate: dateIST,
        scheduledTimezone: "Asia/Kolkata",
        title: entry.title || null,
        originalContentHash: entry.exactContentHash,
        normalizedContentHash: entry.normalizedContentHash,
        semanticFingerprint: entry.semanticFingerprint,
        publicationStatus: "PUBLISHED",
        attemptCount: 1,
        externalPostId: entry.id,
        externalPostUrl: `https://www.linkedin.com/feed/update/${entry.id}`,
        publishedAt: entry.publishedAt || new Date().toISOString(),
        reconciliationStatus: "NONE",
        notificationStatus: "SENT",
        createdAt: entry.publishedAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }

    const tmpLedger = `${ledgerFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmpLedger, JSON.stringify(ledgerSnap, null, 2) + "\n", "utf-8");
    fs.renameSync(tmpLedger, ledgerFile);

    report.backupDirectory = backupDir;
    report.applied = true;
  }

  return report;
}

if (require.main === module) {
  runHistoryRecovery()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error("History recovery failed:", err);
      process.exit(1);
    });
}
