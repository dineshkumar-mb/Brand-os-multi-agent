import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Platform,
  PublishMode,
  PublicationState,
  computeContentFingerprints,
  computeNearDuplicateSimilarity,
  detectInternalContentDuplication,
  formatStructuredLog,
  getLocalDateInTimezone,
  redactSecrets,
  validateTechnicalContentQuality,
} from "@brand-os/shared";
import { PostHistoryTracker, postHistoryTracker } from "@brand-os/analytics";
import {
  evaluateLinkedInContent,
  checkLinkedInText,
  FilePublicationLedger,
  PublicationCoordinator,
  publicationReconciliationService,
} from "../index";

const requireCjs = createRequire(path.resolve(__dirname, "../../package.json"));

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMockFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  let postCalls = 0;
  const calls: Array<{ url: string; method: string; body: any }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method || "GET").toUpperCase();
    if (method === "POST" && (url.includes("/v2/ugcPosts") || url.includes("/posts") || url.includes("/articles"))) {
      postCalls++;
    }
    calls.push({ url, method, body: init?.body ? String(init.body) : null });
    return await handler(url, init);
  }) as typeof fetch;

  return {
    fetchImpl,
    getPostCalls: () => postCalls,
    getCalls: () => calls,
  };
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("BrandOS Mandatory 50-Point Duplication, Safety, Quality & Recovery Suite", () => {
  const tempDirs: string[] = [];
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env.LINKEDIN_ACCESS_TOKEN = "test-mock-token-only";
    process.env.LINKEDIN_PERSON_URN = "urn:li:person:testUserA";
  });

  afterEach(() => {
    process.env = { ...origEnv };
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  function newTempLedger(): FilePublicationLedger {
    const dir = createTempDir("brandos-safety-");
    tempDirs.push(dir);
    return new FilePublicationLedger(path.join(dir, "ledger.json"));
  }

  // ── CONTENT DUPLICATION TESTS (01 - 15) ─────────────────────────────

  it("01. Identical content is rejected", () => {
    const post = "Separating webhook queues into BullMQ workers prevents API timeouts during burst retries.";
    expect(() => checkLinkedInText(post, [post])).toThrow(/already/);
  });

  it("02. Different capitalization is detected", () => {
    const post = "Separating Webhook Queues Into BullMQ Workers Prevents API Timeouts During Burst Retries.";
    expect(() => checkLinkedInText(post.toUpperCase(), [post])).toThrow(/already/);
  });

  it("03. Whitespace variations are detected", () => {
    const base = "Separating webhook queues into BullMQ workers prevents API timeouts during burst retries.";
    const spaced = "  Separating   webhook   queues\n\ninto   BullMQ   workers prevents\tAPI timeouts during burst retries.  ";
    expect(() => checkLinkedInText(spaced, [base])).toThrow(/already/);
  });

  it("04. Hashtag-only changes are detected", () => {
    const base = "Separating webhook queues into BullMQ workers prevents API timeouts during burst retries. #NodeJS #BullMQ";
    const retagged = "Separating webhook queues into BullMQ workers prevents API timeouts during burst retries. #TypeScript #Redis #Backend";
    expect(() => checkLinkedInText(retagged, [base])).toThrow(/already/);
  });

  it("05. Tracking URL changes are detected", () => {
    const base = "Inspecting retry queues in TaskFlow kept multi-tenant webhooks isolated. https://github.com/dineshkumar-mb/taskflow-frontend?utm_source=linkedin&ref=post1";
    const changed = "Inspecting retry queues in TaskFlow kept multi-tenant webhooks isolated. https://github.com/dineshkumar-mb/taskflow-frontend?utm_source=twitter&fbclid=xyz123";
    expect(() => checkLinkedInText(changed, [base])).toThrow(/already/);
  });

  it("06. Emoji-only changes are detected", () => {
    const base = "Queue locks prevent overlapping worker jobs from submitting twice.";
    const emoji = "🚀🔥 Queue locks prevent overlapping worker jobs from submitting twice. ✅⚡";
    expect(() => checkLinkedInText(emoji, [base])).toThrow(/already/);
  });

  it("07. Repeated sentences inside single post are rejected", () => {
    const s = "Deterministic EMI arithmetic stays in Node.js while ChromaDB grounds document citations.";
    expect(() => checkLinkedInText(`${s}\n\n${s}`, [])).toThrow(/Repeated/);
  });

  it("08. Repeated paragraphs inside single post are rejected", () => {
    const para = "When webhooks share synchronous request handlers, transient timeouts cascade across unrelated routes and block user updates.";
    const issues = detectInternalContentDuplication(`${para}\n\nMiddle technical paragraph with distinct details.\n\n${para}`);
    expect(issues.some((i) => i.type === "REPEATED_PARAGRAPH")).toBe(true);
  });

  it("09. Repeated technical boilerplate is detected and rejected", () => {
    const post = "I refactored our worker queues.\n\nTrade-off: Added operational overhead in exchange for fault isolation.";
    expect(() => checkLinkedInText(post, [])).toThrow(/boilerplate/);
  });

  it("10. Similar content with a different hook is evaluated cleanly under thresholds", () => {
    const oldPost =
      "Worker queues stalled under retry load yesterday.\n\nMoving webhook delivery into BullMQ workers with idempotent ledger keys prevented duplicate downstream writes and made retry recovery inspectable without touching request threads.";
    const rewordedHook =
      "Quick engineering note from debugging async pipelines.\n\nMoving webhook delivery into BullMQ workers with idempotent ledger keys prevented duplicate downstream writes and made retry recovery inspectable without touching request threads.";
    const res = evaluateLinkedInContent(rewordedHook, [oldPost], { enforceNearDuplicateCheck: true });
    expect(res.maxSimilarity).toBeGreaterThanOrEqual(0.75);
    expect(!res.passed || res.warningReasons.length > 0).toBe(true);
  });

  it("11. Different technical topics sharing Node.js remain allowed", () => {
    const post1 =
      "Diagnosing blocking JSON parsing on the Node.js event loop helped remove request stalls during large payload validation.";
    const post2 =
      "Designing BullMQ dead-letter backoff retries in Node.js ensured transient rate-limit failures did not drop background webhook jobs.";
    const res = evaluateLinkedInContent(post2, [post1], { enforceNearDuplicateCheck: true });
    expect(res.passed).toBe(true);
  });

  it("12. Distinct technical versions remain distinguishable", () => {
    const fp18 = computeContentFingerprints("Upgrading React 18.2.0 form handlers with manual reducer state transitions.");
    const fp19 = computeContentFingerprints("Upgrading React 19.0.0 form handlers with Actions and useOptimistic state.");
    expect(fp18.normalizedContentHash).not.toBe(fp19.normalizedContentHash);
  });

  it("13. Previously published fallback content is rejected", () => {
    const fallbackArticle =
      "LLMs fail at financial arithmetic.\n\nMoving EMI math into deterministic Node.js services while constraining Gemini RAG to ChromaDB citations fixed accuracy.";
    const evalRes = evaluateLinkedInContent(fallbackArticle, [fallbackArticle]);
    expect(evalRes.passed).toBe(false);
    expect(evalRes.rejectionReasons[0]).toMatch(/already/i);
  });

  it("14. Repeated project lessons are detected cleanly via near-duplicate similarity", () => {
    const lesson1 =
      "Never compute financial loan schedules inside prompts; run amortization math deterministically in Node.js services and ground policy text via ChromaDB vector search.";
    const lesson2 =
      "Never compute financial loan schedules inside LLM prompts; run amortization math deterministically in Node.js services and ground policy text via ChromaDB vector search!";
    const sim = computeNearDuplicateSimilarity(lesson1, lesson2);
    expect(sim.weightedSimilarity).toBeGreaterThanOrEqual(0.90);
  });

  it("15. Final-rendered content is validated immediately before external API submission", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:999" }, { "x-restli-id": "urn:li:share:999" }));

    await expect(
      coord.publish({
        platform: Platform.LINKEDIN,
        mode: PublishMode.LIVE,
        content: {
          title: "Boilerplate Reject",
          fullText: "Short note.\n\nTrade-off: Added operational overhead in exchange for fault isolation.",
        },
        ledger,
        fetchImpl: mock.fetchImpl,
        allowMockTransportInTest: true,
      })
    ).rejects.toThrow(/boilerplate/);

    expect(mock.getPostCalls()).toBe(0);
  });

  // ── PUBLICATION SAFETY TESTS (16 - 35) ──────────────────────────────

  it("16. Two concurrent workers cannot publish the same post", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(async () => {
      await new Promise((r) => setTimeout(r, 25));
      return jsonResponse(201, { id: "urn:li:share:16001" }, { "x-restli-id": "urn:li:share:16001" });
    });

    const payload = {
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-12:daily",
      content: { title: "Concurrent 2", fullText: "Two concurrent workers test posting Redis lease isolation cleanly." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    };

    const [a, b] = await Promise.allSettled([coord.publish(payload), coord.publish(payload)]);
    const successes = [a, b].filter((r) => r.status === "fulfilled" && r.value.success).length;
    expect(successes).toBe(1);
    expect(mock.getPostCalls()).toBe(1);
  }, 20000);

  it("17. Ten concurrent workers produce only one external submission", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return jsonResponse(201, { id: "urn:li:share:17001" }, { "x-restli-id": "urn:li:share:17001" });
    });

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, idx) =>
        coord.publish({
          platform: Platform.LINKEDIN,
          mode: PublishMode.LIVE,
          scheduleSlot: "Asia/Kolkata:2026-12-12:daily",
          executionId: `worker-${idx}`,
          content: { title: "Concurrent 10", fullText: "Ten concurrent workers racing on atomic file reservation lock." },
          ledger,
          fetchImpl: mock.fetchImpl,
          allowMockTransportInTest: true,
        })
      )
    );

    const successes = results.filter((r) => r.status === "fulfilled" && r.value.success).length;
    expect(successes).toBe(1);
    expect(mock.getPostCalls()).toBe(1);
  }, 20000);

  it("18. Fifty concurrent workers produce only one external submission", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return jsonResponse(201, { id: "urn:li:share:18001" }, { "x-restli-id": "urn:li:share:18001" });
    });

    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, idx) =>
        coord.publish({
          platform: Platform.LINKEDIN,
          mode: PublishMode.LIVE,
          scheduleSlot: "Asia/Kolkata:2026-12-12:daily",
          executionId: `worker50-${idx}`,
          content: { title: "Concurrent 50", fullText: "Fifty concurrent workers validating exclusive atomic reservation lock." },
          ledger,
          fetchImpl: mock.fetchImpl,
          allowMockTransportInTest: true,
        })
      )
    );

    const successes = results.filter((r) => r.status === "fulfilled" && r.value.success).length;
    expect(successes).toBe(1);
    expect(mock.getPostCalls()).toBe(1);
  }, 20000);

  it("19. Duplicate scheduler trigger for the same IST calendar slot is rejected", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:19001" }, { "x-restli-id": "urn:li:share:19001" }));

    const first = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-15:daily",
      content: { title: "Slot 1", fullText: "First scheduled engineering post for Asia/Kolkata Tuesday morning slot." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });
    expect(first.success).toBe(true);

    const second = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-15:daily",
      content: { title: "Slot 2", fullText: "Completely different topic triggered later inside the same Asia/Kolkata Tuesday slot." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });
    expect(second.success).toBe(false);
    expect(second.state).toBe(PublicationState.SKIPPED_ALREADY_PUBLISHED);
    expect(mock.getPostCalls()).toBe(1);

    // Also verify Asia/Kolkata calendar slot check across UTC boundary
    const istDate = new Date("2026-12-15T19:00:00.000Z"); // 2026-12-16 00:30 IST
    expect(getLocalDateInTimezone(istDate, "Asia/Kolkata")).toBe("2026-12-16");
    const { scheduleConfig } = requireCjs(path.resolve(__dirname, "../../../scheduler/dist/schedule-config.js"));
    expect(scheduleConfig.hasDuplicateRun([{ timestamp: "2026-12-15T03:35:00.000Z", status: "SUCCESS" }], new Date("2026-12-15T04:00:00.000Z"))).toBe(true);
  });

  it("20. GitHub Actions rerun cannot republish an already accepted slot", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:20001" }, { "x-restli-id": "urn:li:share:20001" }));

    await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-17:daily",
      pipelineId: "gha-run-1-attempt-1",
      content: { title: "GHA Run 1", fullText: "GitHub Actions run attempt 1 publishing architecture note safely." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    const rerun = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-17:daily",
      pipelineId: "gha-run-1-attempt-2",
      content: { title: "GHA Rerun", fullText: "GitHub Actions rerun attempting another post for the same day slot." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    expect(rerun.success).toBe(false);
    expect(rerun.state).toBe(PublicationState.SKIPPED_ALREADY_PUBLISHED);
    expect(mock.getPostCalls()).toBe(1);
  });

  it("21. Worker restart preserves durable idempotency from disk", async () => {
    const dir = createTempDir("brandos-restart-");
    tempDirs.push(dir);
    const ledgerFile = path.join(dir, "ledger.json");
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:21001" }, { "x-restli-id": "urn:li:share:21001" }));

    const worker1 = new PublicationCoordinator({ retryDelayMs: [5] });
    await worker1.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-18:daily",
      content: { title: "Before Restart", fullText: "Worker process 1 publishing verified ChromaDB chunking note before reboot." },
      ledger: new FilePublicationLedger(ledgerFile),
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    // Fresh coordinator & fresh ledger instance simulating restarted Node worker
    const worker2 = new PublicationCoordinator({ retryDelayMs: [5] });
    const afterRestart = await worker2.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-18:daily",
      content: { title: "After Restart", fullText: "Restarted worker trying to republish inside same daily slot." },
      ledger: new FilePublicationLedger(ledgerFile),
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    expect(afterRestart.success).toBe(false);
    expect(afterRestart.state).toBe(PublicationState.SKIPPED_ALREADY_PUBLISHED);
    expect(mock.getPostCalls()).toBe(1);
  });

  it("22. Successful publication followed by email failure returns warning and never republishes", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:22001" }, { "x-restli-id": "urn:li:share:22001" }));

    const res = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-19:daily",
      content: { title: "Notif Fail Test", fullText: "Publishing post when downstream Resend email service returns transient error." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
      notificationDispatcher: async () => ({ emailOk: false, telegramOk: true, error: "Resend SMTP 503" }),
    });

    expect(res.success).toBe(true);
    expect(res.externalId).toBe("urn:li:share:22001");
    expect(res.aggregateOutcome).toBe("PUBLISHED_WITH_NOTIFICATION_WARNING");
    expect(res.subStatuses.linkedin).toBe("PUBLISHED");
    expect(res.subStatuses.emailNotification).toBe("FAILED");

    const retryRes = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-19:daily",
      content: { title: "Notif Fail Retry", fullText: "Retry worker attempting slot after notification warning." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });
    expect(retryRes.state).toBe(PublicationState.SKIPPED_ALREADY_PUBLISHED);
    expect(mock.getPostCalls()).toBe(1);
  });

  it("23. Successful publication followed by analytics failure never republishes", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:23001" }, { "x-restli-id": "urn:li:share:23001" }));
    const origRecord = postHistoryTracker.addPublishedPost.bind(postHistoryTracker);
    postHistoryTracker.addPublishedPost = () => {
      throw new Error("Simulated analytics/history write error");
    };

    try {
      const res = await coord.publish({
        platform: Platform.LINKEDIN,
        mode: PublishMode.LIVE,
        scheduleSlot: "Asia/Kolkata:2026-12-20:daily",
        content: { title: "Analytics Fail", fullText: "Testing analytics write failure after external post acceptance." },
        ledger,
        fetchImpl: mock.fetchImpl,
        allowMockTransportInTest: true,
      });

      expect(res.success).toBe(true);
      expect(res.externalId).toBe("urn:li:share:23001");
      expect(res.subStatuses.historyPersistence).toBe("FAILED");
      expect(res.state).toBe(PublicationState.PARTIALLY_COMPLETED);
    } finally {
      postHistoryTracker.addPublishedPost = origRecord;
    }

    const secondAttempt = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-20:daily",
      content: { title: "Analytics Retry", fullText: "Second trigger attempting slot after partial completion." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });
    expect(secondAttempt.state).toBe(PublicationState.SKIPPED_ALREADY_PUBLISHED);
    expect(mock.getPostCalls()).toBe(1);
  });

  it("24. Successful publication followed by history persistence failure preserves ledger receipt", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:24001" }, { "x-restli-id": "urn:li:share:24001" }));
    const origAdd = postHistoryTracker.addPublishedPost.bind(postHistoryTracker);
    postHistoryTracker.addPublishedPost = () => {
      throw new Error("Disk full on history write");
    };

    try {
      const res = await coord.publish({
        platform: Platform.LINKEDIN,
        mode: PublishMode.LIVE,
        scheduleSlot: "Asia/Kolkata:2026-12-21:daily",
        content: { title: "History Fail", fullText: "Checking ledger receipt survives JSON history write failure cleanly." },
        ledger,
        fetchImpl: mock.fetchImpl,
        allowMockTransportInTest: true,
      });
      expect(res.success).toBe(true);
      const records = await ledger.listRecords();
      expect(records[0].externalPostId).toBe("urn:li:share:24001");
      expect(records[0].publicationStatus).toBe("PARTIALLY_COMPLETED");
    } finally {
      postHistoryTracker.addPublishedPost = origAdd;
    }
  });

  it("25. Timeout after provider acceptance enters RECONCILIATION_REQUIRED and reconciles without reposting", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const postText = "Reconciling timed out LinkedIn API requests before retrying avoids duplicate posts.";

    const timeoutMock = createMockFetch((url, init) => {
      if ((init?.method || "GET") === "POST" && url.includes("/v2/ugcPosts")) {
        throw new Error("ETIMEDOUT waiting for LinkedIn response");
      }
      return jsonResponse(200, { elements: [] });
    });

    const first = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-22:daily",
      content: { title: "Timeout Post", fullText: postText },
      ledger,
      fetchImpl: timeoutMock.fetchImpl,
      allowMockTransportInTest: true,
    });
    expect(first.success).toBe(false);
    expect(first.state).toBe(PublicationState.RECONCILIATION_REQUIRED);
    expect(timeoutMock.getPostCalls()).toBe(1);

    // Next attempt reconciles via GET /v2/ugcPosts without issuing another POST!
    const reconcileMock = createMockFetch((url, init) => {
      if ((init?.method || "GET") === "GET" && url.includes("q=authors")) {
        return jsonResponse(200, {
          elements: [
            {
              id: "urn:li:share:25001",
              specificContent: { "com.linkedin.ugc.ShareContent": { shareCommentary: { text: postText } } },
            },
          ],
        });
      }
      throw new Error("Unexpected POST during reconciliation!");
    });

    const rec = await publicationReconciliationService.reconcileLinkedInRecord(
      (await ledger.listRecords())[0],
      ledger,
      { accessToken: "test-mock-token-only", fetchImpl: reconcileMock.fetchImpl }
    );
    expect(rec.reconciled).toBe(true);
    expect(rec.externalPostId).toBe("urn:li:share:25001");
    expect(reconcileMock.getPostCalls()).toBe(0);
  });

  it("26. Ambiguous HTTP 5xx outcome enters RECONCILIATION_REQUIRED cleanly without blind retry", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(502, { message: "Bad Gateway after upstream timeout" }));

    const res = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-23:daily",
      content: { title: "5xx Outcome", fullText: "Treating HTTP 502 responses from ugcPosts as reconciliation required prevents double posts." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    expect(res.success).toBe(false);
    expect(res.state).toBe(PublicationState.RECONCILIATION_REQUIRED);
    expect(mock.getPostCalls()).toBe(1);
  });

  it("27. Confirmed pre-publication failure may retry safely", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });

    // Pre-submit reservation + markFailed(retryable: true)
    const fp = computeContentFingerprints("Retryable pre-submit check recovery workflow test post.");
    const reserved = await ledger.reservePublication({
      platform: Platform.LINKEDIN,
      accountId: "urn:li:person:testUserA",
      scheduleSlot: "Asia/Kolkata:2026-12-24:daily",
      publicationDate: "2026-12-24",
      originalContentHash: fp.exactContentHash,
      normalizedContentHash: fp.normalizedContentHash,
      semanticFingerprint: fp.semanticFingerprint,
    });
    expect(reserved.acquired).toBe(true);
    await ledger.markFailed(reserved.record.publicationId, {
      retryable: true,
      reason: "Transient pre-submit image prep error",
      ownership: reserved.ownership!,
    });

    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:27001" }, { "x-restli-id": "urn:li:share:27001" }));
    const retry = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-24:daily",
      content: { title: "Retryable Recover", fullText: "Retryable pre-submit check recovery workflow test post." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });
    expect(retry.success).toBe(true);
    expect(mock.getPostCalls()).toBe(1);
  });

  it("28. Authentication failure (401) transitions to FAILED_PERMANENT without repeated posting", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(401, { message: "Expired token" }));

    const res = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-25:daily",
      content: { title: "Auth 401", fullText: "Expired LinkedIn token should fail fast without looping retries." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    expect(res.success).toBe(false);
    expect(res.state).toBe(PublicationState.FAILED_PERMANENT);
    expect(mock.getPostCalls()).toBe(1);
  });

  it("29. HTTP 429 follows provider Retry-After header cleanly", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5, 10] });
    let count = 0;
    const mock = createMockFetch(() => {
      count++;
      if (count === 1) {
        return jsonResponse(429, { message: "Throttle limit" }, { "retry-after": "0.02" });
      }
      return jsonResponse(201, { id: "urn:li:share:29001" }, { "x-restli-id": "urn:li:share:29001" });
    });

    const res = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-26:daily",
      content: { title: "429 Backoff", fullText: "Respecting Retry-After header on HTTP 429 resolves transient throttling cleanly." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    expect(res.success).toBe(true);
    expect(res.retries).toBe(1);
    expect(mock.getPostCalls()).toBe(2);
  });

  it("30. Missing externalPostId on HTTP 2xx enters RECONCILIATION_REQUIRED", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, {}));

    const res = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-27:daily",
      content: { title: "Missing ID", fullText: "When HTTP 201 omits external ID, enter reconciliation required state safely." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    expect(res.success).toBe(false);
    expect(res.state).toBe(PublicationState.RECONCILIATION_REQUIRED);
    expect(mock.getPostCalls()).toBe(1);
  });

  it("31. Failed secondary platform (Dev.to/Medium) does not republish LinkedIn", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    process.env.DEVTO_API_KEY = "mock-devto-key";

    const mock = createMockFetch((url) => {
      if (url.includes("api.linkedin.com")) {
        return jsonResponse(201, { id: "urn:li:share:31001" }, { "x-restli-id": "urn:li:share:31001" });
      }
      if (url.includes("dev.to")) {
        return jsonResponse(422, { error: "Unprocessable Dev.to payload" });
      }
      return jsonResponse(200, {});
    });

    const liRes = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-28:daily",
      content: { title: "Primary Ok", fullText: "Independent platform isolation keeps LinkedIn green when Dev.to fails." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });
    const devRes = await coord.publish({
      platform: Platform.DEVTO,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-28:daily",
      content: { title: "Primary Ok", fullText: "Independent platform isolation keeps LinkedIn green when Dev.to fails." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    expect(liRes.success).toBe(true);
    expect(devRes.success).toBe(false);
    expect(mock.getCalls().filter((c) => c.url.includes("api.linkedin.com") && c.method === "POST").length).toBe(1);
  });

  it("32. Expired pre-submission lease is recovered safely by subsequent worker", async () => {
    const ledger = newTempLedger();
    const fp = computeContentFingerprints("Expired pre-submit lease handoff test content string.");
    const first = await ledger.reservePublication({
      platform: Platform.LINKEDIN,
      accountId: "urn:li:person:testUserA",
      scheduleSlot: "Asia/Kolkata:2026-12-29:daily",
      publicationDate: "2026-12-29",
      originalContentHash: fp.exactContentHash,
      normalizedContentHash: fp.normalizedContentHash,
      semanticFingerprint: fp.semanticFingerprint,
      leaseMs: -500, // Already expired, submittedAt === null
    });
    expect(first.acquired).toBe(true);

    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:32001" }, { "x-restli-id": "urn:li:share:32001" }));
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const recovered = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2026-12-29:daily",
      content: { title: "Lease Recover", fullText: "Expired pre-submit lease handoff test content string." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });
    expect(recovered.success).toBe(true);
    expect(mock.getPostCalls()).toBe(1);
  });

  it("33. Crashes before vs after API submission are strictly distinguished", async () => {
    const ledger = newTempLedger();
    const fp = computeContentFingerprints("Crash boundary distinction between pre-submit and post-submit leases.");
    const r = await ledger.reservePublication({
      platform: Platform.LINKEDIN,
      accountId: "urn:li:person:testUserA",
      scheduleSlot: "Asia/Kolkata:2026-12-30:daily",
      publicationDate: "2026-12-30",
      originalContentHash: fp.exactContentHash,
      normalizedContentHash: fp.normalizedContentHash,
      semanticFingerprint: fp.semanticFingerprint,
      leaseMs: 30,
    });
    expect(r.acquired).toBe(true);
    await ledger.markSubmitting(r.record.publicationId, r.ownership!); // Worker stamped submittedAt before crash!
    await new Promise((res) => setTimeout(res, 45));

    const secondReserve = await ledger.reservePublication({
      platform: Platform.LINKEDIN,
      accountId: "urn:li:person:testUserA",
      scheduleSlot: "Asia/Kolkata:2026-12-30:daily",
      publicationDate: "2026-12-30",
      originalContentHash: fp.exactContentHash,
      normalizedContentHash: fp.normalizedContentHash,
      semanticFingerprint: fp.semanticFingerprint,
    });
    expect(secondReserve.acquired).toBe(false);
    expect(secondReserve.outcome).toBe("RECONCILIATION_REQUIRED");
  });

  it("34. Unexpected process restart during active reservation does not create duplicates", async () => {
    const dir = createTempDir("brandos-crash-");
    tempDirs.push(dir);
    const ledgerPath = path.join(dir, "ledger.json");
    const l1 = new FilePublicationLedger(ledgerPath);
    const fp = computeContentFingerprints("Active in-flight worker crash test.");
    const r1 = await l1.reservePublication({
      platform: Platform.LINKEDIN,
      accountId: "urn:li:person:testUserA",
      scheduleSlot: "Asia/Kolkata:2026-12-31:daily",
      publicationDate: "2026-12-31",
      originalContentHash: fp.exactContentHash,
      normalizedContentHash: fp.normalizedContentHash,
      semanticFingerprint: fp.semanticFingerprint,
      leaseMs: 30,
    });
    await l1.markSubmitting(r1.record.publicationId, r1.ownership!);
    await new Promise((res) => setTimeout(res, 45));

    const l2 = new FilePublicationLedger(ledgerPath);
    const r2 = await l2.reservePublication({
      platform: Platform.LINKEDIN,
      accountId: "urn:li:person:testUserA",
      scheduleSlot: "Asia/Kolkata:2026-12-31:daily",
      publicationDate: "2026-12-31",
      originalContentHash: fp.exactContentHash,
      normalizedContentHash: fp.normalizedContentHash,
      semanticFingerprint: fp.semanticFingerprint,
    });
    expect(r2.acquired).toBe(false);
    expect(r2.outcome).toBe("RECONCILIATION_REQUIRED");
  });

  it("35. Manual force-run cannot bypass content duplication or ambiguous-publication safeguards", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:35001" }, { "x-restli-id": "urn:li:share:35001" }));
    const text = "Force-run safety verification post for BullMQ tenant queue boundaries.";

    await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2027-01-01:daily",
      content: { title: "Force Test", fullText: text },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    await expect(
      coord.publish({
        platform: Platform.LINKEDIN,
        mode: PublishMode.LIVE,
        forceRun: true,
        skipSlotUniquenessCheck: true,
        scheduleSlot: "Asia/Kolkata:2027-01-01:force",
        content: { title: "Force Test", fullText: text },
        ledger,
        fetchImpl: mock.fetchImpl,
        allowMockTransportInTest: true,
      })
    ).rejects.toThrow(/already/i);

    expect(mock.getPostCalls()).toBe(1);
  });

  // ── QUALITY & SECURITY TESTS (36 - 50) ──────────────────────────────

  it("36. Unsupported performance claims (70%, sub-2.5s, 40% reduction) are rejected", () => {
    const bad1 = validateTechnicalContentQuality("I reduced API latency by 70% faster query execution using Redis caching.");
    expect(bad1.passed).toBe(false);
    expect(bad1.violations.some((v) => v.code === "UNSUPPORTED_METRIC_CLAIM")).toBe(true);

    const bad2 = validateTechnicalContentQuality("Delivered sub-2.5s AI code reviews with React diff viewers.");
    expect(bad2.passed).toBe(false);
  });

  it("37. Unsupported employment & employer attribution claims are rejected", () => {
    const badCurrent = validateTechnicalContentQuality("I currently work at Innotrat Labs building SaaS tools.");
    expect(badCurrent.passed).toBe(false);
    expect(badCurrent.violations.some((v) => v.code === "UNSUPPORTED_EMPLOYMENT_CLAIM")).toBe(true);

    const badPersonalAttribution = validateTechnicalContentQuality(
      "At Innotrat Labs, I built TaskFlow sprint management SaaS with BullMQ queues."
    );
    expect(badPersonalAttribution.passed).toBe(false);
    expect(badPersonalAttribution.violations.some((v) => v.code === "UNSUPPORTED_EMPLOYMENT_CLAIM")).toBe(true);
  });

  it("38. Repeated generic introductions are detected", () => {
    const cliché = validateTechnicalContentQuality(
      "In today's rapidly evolving landscape of backend APIs, our Node.js integration test suite was completely green.\nThe workflow still failed under real load."
    );
    expect(cliché.passed).toBe(false);
    expect(cliché.violations.some((v) => v.code === "BANNED_BOILERPLATE")).toBe(true);
  });

  it("39. Empty AI responses do not publish", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:should-not-happen" }));
    await expect(
      coord.publish({
        platform: Platform.LINKEDIN,
        mode: PublishMode.LIVE,
        content: { title: "", fullText: "   " },
        ledger,
        fetchImpl: mock.fetchImpl,
        allowMockTransportInTest: true,
      })
    ).rejects.toThrow();
    expect(mock.getPostCalls()).toBe(0);
  });

  it("40. Invalid leaked JSON responses do not publish", () => {
    const jsonLeak = validateTechnicalContentQuality('{"fullText": "leak", "hook": "broken"}');
    expect(jsonLeak.passed).toBe(false);
    expect(jsonLeak.violations.some((v) => v.code === "MALFORMED_JSON_LEAK")).toBe(true);
  });

  it("41. AI provider failure / cooldown exhaustion returns NO_POST_TODAY instead of recycling old posts", async () => {
    const { fallbackProjectEngine } = requireCjs(path.resolve(__dirname, "../../../agents/dist/index.js"));
    // Feed history covering every single project ID so all fallback candidates are exhausted
    const exhaustedHistory = [
      "proj_real_taskflow_saas",
      "proj_real_financial_rag",
      "proj_real_mock_interview_voice",
      "proj_real_career_os_kernel",
      "proj_real_ai_code_reviewer",
      "proj_real_streamify_webrtc",
      "proj_gh_mcp_agent_tools",
      "proj_gh_shadcn_component_primitives",
    ].map((id) => ({
      id,
      title: id,
      platform: Platform.LINKEDIN,
      category: "Engineering",
      fullText: id,
      publishedAt: new Date().toISOString(),
    }));
    const exclude = new Set([
      "proj_real_taskflow_saas",
      "proj_real_financial_rag",
      "proj_real_mock_interview_voice",
      "proj_real_career_os_kernel",
      "proj_real_ai_code_reviewer",
      "proj_real_streamify_webrtc",
      "proj_gh_mcp_agent_tools",
      "proj_gh_shadcn_component_primitives",
    ]);
    const selected = fallbackProjectEngine.selectFallbackProjectTopic(exhaustedHistory as any, exclude);
    expect(selected).toBeNull();
  });

  it("42. Rejected candidates cannot bypass fallback quality validation", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:should-not-publish" }));
    await expect(
      coord.publish({
        platform: Platform.LINKEDIN,
        mode: PublishMode.LIVE,
        content: {
          title: "Fallback Unverified",
          fullText: "TaskFlow delivered 40% reduction in sprint planning time by replacing manual triage.",
        },
        ledger,
        fetchImpl: mock.fetchImpl,
        allowMockTransportInTest: true,
      })
    ).rejects.toThrow();
    expect(mock.getPostCalls()).toBe(0);
  });

  it("43. No suitable content returns NO_POST_TODAY cleanly", async () => {
    const { agentOrchestrator } = requireCjs(path.resolve(__dirname, "../../../agents/dist/index.js"));
    const allIds = new Set([
      "proj_real_taskflow_saas",
      "proj_real_financial_rag",
      "proj_real_mock_interview_voice",
      "proj_real_career_os_kernel",
      "proj_real_ai_code_reviewer",
      "proj_real_streamify_webrtc",
      "proj_gh_mcp_agent_tools",
      "proj_gh_shadcn_component_primitives",
    ]);
    const res = await agentOrchestrator.executeFallbackProjectPipeline(
      "test-no-post",
      [],
      false,
      PublishMode.SIMULATION,
      5,
      allIds,
      0
    );
    expect(res.status).toBe("NO_POST_TODAY");
  });

  it("44. Unit tests cannot publish live content without explicit mock transport", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator();
    const origFetch = globalThis.fetch;
    let realFetchCalls = 0;
    globalThis.fetch = (async () => {
      realFetchCalls++;
      return jsonResponse(201, { id: "urn:li:share:real" });
    }) as any;

    try {
      const res = await coord.publish({
        platform: Platform.LINKEDIN,
        mode: PublishMode.AUTO,
        scheduleSlot: "Asia/Kolkata:2027-01-05:daily",
        content: {
          title: "Unit Isolation Check",
          fullText: "Ensuring unit test execution cannot trigger real network publishing.",
        },
        ledger,
      });
      expect(res.mode).toBe("SIMULATION");
      expect(realFetchCalls).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("45. Integration tests cannot send real notifications during isolated coordinator tests", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: "urn:li:share:45001" }, { "x-restli-id": "urn:li:share:45001" }));

    const res = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2027-01-06:daily",
      content: { title: "No Live Notifs", fullText: "Recording notification intent in durable outbox without sending live Telegram alerts." },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });
    expect(res.success).toBe(true);
    const outbox = await ledger.listOutboxEvents();
    expect(outbox.length).toBeGreaterThanOrEqual(2);
    expect(mock.getCalls().every((c) => !c.url.includes("api.telegram.org") && !c.url.includes("resend.com"))).toBe(true);
  });

  it("46. Secrets (tokens, Bearer headers, DSN passwords) are redacted from logs", () => {
    process.env.LINKEDIN_ACCESS_TOKEN = "AQTestSecretLinkedInToken987654321";
    const line = formatStructuredLog({
      correlationId: "corr-46",
      stage: "AUTH",
      status: "FAILED",
      message: `Failed with Authorization: Bearer AQTestSecretLinkedInToken987654321 and postgresql://admin:SuperPass99@db.example.com:5432/prod`,
    });
    expect(line).not.toContain("AQTestSecretLinkedInToken987654321");
    expect(line).not.toContain("SuperPass99");
    expect(redactSecrets(line)).toContain("[REDACTED");
  });

  it("47. History records survive concurrent updates cleanly without silent drops", async () => {
    const dir = createTempDir("brandos-hist-");
    tempDirs.push(dir);
    const historyFile = path.join(dir, "post_history.json");
    fs.writeFileSync(historyFile, "[]", "utf-8");

    const t1 = new PostHistoryTracker({ historyFilePath: historyFile });
    const t2 = new PostHistoryTracker({ historyFilePath: historyFile });

    t1.addPublishedPost({
      id: "urn:li:share:470001",
      title: "Shared Title",
      fullText: "First historical post receipt sharing a date and title.",
      publishedAt: "2026-12-10T10:00:00.000Z",
    });
    t2.addPublishedPost({
      id: "urn:li:share:470002",
      title: "Shared Title",
      fullText: "Second duplicate external ID receipt preserved rather than silently discarded.",
      publishedAt: "2026-12-10T10:05:00.000Z",
    });

    const reloaded = new PostHistoryTracker({ historyFilePath: historyFile }).getHistory();
    expect(reloaded.map((r) => r.id).sort()).toEqual(["urn:li:share:470001", "urn:li:share:470002"]);
  });

  it("48. Missing or corrupted history fails safely without overwriting disk", () => {
    const dir = createTempDir("brandos-corrupt-");
    tempDirs.push(dir);
    const corruptPath = path.join(dir, "post_history.json");
    fs.writeFileSync(corruptPath, "{ not-valid-json", "utf-8");

    const tracker = new PostHistoryTracker({ historyFilePath: corruptPath });
    expect(tracker.hasCorruptedHistory()).toBe(true);
    expect(tracker.getHistory()).toEqual([]);
    expect(() =>
      tracker.addPublishedPost({ title: "Blocked", fullText: "Should refuse write over corrupt history." })
    ).toThrow(/corrupted/i);
    expect(fs.readFileSync(corruptPath, "utf-8")).toBe("{ not-valid-json");
  });

  it("49. Different accounts remain independently scoped in durable ledger", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() => jsonResponse(201, { id: `urn:li:share:${Date.now()}` }, { "x-restli-id": `urn:li:share:${Date.now()}` }));

    const text = "Account isolation lets independent LinkedIn accounts publish without blocking each other.";
    const resA = await coord.publish({
      platform: Platform.LINKEDIN,
      accountId: "urn:li:person:accountA",
      scheduleSlot: "Asia/Kolkata:2027-01-10:daily",
      mode: PublishMode.LIVE,
      content: { title: "Acct A", fullText: text },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });
    const resB = await coord.publish({
      platform: Platform.LINKEDIN,
      accountId: "urn:li:person:accountB",
      scheduleSlot: "Asia/Kolkata:2027-01-10:daily",
      mode: PublishMode.LIVE,
      content: { title: "Acct B", fullText: text },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    expect(resA.success).toBe(true);
    expect(resB.success).toBe(true);
    expect(mock.getPostCalls()).toBe(2);
  });

  it("50. Existing valid publication flow succeeds cleanly end-to-end", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() =>
      jsonResponse(201, { id: "urn:li:share:50001" }, { "x-restli-id": "urn:li:share:50001" })
    );

    const validPost =
      "Isolating webhook processing into BullMQ workers in TaskFlow kept API request latency steady while preserving retry receipts per tenant.";

    const res = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2027-01-12:daily",
      content: {
        title: "TaskFlow BullMQ Isolation",
        fullText: validPost,
        firstComment: "Source code: https://github.com/dineshkumar-mb/taskflow-frontend",
      },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
      notificationDispatcher: async () => ({ emailOk: true, telegramOk: true }),
    });

    expect(res.success).toBe(true);
    expect(res.state).toBe(PublicationState.PUBLISHED);
    expect(res.aggregateOutcome).toBe("PUBLISHED");
    expect(res.externalId).toBe("urn:li:share:50001");
    expect(res.url).toBe("https://www.linkedin.com/feed/update/urn:li:share:50001");
    expect(res.subStatuses.linkedin).toBe("PUBLISHED");
    expect(res.subStatuses.commentProcessing).toBe("SUCCESS");
    expect(res.subStatuses.emailNotification).toBe("SUCCESS");
    expect(res.subStatuses.telegramNotification).toBe("SUCCESS");
  });

  it("51. Distributed reservation outage fails closed before making any HTTP POST", async () => {
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() =>
      jsonResponse(201, { id: "urn:li:share:51001" }, { "x-restli-id": "urn:li:share:51001" })
    );

    const brokenLedger = newTempLedger();
    brokenLedger.reservePublication = async () => {
      const err: any = new Error("PostgreSQL connection refused on port 5432");
      err.code = "RESERVATION_STORAGE_UNAVAILABLE";
      throw err;
    };

    await expect(
      coord.publish({
        platform: Platform.LINKEDIN,
        mode: PublishMode.LIVE,
        scheduleSlot: "Asia/Kolkata:2027-01-13:daily",
        content: {
          title: "DB Outage Test",
          fullText: "When PostgreSQL reservation storage fails, coordinator must abort before sending any POST.",
        },
        ledger: brokenLedger,
        fetchImpl: mock.fetchImpl,
        allowMockTransportInTest: true,
      })
    ).rejects.toThrow();

    expect(mock.getPostCalls()).toBe(0);
  });

  it("52. Production LIVE execution rejects local file-based ledger and aborts before external HTTP POST", async () => {
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() =>
      jsonResponse(201, { id: "urn:li:share:52001" }, { "x-restli-id": "urn:li:share:52001" })
    );

    const fileLedger = newTempLedger() as any;
    fileLedger.getStorageMode = () => "file";

    const savedVitest = process.env.VITEST;
    const savedNodeEnv = process.env.NODE_ENV;
    delete process.env.VITEST;
    process.env.NODE_ENV = "production";

    try {
      await expect(
        coord.publish({
          platform: Platform.LINKEDIN,
          mode: PublishMode.LIVE,
          scheduleSlot: "Asia/Kolkata:2027-01-14:daily",
          content: {
            title: "File Ledger Rejected In Live Prod",
            fullText: "Live production mode must fail closed if only a local file ledger is supplied.",
          },
          ledger: fileLedger,
          fetchImpl: mock.fetchImpl,
        })
      ).rejects.toMatchObject({ code: "RESERVATION_STORAGE_UNAVAILABLE" });
    } finally {
      if (savedVitest !== undefined) process.env.VITEST = savedVitest;
      process.env.NODE_ENV = savedNodeEnv;
    }

    expect(mock.getPostCalls()).toBe(0);
  });

  it("53. TEST 6: Missing production DATABASE_URL terminates safely before external HTTP POST", async () => {
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() =>
      jsonResponse(201, { id: "urn:li:share:53001" }, { "x-restli-id": "urn:li:share:53001" })
    );

    const savedVitest = process.env.VITEST;
    const savedNodeEnv = process.env.NODE_ENV;
    const savedDbUrl = process.env.DATABASE_URL;
    delete process.env.VITEST;
    delete process.env.DATABASE_URL;
    process.env.NODE_ENV = "production";

    try {
      await expect(
        coord.publish({
          platform: Platform.LINKEDIN,
          mode: PublishMode.LIVE,
          scheduleSlot: "Asia/Kolkata:2027-01-15:daily",
          content: {
            title: "Missing DATABASE_URL",
            fullText: "Production LIVE mode must fail closed when DATABASE_URL is absent.",
          },
          fetchImpl: mock.fetchImpl,
        })
      ).rejects.toMatchObject({ code: "RESERVATION_STORAGE_UNAVAILABLE" });
    } finally {
      if (savedVitest !== undefined) process.env.VITEST = savedVitest;
      if (savedDbUrl !== undefined) process.env.DATABASE_URL = savedDbUrl;
      process.env.NODE_ENV = savedNodeEnv;
    }

    expect(mock.getPostCalls()).toBe(0);
  });

  it("54. TEST 1/3 Coordinator: Stale worker ownership loss before markSubmitting aborts without HTTP POST or overwriting winner", async () => {
    const dir = createTempDir("brandos-stale-coord-");
    tempDirs.push(dir);
    const ledgerPath = path.join(dir, "ledger.json");
    const ledger = new FilePublicationLedger(ledgerPath);
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });

    // Worker A reserves slot directly with short 35ms lease, then pauses before markSubmitting
    const text = "Fencing token validation stops stale Worker A after Worker B reclaims expired lease.";
    const fp = computeContentFingerprints(text);
    const resA = await ledger.reservePublication({
      platform: Platform.LINKEDIN,
      accountId: "urn:li:person:testUserA",
      scheduleSlot: "Asia/Kolkata:2027-01-16:daily",
      publicationDate: "2027-01-16",
      workerId: "worker-A",
      originalContentHash: fp.exactContentHash,
      normalizedContentHash: fp.normalizedContentHash,
      semanticFingerprint: fp.semanticFingerprint,
      leaseMs: 35,
    });
    expect(resA.acquired).toBe(true);

    // Pause > 35ms so Worker A's lease expires cleanly
    await new Promise((r) => setTimeout(r, 55));

    // Worker B reclaims the expired reservation and publishes legitimately via coordinator
    let totalExternalPosts = 0;
    const mockB = createMockFetch((url, init) => {
      if ((init?.method || "GET").toUpperCase() === "POST" && url.includes("/v2/ugcPosts")) {
        totalExternalPosts++;
        return jsonResponse(201, { id: "urn:li:share:winner_b_54" }, { "x-restli-id": "urn:li:share:winner_b_54" });
      }
      return jsonResponse(200, {});
    });

    const pubB = await coord.publish({
      platform: Platform.LINKEDIN,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2027-01-16:daily",
      executionId: "worker-B",
      content: { title: "Winner B", fullText: text },
      ledger,
      fetchImpl: mockB.fetchImpl,
      allowMockTransportInTest: true,
    });
    expect(pubB.success).toBe(true);
    expect(pubB.externalId).toBe("urn:li:share:winner_b_54");

    // Stale Worker A wakes up and attempts markSubmitting -> MUST fail with LEASE_OWNERSHIP_LOST, 0 external calls
    await expect(ledger.markSubmitting(resA.record.publicationId, resA.ownership!)).rejects.toMatchObject({
      code: "LEASE_OWNERSHIP_LOST",
    });
    // Stale Worker A exception -> markFailed MUST NOT overwrite Worker B's PUBLISHED state
    await expect(
      ledger.markFailed(resA.record.publicationId, {
        retryable: true,
        reason: "Stale Worker A exception",
        ownership: resA.ownership!,
      })
    ).rejects.toMatchObject({ code: "LEASE_OWNERSHIP_LOST" });

    const finalRows = await ledger.listRecords(10);
    const saved = finalRows.find((r) => r.publicationId === resA.record.publicationId);
    expect(totalExternalPosts).toBe(1);
    expect(saved?.publicationStatus).toBe("PUBLISHED");
    expect(saved?.externalPostId).toBe("urn:li:share:winner_b_54");
    expect(saved?.fencingVersion).toBe(2);
  });

  it("55. TEST 7 Coordinator: Database failure inside markSubmitting fails closed with 0 external POST calls", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5] });
    const mock = createMockFetch(() =>
      jsonResponse(201, { id: "urn:li:share:55001" }, { "x-restli-id": "urn:li:share:55001" })
    );

    const outageLedger = {
      ...ledger,
      reservePublication: ledger.reservePublication.bind(ledger),
      markSubmitting: async () => {
        const err: any = new Error("PostgreSQL connection dropped during markSubmitting");
        err.code = "RESERVATION_STORAGE_UNAVAILABLE";
        throw err;
      },
      markPublished: ledger.markPublished.bind(ledger),
      markReconciliationRequired: ledger.markReconciliationRequired.bind(ledger),
      markFailed: ledger.markFailed.bind(ledger),
      enqueueOutboxEvent: ledger.enqueueOutboxEvent.bind(ledger),
      markOutboxResult: ledger.markOutboxResult.bind(ledger),
      listRecords: ledger.listRecords.bind(ledger),
      listOutboxEvents: ledger.listOutboxEvents.bind(ledger),
      hasPublishedNormalizedHash: ledger.hasPublishedNormalizedHash.bind(ledger),
    };

    await expect(
      coord.publish({
        platform: Platform.LINKEDIN,
        mode: PublishMode.LIVE,
        scheduleSlot: "Asia/Kolkata:2027-01-17:daily",
        content: {
          title: "MarkSubmitting Outage",
          fullText: "Mid-flight database outage before external submission aborts without posting.",
        },
        ledger: outageLedger as any,
        fetchImpl: mock.fetchImpl,
        allowMockTransportInTest: true,
      })
    ).rejects.toMatchObject({ code: "RESERVATION_STORAGE_UNAVAILABLE" });

    expect(mock.getPostCalls()).toBe(0);
  });

  it("56. TEST 11: Ambiguous HTTP 503 on Medium never triggers blind second POST", async () => {
    const ledger = newTempLedger();
    const coord = new PublicationCoordinator({ retryDelayMs: [5, 10] });
    process.env.MEDIUM_INTEGRATION_TOKEN = "mock-medium-token";
    let mediumPosts = 0;

    const mock = createMockFetch((url, init) => {
      if (url.includes("/v1/me")) {
        return jsonResponse(200, { data: { id: "med_user_1" } });
      }
      if ((init?.method || "GET").toUpperCase() === "POST" && url.includes("api.medium.com")) {
        mediumPosts++;
        return jsonResponse(503, { error: "Upstream gateway timeout" });
      }
      return jsonResponse(200, {});
    });

    const res = await coord.publish({
      platform: Platform.MEDIUM,
      mode: PublishMode.LIVE,
      scheduleSlot: "Asia/Kolkata:2027-01-18:daily",
      content: {
        title: "Medium 5xx Safety",
        fullMarkdown: "Medium gateway 5xx errors must quarantine into reconciliation without blind retries.",
      },
      ledger,
      fetchImpl: mock.fetchImpl,
      allowMockTransportInTest: true,
    });

    expect(res.success).toBe(false);
    expect(res.state).toBe(PublicationState.RECONCILIATION_REQUIRED);
    expect(mediumPosts).toBe(1);
  });
});
