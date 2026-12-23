import "dotenv/config";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { agentOrchestrator, PostHistoryDeduplicationAgent, skillEvidenceRegistry } from "../packages/agents/src/index";
import { postHistoryTracker } from "../packages/analytics/src/index";
import { publisherService, setGlobalPublicationLedger } from "../packages/publisher/src/index";
import {
  Platform,
  getLocalDateInTimezone,
  redactSecrets,
} from "../packages/shared/src/index";
import { notificationService, automationTracker } from "../packages/shared/src/notification-service";

import { preflightService } from "../packages/preflight/src/index";
import { prisma, publicationLedgerStore } from "../packages/database/src/index";
setGlobalPublicationLedger(publicationLedgerStore as any);
const { acquirePublishClaim, claimPath } = require("./publish-claim.cjs");
const { formatGithubOutput } = require("./github-output.cjs");
let claimAttempted = false;
let publishStarted = false;
let linkedInConfirmed = false;

export enum PublishMode {
  LIVE = "LIVE",
  SIMULATION = "SIMULATION",
  AUTO = "AUTO",
}

// ==========================================
// STRUCTURED LOGGER & UTILS
// ==========================================

function logStructured(level: "INFO" | "WARN" | "ERROR", step: string, message: string, meta: Record<string, any> = {}) {
  const payload = {
    workflow: "daily-automated-post",
    timestamp: new Date().toISOString(),
    level,
    step,
    message: redactSecrets(message),
    ...meta,
  };
  console.log(redactSecrets(JSON.stringify(payload)));
}

function writeGitHubStepSummary(summaryMarkdown: string) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    try {
      fs.appendFileSync(summaryPath, summaryMarkdown + "\n\n");
    } catch (err: any) {
      console.warn("[GitHub Summary] Failed to write step summary:", err.message);
    }
  }
}

function writeGitHubOutput(key: string, value: string) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    try {
      fs.appendFileSync(outputPath, formatGithubOutput(key, value));
    } catch (err: any) {
      console.warn("[GitHub Output] Failed to write output:", err.message);
    }
  }
}

function saveToDeadLetterQueue(payload: any, errorReason: string) {
  try {
    const dlqDir = path.join(__dirname, "dead_letter_queue");
    if (!fs.existsSync(dlqDir)) {
      fs.mkdirSync(dlqDir, { recursive: true });
    }
    const fileName = `failed_post_${Date.now()}.json`;
    const filePath = path.join(dlqDir, fileName);
    fs.writeFileSync(filePath, JSON.stringify({ errorReason, payload, timestamp: new Date().toISOString() }, null, 2));
    logStructured("WARN", "dead_letter_queue", `Failed post payload saved to DLQ: ${filePath}`);
  } catch (err: any) {
    logStructured("ERROR", "dead_letter_queue", `Failed to save DLQ payload: ${err.message}`);
  }
}

// ==========================================
// IDEMPOTENCY CHECK
// ==========================================

function checkIdempotency(postText: string, topicTitle?: string): { isDuplicate: boolean; reason?: string; hash: string; dateKey: string } {
  const dateKey = getLocalDateInTimezone(new Date(), process.env.CONTENT_TIMEZONE || "Asia/Kolkata");
  const normText = (postText || "").trim();
  const hash = crypto.createHash("sha256").update(normText).digest("hex").substring(0, 16);
  const cacheDir = path.join(__dirname, ".state");
  const cacheFile = path.join(cacheDir, `published_${dateKey}.json`);

  if (fs.existsSync(cacheFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(cacheFile, "utf-8"));
      if ((normText && data.hash === hash) || data.publishedToday) {
        return { isDuplicate: true, reason: `Published state cache already exists for ${dateKey}`, hash, dateKey };
      }
    } catch {
      // Ignore cache parse errors
    }
  }

  if (process.env.GITHUB_ACTIONS === "true" && process.env.PUBLISH_MODE === "LIVE" &&
      fs.existsSync(path.resolve(__dirname, "..", claimPath(dateKey)))) {
    return { isDuplicate: true, reason: `Publishing already claimed for ${dateKey}. Check the earlier run and LinkedIn before retrying.`, hash, dateKey };
  }

  // Persistent Git-backed history guard (prevents duplicates across stateless CI runners)
  const history = postHistoryTracker.getHistory();
  const publishedTodayRecord = history.find(
    (h) => h.platform === Platform.LINKEDIN && h.publishedAt && getLocalDateInTimezone(new Date(h.publishedAt), process.env.CONTENT_TIMEZONE || "Asia/Kolkata") === dateKey
  );
  if (publishedTodayRecord) {
    return {
      isDuplicate: true,
      reason: `post_history.json already contains a LinkedIn post published on ${dateKey} ("${publishedTodayRecord.title}")`,
      hash,
      dateKey,
    };
  }

  if (normText.length > 40 || topicTitle) {
    const normTitle = (topicTitle || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const nowMs = Date.now();
    const recentDup = history.find((h) => {
      const ageDays = h.publishedAt ? (nowMs - new Date(h.publishedAt).getTime()) / (1000 * 60 * 60 * 24) : 999;
      if (ageDays > 14) return false;
      const pastNormTitle = (h.title || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (normTitle && pastNormTitle === normTitle) return true;
      if (normText.length > 40 && (h.fullText || "").trim() === normText) return true;
      return false;
    });
    if (recentDup) {
      return {
        isDuplicate: true,
        reason: `Identical post/title already published within 14 days ("${recentDup.title}")`,
        hash,
        dateKey,
      };
    }
  }

  return { isDuplicate: false, hash, dateKey };
}

function recordPublishedState(dateKey: string, hash: string, externalId: string): boolean {
  try {
    const cacheDir = path.join(__dirname, ".state");
    if (!fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true });
    }
    const cacheFile = path.join(cacheDir, `published_${dateKey}.json`);
    fs.writeFileSync(
      cacheFile,
      JSON.stringify({ dateKey, hash, externalId, publishedToday: true, timestamp: new Date().toISOString() }, null, 2)
    );
    return true;
  } catch (err: any) {
    logStructured("WARN", "idempotency", `Failed to record published state: ${err.message}`);
    return false;
  }
}

