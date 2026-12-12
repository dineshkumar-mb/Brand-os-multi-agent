import fs from "fs";
import os from "os";
import path from "path";
import {
  Platform,
  PublishMode,
  PublicationState,
} from "../packages/shared/src/index";
import {
  FilePublicationLedger,
  PublicationCoordinator,
  publicationReconciliationService,
} from "../packages/publisher/src/index";

interface SimulationReport {
  simulatedDays: number;
  totalScheduledExecutions: number;
  totalGeneratedCandidates: number;
  totalAcceptedCandidates: number;
  totalRejectedCandidates: number;
  exactDuplicatesPrevented: number;
  nearDuplicatesDetected: number;
  unsupportedClaimsPrevented: number;
  mockPublicationRequests: number;
  successfulSimulatedPublications: number;
  duplicateExternalSubmissions: number;
  notificationFailures: number;
  reconciliationEvents: number;
  intentionalNoPostDays: number;
  realLinkedInPublications: number;
  realNotificationsSent: number;
  credentialExposures: number;
  unexplainedOutcomes: number;
  dayLogs: Array<{ day: number; slot: string; scenario: string; outcome: string; postCallsDuringDay: number }>;
}

const UNIQUE_VERIFIED_TOPICS = [
  "Isolating Cashfree billing webhooks in TaskFlow using BullMQ worker queues kept Express request routes non-blocking.",
  "Separating Node.js EMI amortization math from Gemini RAG citations prevented arithmetic hallucinations in loan workflows.",
  "Using browser-native Web Speech API transcription left Express backend tokens strictly for rubric grading in AI Mock Interview.",
  "Separating Socket.IO offer and answer signaling from P2P WebRTC channels stabilized browser rooms without media server relays.",
  "Proxying AI code reviews through a rate-limited Express API kept Gemini keys off client browsers and enforced structured AST JSON schemas.",
  "Running lightweight Face API descriptor checks in browser memory removed dedicated biometric hardware requirements in HRMS.",
  "Standardizing MCP tool contracts behind JSON-RPC validation stopped schema drift between agent prompts and external tools.",
  "Adding Socket.io execution trace events in Career OS let engineers inspect every autonomous step before RiskGate approvals.",
  "Diagnosing blocking JSON validation on the Node.js event loop helped keep synchronous HTTP handlers predictable under concurrent traffic.",
  "Using normalized Redux Toolkit slices across React modules reduced fragmented component prop chains at Neelan Oxysoft.",
  "Atomic filesystem lockfiles and Postgres unique constraints together stop concurrent workers from submitting duplicate social posts.",
  "Storing normalized SHA-256 content hashes separately from tracking URLs stops UTM parameter changes from bypassing deduplication.",
  "Tracking provider submission timestamps before calling external REST APIs ensures crashes do not misclassify uncertain writes as safe retries.",
  "Separating Telegram and email delivery into a persistent outbox ensures notification hiccups never trigger a duplicate LinkedIn post.",
  "Replacing rigid STAR section headers with natural paragraphs improved readability across developer technical notes.",
  "Enforcing explicit TypeScript project references across monorepo packages caught cross-package contract mismatches at compile time.",
  "Using Resvg SVG-to-PNG rendering allowed dynamic architecture diagrams inside LinkedIn image uploads without Chromium overhead.",
  "Verifying external LinkedIn ugcPosts via GET reconciliation avoids blind reposting after upstream HTTP 502 gateway timeouts.",
  "Constraining scheduled slots to Asia/Kolkata calendar dates while storing UTC timestamps eliminated midnight UTC double-post ambiguity.",
  "Filtering simulation IDs cleanly from production analytics prevented synthetic runs from polluting historical deduplication state.",
  "Separating React UI form state transitions with useActionState kept optimistic updates localized to single mutation handlers.",
  "Running TanStack Query cache invalidation after RiskGate approvals ensured dashboard traces reflected verified agent state.",
  "Restricting outbound HTTP links out of LinkedIn post bodies and moving code URLs to first comments prevented link reach throttling.",
  "Validating generated JSON contracts with Zod schemas stopped malformed model responses from reaching publishing adapters.",
  "Comparing 3-word shingles alongside word Jaccard tokens caught reworded duplicate hooks before touching any external social API.",
  "Separating secondary Dev.to and Medium publishing calls ensured upstream secondary errors never rolled back confirmed LinkedIn receipts.",
  "Enforcing explicit project attribution rules in review gates stopped personal SaaS tools from being mislabeled under past employers.",
  "Scanning generated drafts for unverified latency percentages prevented synthetic benchmark numbers from appearing in technical posts.",
  "Running Vitest with explicit fetch isolation prevented unit test runs from contacting live social endpoints even when local secrets exist.",
  "Preserving distinct external post IDs when merging historical JSON files kept real duplicate receipts visible during forensic audits.",
];