// ==========================================
// MAIN PIPELINE RUNNER
// ==========================================

async function main() {
  const startTime = Date.now();
  console.log("==========================================================");
  console.log(" 🚀 STARTING PERSONAL BRAND OS AUTOMATED SWARM PIPELINE  ");
  console.log("==========================================================");
  console.log(`Pipeline started at: ${new Date().toISOString()}`);

  // Generate Correlation pipelineId
  const pipelineId = crypto.randomUUID();
  console.log(`[Pipeline ID: ${pipelineId}] Correlation ID successfully generated.`);
  writeGitHubOutput("pipeline_id", pipelineId);

  // Parse CLI flags
  const isDryRun = process.argv.includes("--dry-run");
  const cliModeArg = process.argv.find((a) => a.startsWith("--mode="))?.split("=")[1]?.toUpperCase();

  let mode: PublishMode;
  if (isDryRun) {
    mode = PublishMode.SIMULATION;
  } else if (cliModeArg === "LIVE" || cliModeArg === "SIMULATION" || cliModeArg === "AUTO") {
    mode = cliModeArg as PublishMode;
  } else {
    const envMode = process.env.PUBLISH_MODE?.toUpperCase();
    mode = envMode === "LIVE" ? PublishMode.LIVE : envMode === "SIMULATION" ? PublishMode.SIMULATION : PublishMode.AUTO;
  }
  process.env.PUBLISH_MODE = mode;

  logStructured("INFO", "init", `Execution configured with Mode: [${mode}] | Dry-Run: ${isDryRun}`, { pipelineId });

  if (process.env.FORCE_FAIL === "true") {
    throw new Error("Simulated Controlled Failure for Slack notification verification");
  }

  // Stage 1: Reusable Preflight Checks (database, redis, filesystem, platforms)
  logStructured("INFO", "preflight", "Running comprehensive preflight health checks...", { pipelineId });
  try {
    await preflightService.run();
    logStructured("INFO", "preflight", "Preflight checks passed successfully ✅", { pipelineId });
  } catch (err: any) {
    logStructured("ERROR", "preflight", `Critical Preflight Checks Failed: ${err.message}`, { pipelineId });
    writeGitHubStepSummary(`### ❌ Preflight Checks Failed\n\n${err.message}`);
    throw err;
  }

  // Determine trigger source
  const triggerSource = process.env.GITHUB_ACTIONS ? "GITHUB_ACTIONS" : "MANUAL";

  // Create PipelineExecution DB record
  let executionRecord: any = null;
  try {
    executionRecord = await prisma.pipelineExecution.create({
      data: {
        id: pipelineId,
        triggerSource,
        publishMode: mode,
        status: "RUNNING",
      }
    });
  } catch (dbErr: any) {
    console.warn(`[Observability] Failed to create PipelineExecution record: ${dbErr.message}`);
  }

  // Stage 1b: Pre-Flight Daily Idempotency Guard (force-run never bypasses duplicate/reconciliation safety!)
  const isForceRun = process.argv.includes("--force");
  if (!isDryRun) {
    const preCheck = checkIdempotency("");
    if (preCheck.isDuplicate && !isForceRun) {
      const skipMsg = preCheck.reason || `Post already published today (${preCheck.dateKey}). Skipping duplicate run.`;
      logStructured("WARN", "idempotency", skipMsg, { pipelineId });
      writeGitHubStepSummary(`## ⏭️ Pipeline Skipped (Already Published Today)\n\n${skipMsg}`);
      if (executionRecord) {
        await prisma.pipelineExecution.update({
          where: { id: pipelineId },
          data: { status: "SKIPPED", error: skipMsg }
        }).catch(() => {});
      }
      process.exit(0);
    }
    const pendingReconciliation = (await publicationLedgerStore.listRecords(30)).find(
      (r) =>
        r.platform === Platform.LINKEDIN &&
        (r.publicationStatus === "RECONCILIATION_REQUIRED" || r.publicationStatus === "UNKNOWN_OUTCOME")
    );
    if (pendingReconciliation) {
      const recMsg = `Halted because previous publication (${pendingReconciliation.publicationId}) requires reconciliation (${pendingReconciliation.publicationStatus}).`;
      logStructured("WARN", "reconciliation_guard", recMsg, { pipelineId });
      writeGitHubStepSummary(`## ⚠️ Pipeline Halted (Reconciliation Required)\n\n${recMsg}`);
      process.exit(43);
    }
  }

  // Stage 2: Swarm Execution (Agent Generation & Quality Evaluation with Smoke Tests)
  logStructured("INFO", "swarm", "Executing Multi-Agent Swarm (Trend, Research, FactCheck, Writing, Quality Review)...", { pipelineId });
  
  let swarmResult;
  try {
    swarmResult = await agentOrchestrator.executePipeline({
      autoPublish: false,
      pipelineId,
      publishMode: mode as any,
    });

    if (swarmResult.status === "NO_POST_TODAY") {
      const reason = swarmResult.reason || "Safe exit triggered (NO_POST_TODAY policy)";
      logStructured("WARN", "no_post_today", `Safe exit triggered: ${reason}`, { pipelineId });

      writeGitHubStepSummary(
        `## ℹ️ Pipeline Completed (NO_POST_TODAY Policy)\n\n${reason}\n\n- **Topic**: ${swarmResult.topic?.title || "N/A"}\n- **Candidates Evaluated**: ${swarmResult.candidatesEvaluated || 0}`
      );

      if (executionRecord) {
        await prisma.pipelineExecution.update({
          where: { id: pipelineId },
          data: { status: "SKIPPED", error: reason }
        }).catch(() => {});
      }

      writeGitHubOutput("status", "no_post_today");
      writeGitHubOutput("published", "false");
      writeGitHubOutput("topic", swarmResult.topic?.title || "N/A");
      writeGitHubOutput("reason", reason);

      automationTracker.recordRun({
        pipelineId,
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - startTime,
        status: "NO_POST_TODAY",
        candidatesEvaluated: swarmResult.candidatesEvaluated,
        rejectionReasons: swarmResult.missingSignals,
      });

      await notificationService.sendAutomationNotification({
        title: "Daily Swarm Pipeline Executed (Safe Exit)",
        status: "NO_POST_TODAY",
        pipelineId,
        message: `Evaluated ${swarmResult.candidatesEvaluated || 0} candidates. Safe exit policy triggered: ${reason}`,
        candidatesEvaluated: swarmResult.candidatesEvaluated,
        rejectionReasons: swarmResult.missingSignals,
        durationSeconds: Math.round((Date.now() - startTime) / 1000),
      });

      console.log(`\n==========================================================`);
      console.log(` ⏭️ PIPELINE COMPLETED (NO_POST_TODAY SAFE EXIT)         `);
      console.log(`==========================================================`);
      process.exit(0);
    }

    
    // Update State: QUALITY_PASSED with Replay data
    if (executionRecord) {
      executionRecord = await prisma.pipelineExecution.update({
        where: { id: pipelineId },
        data: {
          status: "QUALITY_PASSED",
          promptPayload: JSON.parse(JSON.stringify({
            topic: swarmResult.topic,
          })),
          generatedContent: JSON.parse(JSON.stringify({
            linkedInPost: swarmResult.linkedInPost,
            devToArticle: swarmResult.devToArticle,
          })),
        }
      }).catch(() => executionRecord);
    }
  } catch (swarmErr: any) {
    if (executionRecord) {
      await prisma.pipelineExecution.update({
        where: { id: pipelineId },
        data: { status: "FAILED", error: `Swarm execution failed: ${swarmErr.message}` }
      }).catch(() => {});
    }
    throw swarmErr;
  }

  logStructured("INFO", "trend_discovery", `Primary Topic: "${swarmResult.topic?.title}" (Score: ${swarmResult.topic?.score})`, { pipelineId });
  if (swarmResult.factCheck) {
    logStructured("INFO", "fact_verification", `Fact Check Score: ${swarmResult.factCheck.confidenceScore}% (Passed: ${swarmResult.factCheck.factCheckPassed})`, { pipelineId });
  }
  if (swarmResult.review) {
    logStructured("INFO", "quality_review", `Quality Gate Score: ${swarmResult.review.overallScore}/100 (Passed: ${swarmResult.review.passedThreshold})`, { pipelineId });
  } else if (swarmResult.qualityGateResult) {
    logStructured("INFO", "quality_review", `Quality Gate Score: ${swarmResult.qualityGateResult.overallContentQualityScore}/100 (Passed: ${swarmResult.qualityGateResult.passed})`, { pipelineId });
  }

  console.log("\n----------------------------------------------------------");
  console.log(" 📄 GENERATED TRENDING LINKEDIN POST PAYLOAD              ");
  console.log("----------------------------------------------------------");
  if (swarmResult.linkedInPost) {
    console.log(`Title: ${swarmResult.linkedInPost.title}`);
    console.log(`Hook: ${swarmResult.linkedInPost.hook}`);
    console.log(`\nFull Text:\n${swarmResult.linkedInPost.fullText}`);
    if (swarmResult.firstComment) {
      console.log(`\n💬 Strategic First-Comment (LinkedIn Skill Engagement):\n${swarmResult.firstComment}`);
    }
  }
  console.log("----------------------------------------------------------");
  console.log("----------------------------------------------------------");

  // Stage 3: Idempotency & Content Deduplication Check (force-run never bypasses content dedup!)
  const idempotency = checkIdempotency(swarmResult.linkedInPost.fullText, swarmResult.topic?.title);
  if (!isDryRun && idempotency.isDuplicate) {
    const skipMsg = idempotency.reason || `Post already published today (${idempotency.dateKey}) with hash [${idempotency.hash}]. Skipping duplicate publication to protect feed.`;
    logStructured("WARN", "idempotency", skipMsg, { pipelineId });

    writeGitHubStepSummary(
      `## ⚠️ Pipeline Skipped (Idempotency Guard)\n\n${skipMsg}\n\n- **Topic**: ${swarmResult.topic.title}\n- **Quality Score**: ${swarmResult.review.overallScore}/100`
    );

    if (executionRecord) {
      await prisma.pipelineExecution.update({
        where: { id: pipelineId },
        data: { status: "FAILED", error: "Skipped via idempotency guard (duplicate detected)" }
      }).catch(() => {});
    }

    console.log(`\n==========================================================`);
    console.log(` ⏭️ PIPELINE COMPLETED (SKIPPED DUPLICATE PUBLISH)       `);
    console.log(`==========================================================`);
    process.exit(0);
  }

  // Stage 3b: Post History Deduplication Audit (Enforces 14-day topic/repo cooldown & 30% similarity limit)
  const history = postHistoryTracker.getHistory();
  const postDeduplicationAgent = new PostHistoryDeduplicationAgent(history);
  let dedupResult = postDeduplicationAgent.evaluatePostDeduplication(
    swarmResult.topic,
    swarmResult.linkedInPost,
    swarmResult.devToArticle,
    pipelineId
  );

  if (!dedupResult.data.passed) {
    const initialDedupMsg = `Post Deduplication Guard Rejected Primary Topic ("${swarmResult.topic?.title || "N/A"}"): ${dedupResult.data.rejectionReasons.join("; ")}`;
    logStructured("WARN", "deduplication", `${initialDedupMsg} Triggering Active Project Fallback...`, { pipelineId });

    const fallbackSwarm = await agentOrchestrator.executeFallbackProjectPipeline(
      pipelineId,
      history,
      false,
      mode as any,
      swarmResult.executionTrace?.candidatesCollected || 24
    );

    if (fallbackSwarm.status === "POST_READY" && fallbackSwarm.linkedInPost && fallbackSwarm.topic) {
      const fallbackDedup = postDeduplicationAgent.evaluatePostDeduplication(
        fallbackSwarm.topic,
        fallbackSwarm.linkedInPost,
        fallbackSwarm.devToArticle,
        pipelineId
      );
      if (fallbackDedup.data.passed) {
        swarmResult = fallbackSwarm;
        dedupResult = fallbackDedup;
        logStructured("INFO", "deduplication", `Switched cleanly to unblocked portfolio project: "${swarmResult.topic.title}"`, { pipelineId });
      } else {
        dedupResult = fallbackDedup;
      }
    }
  }

  if (!dedupResult.data.passed) {
    const dedupMsg = `Post Deduplication Guard Rejected Publication to prevent repeated content: ${dedupResult.data.rejectionReasons.join("; ")}`;
    logStructured("WARN", "deduplication", dedupMsg, { pipelineId });
    writeGitHubStepSummary(`## ⚠️ Pipeline Skipped (Deduplication Guard)\n\n${dedupMsg}\n\n- **Topic**: ${swarmResult.topic?.title || "N/A"}\n- **Matching Past Post**: ${dedupResult.data.matchingPostTitle || "N/A"}`);
    if (executionRecord) {
      await prisma.pipelineExecution.update({
        where: { id: pipelineId },
        data: { status: "SKIPPED", error: dedupMsg }
      }).catch(() => {});
    }
    console.log(`\n==========================================================`);
    console.log(` ⏭️ PIPELINE COMPLETED (SKIPPED DUPLICATE TOPIC/POST)    `);
    console.log(`==========================================================`);
    process.exit(0);
  }

  // Stage 3c: Confidential Project Guard (never publish blocked internal project names/URLs)
  const confidentialCheckText = `${swarmResult.topic?.title || ""} ${swarmResult.linkedInPost?.fullText || ""} ${swarmResult.firstComment || ""}`;
  if (/\b(innoide|innotrat)\b/i.test(confidentialCheckText)) {
    const blockedMsg = "Confidential Project Guard blocked publication because draft referenced restricted project (InnoIDE / Innotrat).";
    logStructured("ERROR", "confidential_guard", blockedMsg, { pipelineId });
    writeGitHubStepSummary(`## 🛑 Pipeline Blocked (Confidential Project Guard)\n\n${blockedMsg}`);
    process.exit(1);
  }

  // Stage 4: Publish to LinkedIn Platform (Primary Target - Failures are Fatal)
  logStructured("INFO", "publisher", `Dispatching post to LinkedIn Publisher in [${mode}] mode...`, { pipelineId });

  if (mode === PublishMode.LIVE && process.env.GITHUB_ACTIONS === "true") {
    const currentLocalDate = getLocalDateInTimezone(new Date(), process.env.CONTENT_TIMEZONE || "Asia/Kolkata");
    if (idempotency.dateKey !== currentLocalDate) {
      throw new Error("Schedule date changed during generation; a fresh run is required.");
    }
    claimAttempted = true;
    acquirePublishClaim({ cwd: path.resolve(__dirname, ".."), day: idempotency.dateKey, pipelineId });
  }

  let publishResult;
  try {
    if (executionRecord) {
      executionRecord = await prisma.pipelineExecution.update({
        where: { id: pipelineId },
        data: { status: "PUBLISHING" }
      }).catch(() => executionRecord);
    }

    publishStarted = mode !== PublishMode.SIMULATION;
    publishResult = await publisherService.publish(Platform.LINKEDIN, swarmResult.linkedInPost, {
      mode: mode as any,
      pipelineId,
      forceRun: isForceRun,
      ledger: publicationLedgerStore as any,
    });

    if (publishResult.state === "SKIPPED_DUPLICATE" || publishResult.state === "SKIPPED_ALREADY_PUBLISHED") {
      logStructured("WARN", "publisher_guard", publishResult.reason || "Skipped duplicate/already-published slot.", { pipelineId });
      writeGitHubStepSummary(`## ⏭️ Publication Skipped Safely (${publishResult.state})\n\n${publishResult.reason || "Protected by durable publication ledger."}`);
      process.exit(0);
    }

    if (publishResult.state === "RECONCILIATION_REQUIRED" || publishResult.state === "UNKNOWN_OUTCOME") {
      logStructured("ERROR", "publisher_reconcile", publishResult.reason || "Ambiguous outcome; reconciliation required.", { pipelineId });
      writeGitHubStepSummary(`## ⚠️ LinkedIn Outcome Uncertain (${publishResult.state})\n\n${publishResult.reason || "Verify activity manually before retrying."}`);
      writeGitHubOutput("publish_attempted", "true");
      process.exit(43);
    }

    // Explicit Validation of LinkedIn Response
    if (!publishResult.success) {
      throw new Error(`LinkedIn API responded with failure: ${publishResult.message || publishResult.reason}`);
    }

    if (mode === PublishMode.LIVE && publishResult.mode === "SIMULATION") {
      throw new Error("Requested LIVE publishing mode but LinkedIn publisher returned SIMULATION mode.");
    }
  } catch (err: any) {
    saveToDeadLetterQueue(swarmResult.linkedInPost, err.message);
    logStructured("ERROR", "publisher", `LinkedIn Publishing failed with exception: ${err.message}`, { mode, error: err.message, pipelineId });
    writeGitHubStepSummary(
      `## ❌ LinkedIn Publishing Failed\n\n- **Error**: ${err.message}\n- **Mode**: ${mode}\n- **Topic**: ${swarmResult.topic.title}`
    );
    
    if (executionRecord) {
      await prisma.pipelineExecution.update({
        where: { id: pipelineId },
        data: { status: "FAILED", error: `LinkedIn Publishing Error: ${err.message}` }
      }).catch(() => {});
    }
    throw err; // LinkedIn failure is fatal and blocks the pipeline
  }

  // Record idempotency state on successful primary publish
  linkedInConfirmed = publishResult.mode === "LIVE";
  if (linkedInConfirmed) {
    writeGitHubOutput("published", "true");
    writeGitHubOutput("linkedin_url", publishResult.url);
    if (recordPublishedState(idempotency.dateKey, idempotency.hash, publishResult.externalId)) {
      writeGitHubOutput("receipt_path", `scratch/.state/published_${idempotency.dateKey}.json`);
    }
  }

  // Stage 4.1: Record Published Post into Permanent Post History
  try {
    if (linkedInConfirmed) postHistoryTracker.addPublishedPost({
      id: publishResult.externalId || `urn:li:share:${Date.now()}`,
      title: swarmResult.topic.title,
      platform: Platform.LINKEDIN,
      category: swarmResult.topic.category,
      framework: swarmResult.topic.framework,
      supportingTech: swarmResult.topic.supportingTech,
      keywords: swarmResult.topic.keywords,
      hook: swarmResult.linkedInPost.hook,
      fullText: swarmResult.linkedInPost.fullText,
      publishedAt: new Date().toISOString(),
    });
    const postUrn = publishResult.externalId || `urn:li:share:${Date.now()}`;
    const skillsToRecord = Array.from(new Set([
      swarmResult.topic.category,
      swarmResult.topic.framework || "",
      ...(swarmResult.topic.supportingTech || []),
      ...(swarmResult.topic.keywords || []),
    ].filter(Boolean)));
    for (const sk of skillsToRecord) {
      if (linkedInConfirmed) skillEvidenceRegistry.recordSkillDemonstration(sk, postUrn);
    }
    logStructured("INFO", "post_history", "Published post recorded into post_history.json and skill_evidence_registry.json successfully", { pipelineId });
  } catch (histErr: any) {
    logStructured("WARN", "post_history", `Failed to record in post_history.json: ${histErr.message}`);
  }

  // Stage 4b: Publish to Medium Platform (Optional Target - Warning & continue)
  let mediumPublishResult = null;
  const mediumToken = process.env.MEDIUM_INTEGRATION_TOKEN?.trim();
  if (mediumToken) {
    logStructured("INFO", "publisher", `Dispatching article to Medium Publisher in [${mode}] mode...`, { pipelineId });
    try {
      mediumPublishResult = await publisherService.publish(Platform.MEDIUM, swarmResult.devToArticle, { mode: mode as any });
      if (mediumPublishResult.success) {
        logStructured("INFO", "publisher", `Medium article published successfully!`, { url: mediumPublishResult.url, mode: mediumPublishResult.mode, pipelineId });
      } else {
        logStructured("WARN", "publisher", `Medium publishing warning: ${mediumPublishResult.message || mediumPublishResult.reason}`, { pipelineId });
      }
    } catch (mErr: any) {
      logStructured("WARN", "publisher", `Medium publishing exception: ${mErr.message}`, { pipelineId });
    }
  }

  // Stage 4c: Publish to Dev.to Platform (Optional Target - Warning & continue)
  let devtoPublishResult = null;
  const devtoApiKey = process.env.DEVTO_API_KEY?.trim();
  if (devtoApiKey || mode === PublishMode.LIVE) {
    logStructured("INFO", "publisher", `Dispatching article to Dev.to Publisher in [${mode}] mode...`, { pipelineId });
    try {
      devtoPublishResult = await publisherService.publish(Platform.DEVTO, swarmResult.devToArticle, { mode: mode as any });
      if (devtoPublishResult.success) {
        logStructured("INFO", "publisher", `Dev.to article published successfully!`, { url: devtoPublishResult.url, mode: devtoPublishResult.mode, pipelineId });
      } else {
        logStructured("WARN", "publisher", `Dev.to publishing warning: ${devtoPublishResult.message || devtoPublishResult.reason}`, { pipelineId });
      }
    } catch (dErr: any) {
      logStructured("WARN", "publisher", `Dev.to publishing exception: ${dErr.message}`, { pipelineId });
    }
  }

  const durationMs = Date.now() - startTime;
  const durationSec = (durationMs / 1000).toFixed(2);

  // Stage 5: Aggregate Cost, Token Usage & Models used from AI Gateway logs
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let costUsd = 0.0;
  let modelsUsed: string[] = [];

  try {
    const logs = await prisma.aIGatewayLog.findMany({
      where: { pipelineId },
    });
    
    logs.forEach((log: any) => {
      promptTokens += log.promptTokens;
      completionTokens += log.completionTokens;
      totalTokens += log.totalTokens;
      costUsd += log.costUsd;
      if (log.model && !modelsUsed.includes(log.model)) {
        modelsUsed.push(log.model);
      }
    });
  } catch (telemetryErr: any) {
    console.warn(`[Observability] Failed to retrieve AI Gateway logs for telemetry: ${telemetryErr.message}`);
  }

  // Persist final telemetry statistics to Database execution record
  try {
    if (executionRecord) {
      await prisma.pipelineExecution.update({
        where: { id: pipelineId },
        data: {
          status: "PUBLISHED",
          endedAt: new Date(),
          modelsUsed,
          promptTokens,
          completionTokens,
          totalTokens,
          costUsd,
          linkedinResult: publishResult ? JSON.parse(JSON.stringify(publishResult)) : null,
          mediumResult: mediumPublishResult ? JSON.parse(JSON.stringify(mediumPublishResult)) : null,
          devtoResult: devtoPublishResult ? JSON.parse(JSON.stringify(devtoPublishResult)) : null,
        }
      });
    }
  } catch (saveErr: any) {
    console.warn(`[Observability] Failed to save final pipeline execution record: ${saveErr.message}`);
  }

  // Stage 6: Structured Execution Summary & GitHub Actions Output
  logStructured("INFO", "completed", `Post published successfully!`, {
    externalId: publishResult.externalId,
    url: publishResult.url,
    mode: publishResult.mode,
    retries: publishResult.retries,
    latencyMs: publishResult.latencyMs,
    totalDurationSec: durationSec,
    pipelineId,
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
    modelsUsed,
  });

  const mediumSummaryLine = mediumPublishResult
    ? `\n| **Medium Publish** | Mode: \`${mediumPublishResult.mode}\` \\| URL: [View Medium Article](${mediumPublishResult.url}) | 🎉 ${mediumPublishResult.success ? "Published" : "Warning"} |`
    : "";

  const devtoSummaryLine = devtoPublishResult
    ? `\n| **Dev.to Publish** | Mode: \`${devtoPublishResult.mode}\` \\| URL: [View Dev.to Article](${devtoPublishResult.url}) | 🎉 ${devtoPublishResult.success ? "Published" : "Warning"} |`
    : "";

  const summaryMarkdown = `## 🚀 Daily Automated Multi-Platform Post Summary
  
| Metric | Details |
| :--- | :--- |
| **Pipeline ID** | \`${pipelineId}\` |
| **Publish Mode** | \`${publishResult.mode}\` |
| **Total Swarm Duration** | \`${durationSec}s\` |
| **Total Prompt Tokens** | \`${promptTokens}\` |
| **Total Completion Tokens** | \`${completionTokens}\` |
| **Total USD Cost** | \`$${costUsd.toFixed(5)}\` |
| **Models Activated** | \`${modelsUsed.join(", ")}\` |

| Platform Stage | Details | Status |
| :--- | :--- | :--- |
| **Preflight Checks** | API Keys & Database verified | ✅ Passed |
| **Trend Discovered** | ${swarmResult.topic.title} | 🚀 Score: ${swarmResult.topic.score} |
| **Fact Verification** | Verified Claims | ✅ Score: ${swarmResult.factCheck.confidenceScore}% |
| **Quality Gate** | Smoke Tests & Swarm Review | ✅ Score: ${swarmResult.review.overallScore}/100 |
| **LinkedIn Publish** | Mode: \`${publishResult.mode}\` \\| ID: \`${publishResult.externalId}\` | 🎉 Published |${mediumSummaryLine}${devtoSummaryLine}

- **LinkedIn Post URL**: [View LinkedIn Post](${publishResult.url})
${mediumPublishResult ? `- **Medium Article URL**: [View Medium Article](${mediumPublishResult.url})\n` : ""}${devtoPublishResult ? `- **Dev.to Article URL**: [View Dev.to Article](${devtoPublishResult.url})\n` : ""}- **Retries**: ${publishResult.retries}
- **Published At**: ${publishResult.publishedAt}`;

  writeGitHubStepSummary(summaryMarkdown);

  console.log("\n==========================================================");
  console.log(" 🎉 PIPELINE & PUBLISHING COMPLETED SUCCESSFULLY          ");
  console.log("==========================================================");
  console.log(`Pipeline ID:    ${pipelineId}`);
  console.log(`Topic:          ${swarmResult.topic.title}`);
  console.log(`Quality Score:  ${swarmResult.review.overallScore}/100`);
  console.log(`Publish Mode:   ${publishResult.mode}`);
  console.log(`Post ID:        ${publishResult.externalId}`);
  console.log(`Post URL:       ${publishResult.url}`);
  console.log(`Duration:       ${durationSec}s`);
  console.log(`Estimated Cost: $${costUsd.toFixed(5)}`);
  console.log("==========================================================");
  writeGitHubOutput("status", "success");
  writeGitHubOutput("published", String(linkedInConfirmed));
  writeGitHubOutput("topic", swarmResult.topic.title);
  writeGitHubOutput("linkedin_url", publishResult.url);

  automationTracker.recordRun({
    pipelineId,
    timestamp: new Date().toISOString(),
    durationMs,
    status: "SUCCESS",
    winnerTitle: swarmResult.topic.title,
    overallScore: swarmResult.review?.overallScore || 90,
    publishedPlatforms: ["LinkedIn"],
  });

  const isSim = publishResult.mode === "SIMULATION";
  try {
    await notificationService.sendAutomationNotification({
      title: isSim ? "Daily Swarm Pipeline Executed (Simulation Sandbox)" : "Daily Swarm Pipeline Published Successfully",
      status: "SUCCESS",
      pipelineId,
      message: isSim ? "Content swarm generated and tested post payload in Simulation Mode." : "Content swarm successfully generated, verified, and published post to LinkedIn.",
      topicTitle: swarmResult.topic.title,
      qualityScore: swarmResult.review?.overallScore || 90,
      durationSeconds: Math.round(durationMs / 1000),
      publishMode: publishResult.mode,
      postUrl: publishResult.url,
    });
  } catch (notifErr: any) {
    // Notification failures after confirmed external publish MUST NEVER fail or retry the publication!
    logStructured("WARN", "notification_warning", `PUBLISHED_WITH_NOTIFICATION_WARNING: ${notifErr?.message || "Notification error"}`, { pipelineId });
    if (publishResult.publicationId) {
      await publicationLedgerStore.updateNotificationAndSubStatuses(publishResult.publicationId, "WARNING", {
        telegramNotification: "FAILED",
      }).catch(() => {});
    }
  }

  process.exit(0);
}

main().catch(async (err) => {
  const safeErrMsg = redactSecrets(err?.message || "Unknown error");
  // Errors guaranteed to happen before any external HTTP submission.
  const isDefinitelyPreSubmit =
    err?.code === "REDIS_UNAVAILABLE" ||
    err?.code === "RESERVATION_STORAGE_UNAVAILABLE" ||
    err?.code === "MISSING_CREDENTIALS" ||
    err?.name === "MissingAccessTokenError";
  const effectivePublishAttempted = publishStarted && !isDefinitelyPreSubmit;
  logStructured("ERROR", "fatal", `Pipeline failed with error: ${safeErrMsg}`, { stack: redactSecrets(err?.stack || ""), failureCode: err?.code === "REDIS_UNAVAILABLE" ? "REDIS_UNAVAILABLE" : err?.code === "RESERVATION_STORAGE_UNAVAILABLE" ? "RESERVATION_STORAGE_UNAVAILABLE" : err?.code === "LEASE_OWNERSHIP_LOST" ? "LEASE_OWNERSHIP_LOST" : "UNCLASSIFIED", publishAttempted: effectivePublishAttempted });
  console.error("\n❌ Pipeline failed with error:", safeErrMsg);
  writeGitHubOutput("status", "failure");
  writeGitHubOutput("published", String(linkedInConfirmed));
  if (effectivePublishAttempted) {
    writeGitHubOutput("publish_attempted", "true");
    writeGitHubStepSummary(linkedInConfirmed
      ? "LinkedIn already published. Recover post history; do not publish again."
      : "LinkedIn outcome needs verification. Check activity before retrying.");
    process.exit(43); // Never retry a potentially completed external write.
  }
  writeGitHubOutput("error", safeErrMsg);
  if (claimAttempted) process.exit(43);

  try {
    await notificationService.sendAutomationNotification({
      title: "Daily Swarm Pipeline Encountered Error",
      status: "ERROR",
      message: "An unhandled error occurred during pipeline execution.",
      errorMessage: safeErrMsg,
    });
  } catch {
    // Best-effort notification
  }

  if (err?.code === "REDIS_UNAVAILABLE") {
    process.exit(42); // Configuration/dependency failure: stop automated retries.
  }
  if (err?.code === "LEASE_OWNERSHIP_LOST") {
    process.exit(44);
  }
  if (err?.code === "RESERVATION_STORAGE_UNAVAILABLE" || /RESERVATION_STORAGE_UNAVAILABLE/i.test(safeErrMsg)) {
    process.exit(42);
  }
  const isAuthError = /401|unauthorized|invalid.*token|token.*invalid|EXPIRED_ACCESS_TOKEN|MissingAccessTokenError/i.test(safeErrMsg);
  if (isAuthError) {
    process.exit(42);
  }

  process.exit(1);
});