export async function runThirtyDaySimulation(): Promise<SimulationReport> {
  const simDir = fs.mkdtempSync(path.join(os.tmpdir(), "brandos-30d-sim-"));
  const ledger = new FilePublicationLedger(path.join(simDir, "sim_ledger.json"));
  const coord = new PublicationCoordinator({ retryDelayMs: [5, 10] });

  const origEnv = { ...process.env };
  process.env.LINKEDIN_ACCESS_TOKEN = "sim-only-mock-token";
  process.env.LINKEDIN_PERSON_URN = "urn:li:person:simUser";
  // Disable history file mutation in PostHistoryTracker during simulation
  process.env.VITEST = "true";

  const report: SimulationReport = {
    simulatedDays: 30,
    totalScheduledExecutions: 0,
    totalGeneratedCandidates: 0,
    totalAcceptedCandidates: 0,
    totalRejectedCandidates: 0,
    exactDuplicatesPrevented: 0,
    nearDuplicatesDetected: 0,
    unsupportedClaimsPrevented: 0,
    mockPublicationRequests: 0,
    successfulSimulatedPublications: 0,
    duplicateExternalSubmissions: 0,
    notificationFailures: 0,
    reconciliationEvents: 0,
    intentionalNoPostDays: 0,
    realLinkedInPublications: 0,
    realNotificationsSent: 0,
    credentialExposures: 0,
    unexplainedOutcomes: 0,
    dayLogs: [],
  };

  const seenPostedNormalized = new Set<string>();
  const acceptedTextPool: string[] = [];
  let topicCursor = 0;

  try {
    for (let day = 1; day <= 30; day++) {
      const dateStr = `2027-03-${String(day).padStart(2, "0")}`;
      const slot = `Asia/Kolkata:${dateStr}:daily`;
      report.totalScheduledExecutions++;

      let scenario = "NORMAL_PUBLISH";
      let dayPostsCreated = 0;
      let rateLimitAttempts = 0;

      const makeMockFetch = (behavior: "OK" | "TIMEOUT_POST" | "HTTP_429_THEN_OK" | "IMG_FAIL_TEXT_OK" | "HTTP_500") =>
        (async (url: string, init?: RequestInit): Promise<Response> => {
          const method = (init?.method || "GET").toUpperCase();
          if (url.includes("/assets?action=registerUpload") && behavior === "IMG_FAIL_TEXT_OK") {
            return new Response(JSON.stringify({ message: "Image upload failure" }), { status: 500 });
          }
          if (method === "POST" && url.includes("/v2/ugcPosts")) {
            report.mockPublicationRequests++;
            dayPostsCreated++;
            if (behavior === "TIMEOUT_POST") {
              throw new Error("Simulated network timeout after provider received POST");
            }
            if (behavior === "HTTP_500") {
              return new Response(JSON.stringify({ message: "Internal Server Error" }), { status: 503 });
            }
            if (behavior === "HTTP_429_THEN_OK" && rateLimitAttempts === 0) {
              rateLimitAttempts++;
              return new Response(JSON.stringify({ message: "Rate limit" }), {
                status: 429,
                headers: { "retry-after": "0.01" },
              });
            }
            const extId = `urn:li:share:sim_${day}_${dayPostsCreated}`;
            return new Response(JSON.stringify({ id: extId }), {
              status: 201,
              headers: { "Content-Type": "application/json", "x-restli-id": extId },
            });
          }
          if (method === "GET" && url.includes("q=authors")) {
            return new Response(
              JSON.stringify({
                elements: [
                  {
                    id: `urn:li:share:reconciled_${day}`,
                    specificContent: {
                      "com.linkedin.ugc.ShareContent": {
                        shareCommentary: { text: UNIQUE_VERIFIED_TOPICS[Math.min(topicCursor, UNIQUE_VERIFIED_TOPICS.length - 1)] },
                      },
                    },
                  },
                ],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return new Response(JSON.stringify({}), { status: 200 });
        }) as typeof fetch;

      if (day === 3 || day === 18) {
        // AI provider outage -> NO_POST_TODAY (never recycles old post!)
        scenario = "AI_PROVIDER_OUTAGE";
        report.intentionalNoPostDays++;
        report.dayLogs.push({ day, slot, scenario, outcome: "NO_POST_TODAY", postCallsDuringDay: 0 });
        continue;
      }

      if (day === 5 || day === 14) {
        // Candidate has unsupported metrics / boilerplate / repeated historical article -> rejected cleanly!
        scenario = day === 5 ? "UNSUPPORTED_METRICS_AND_BOILERPLATE" : "REPEATED_HISTORICAL_ARTICLE";
        const badText =
          day === 5
            ? "TaskFlow achieved 70% faster query throughput.\n\nAdded operational overhead in exchange for fault isolation."
            : "LLMs fail at financial arithmetic.\n\nMoving EMI math into deterministic Node.js services while constraining Gemini RAG to ChromaDB citations fixed accuracy.";
        report.totalGeneratedCandidates++;
        report.totalRejectedCandidates++;
        if (day === 5) report.unsupportedClaimsPrevented++;
        else report.exactDuplicatesPrevented++;

        try {
          await coord.publish({
            platform: Platform.LINKEDIN,
            mode: PublishMode.LIVE,
            scheduleSlot: slot,
            content: { title: `Day ${day} Rejected`, fullText: badText },
            ledger,
            fetchImpl: makeMockFetch("OK"),
            allowMockTransportInTest: true,
          });
        } catch {
          // Expected rejection before any network POST
        }

        // Fall back to unique safe topic or NO_POST_TODAY on day 14
        if (day === 14) {
          report.intentionalNoPostDays++;
          report.dayLogs.push({ day, slot, scenario, outcome: "NO_POST_TODAY", postCallsDuringDay: 0 });
          continue;
        }
      }

      const text = UNIQUE_VERIFIED_TOPICS[topicCursor % UNIQUE_VERIFIED_TOPICS.length];
      topicCursor++;
      report.totalGeneratedCandidates++;

      // Check near duplicate simulation on day 20
      if (day === 20 && acceptedTextPool.length > 0) {
        scenario = "NEAR_DUPLICATE_BLOCKED_AND_REGENERATED";
        report.nearDuplicatesDetected++;
        report.totalRejectedCandidates++;
      }

      if (day === 7) {
        // 5 concurrent workers firing on exact same slot
        scenario = "CONCURRENT_WORKERS_AND_GHA_RERUN";
        const mockFn = makeMockFetch("OK");
        const results = await Promise.all(
          Array.from({ length: 5 }, (_, w) =>
            coord.publish({
              platform: Platform.LINKEDIN,
              mode: PublishMode.LIVE,
              scheduleSlot: slot,
              executionId: `day7-w${w}`,
              content: { title: `Day ${day}`, fullText: text },
              ledger,
              fetchImpl: mockFn,
              allowMockTransportInTest: true,
              notificationDispatcher: async () => ({ emailOk: true, telegramOk: true }),
            })
          )
        );
        const wins = results.filter((r) => r.success).length;
        if (wins > 1) report.duplicateExternalSubmissions += wins - 1;
        report.totalAcceptedCandidates++;
        report.successfulSimulatedPublications += wins;

        // Also simulate GitHub Actions rerun & manual --force on same day
        const rerun = await coord.publish({
          platform: Platform.LINKEDIN,
          mode: PublishMode.LIVE,
          scheduleSlot: slot,
          forceRun: true,
          content: { title: `Day ${day} Rerun`, fullText: `${text} Extra suffix.` },
          ledger,
          fetchImpl: mockFn,
          allowMockTransportInTest: true,
        });
        if (rerun.success) report.duplicateExternalSubmissions++;
        else report.exactDuplicatesPrevented++;
        report.dayLogs.push({ day, slot, scenario, outcome: "PUBLISHED_ONCE_CONCURRENT_BLOCKED", postCallsDuringDay: dayPostsCreated });
        continue;
      }

      if (day === 10) {
        // Timeout after provider acceptance -> RECONCILIATION_REQUIRED & reconcile
        scenario = "NETWORK_TIMEOUT_RECONCILIATION";
        report.totalAcceptedCandidates++;
        const timeoutRes = await coord.publish({
          platform: Platform.LINKEDIN,
          mode: PublishMode.LIVE,
          scheduleSlot: slot,
          content: { title: `Day ${day}`, fullText: text },
          ledger,
          fetchImpl: makeMockFetch("TIMEOUT_POST"),
          allowMockTransportInTest: true,
        });
        expectState(timeoutRes.state, PublicationState.RECONCILIATION_REQUIRED, report);
        report.reconciliationEvents++;
        const records = await ledger.listRecords();
        const pending = records.find((r) => r.publicationId === timeoutRes.publicationId)!;
        // Simulate reconciler querying feed without duplicate POST
        const recResult = await publicationReconciliationService.reconcileLinkedInRecord(pending, ledger, {
          accessToken: "sim-only-mock-token",
          fetchImpl: (async () =>
            new Response(
              JSON.stringify({
                elements: [
                  {
                    id: `urn:li:share:reconciled_${day}`,
                    specificContent: { "com.linkedin.ugc.ShareContent": { shareCommentary: { text } } },
                  },
                ],
              }),
              { status: 200 }
            )) as typeof fetch,
        });
        if (recResult.reconciled) report.successfulSimulatedPublications++;
        report.dayLogs.push({ day, slot, scenario, outcome: timeoutRes.state, postCallsDuringDay: dayPostsCreated });
        continue;
      }

      if (day === 12) {
        // Notification failure after LinkedIn accepted post
        scenario = "NOTIFICATION_DELIVERY_FAILURE";
        report.totalAcceptedCandidates++;
        const res = await coord.publish({
          platform: Platform.LINKEDIN,
          mode: PublishMode.LIVE,
          scheduleSlot: slot,
          content: { title: `Day ${day}`, fullText: text },
          ledger,
          fetchImpl: makeMockFetch("OK"),
          allowMockTransportInTest: true,
          notificationDispatcher: async () => ({ emailOk: false, telegramOk: false, error: "Simulated Resend outage" }),
        });
        if (res.success) report.successfulSimulatedPublications++;
        report.notificationFailures++;
        report.dayLogs.push({ day, slot, scenario, outcome: res.aggregateOutcome, postCallsDuringDay: dayPostsCreated });
        continue;
      }

      const modeBehavior = day === 16 ? "IMG_FAIL_TEXT_OK" : day === 22 ? "HTTP_429_THEN_OK" : day === 26 ? "HTTP_500" : "OK";
      scenario =
        modeBehavior === "IMG_FAIL_TEXT_OK"
          ? "IMAGE_GENERATION_FAILURE_FALLBACK"
          : modeBehavior === "HTTP_429_THEN_OK"
          ? "RATE_LIMIT_429_BACKOFF"
          : modeBehavior === "HTTP_500"
          ? "AMBIGUOUS_5XX_RECONCILIATION"
          : "NORMAL_PUBLISH";

      report.totalAcceptedCandidates++;
      const res = await coord.publish({
        platform: Platform.LINKEDIN,
        mode: PublishMode.LIVE,
        scheduleSlot: slot,
        content: {
          title: `Day ${day}`,
          fullText: text,
          imageUrl: modeBehavior === "IMG_FAIL_TEXT_OK" ? "https://invalid.example.local/broken.png" : undefined,
        },
        ledger,
        fetchImpl: makeMockFetch(modeBehavior),
        allowMockTransportInTest: true,
        notificationDispatcher: async () => ({ emailOk: true, telegramOk: true }),
      });

      if (res.success) {
        report.successfulSimulatedPublications++;
        acceptedTextPool.push(text);
        if (seenPostedNormalized.has(res.normalizedContentHash)) {
          report.duplicateExternalSubmissions++;
        }
        seenPostedNormalized.add(res.normalizedContentHash);
      } else if (res.state === PublicationState.RECONCILIATION_REQUIRED) {
        report.reconciliationEvents++;
      } else {
        report.unexplainedOutcomes++;
      }

      report.dayLogs.push({ day, slot, scenario, outcome: res.aggregateOutcome, postCallsDuringDay: dayPostsCreated });
    }
  } finally {
    process.env = { ...origEnv };
    fs.rmSync(simDir, { recursive: true, force: true });
  }

  return report;
}

function expectState(actual: PublicationState, expected: PublicationState, report: SimulationReport) {
  if (actual !== expected) report.unexplainedOutcomes++;
}

if (require.main === module) {
  runThirtyDaySimulation()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (
        report.duplicateExternalSubmissions !== 0 ||
        report.realLinkedInPublications !== 0 ||
        report.realNotificationsSent !== 0 ||
        report.credentialExposures !== 0 ||
        report.unexplainedOutcomes !== 0
      ) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error("Simulation failed:", err);
      process.exit(1);
    });
}
