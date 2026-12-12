# BrandOS Duplicate Publishing & Quality Incident Root Cause Analysis (RCA)

## 1. Incident Summary

Manual audit of LinkedIn profile `https://www.linkedin.com/in/dineshkumar-mb/` identified multiple repeated publications, template-repetitive copy, intra-post sentence duplication, unsupported metric claims, and failure notifications sent even after LinkedIn accepted posts:

1. **Duplicate external posts:**
   - `"LLMs fail at financial arithmetic."` article published 4 times.
   - `"Why custom API tool connectors broke agent workflows and how standardizing on MCP servers simplified tool integration."` published 2 times.
2. **Repeated openings & structural sameness:** Recurring stock openers (`"Our Node.js integration test suite was completely green. The workflow still failed under real load."`) and forced identical endings (`"Rule of thumb:"` / `"How does your team handle ... under production load?"`).
3. **Intra-post repeated sentences:** Example captured directly in `post_history.json` line 91 (`urn:li:share:7534941196364775424`), where the Web Speech API transcription sentence appeared twice verbatim in one post.
4. **Generic AI boilerplate:** `"Added operational overhead in exchange for fault isolation"` appeared across multiple unrelated posts (`post_history.json` lines 24, 57, 91).
5. **Unsupported performance metrics & identity boundary risk:** Unverified claims such as `"70% faster financial query resolution"`, `"Saved 40% sprint planning time"`, and `"sub-2.5s automated code analysis"` were seeded directly into `experience-mining.ts`, `fallback-project-engine.ts`, `skill-evidence-registry.ts`, `experience-matcher.ts`, and `skill_evidence_registry.json`.
6. **Contradictory post-publication failure handling:** Errors occurring after LinkedIn returned `201` (email/Telegram delivery failures, history persistence write failures, or secondary platform errors) triggered catch blocks or non-zero workflow exits that could re-invoke retries.

## 2. Confirmed Root Causes

| Incident Area | Root Cause | Evidence in Codebase |
| :--- | :--- | :--- |
| Bypassed publish entry points | Direct calls to `publisherService.publish(...)` in `server/src/controllers/publish.controller.ts` bypassed agent quality gates, deduplication, and history persistence. | `server/src/controllers/publish.controller.ts:6-11` |
| Non-atomic check-then-publish race | Prior flows read local JSON history, checked for duplicates, called `POST /v2/ugcPosts`, and only later wrote `post_history.json` and pushed Git commits. Concurrent runs or crashes between POST and persistence produced duplicates. | `packages/analytics/src/index.ts`, `packages/publisher/src/index.ts` |
| Split & lossy history files | History existed across 3 separate JSON files (`post_history.json`: 29 records, `server/post_history.json`: 7 records, `worker/post_history.json`: 7 records). `PostHistoryTracker.loadHistory()` also discarded duplicate-title+date receipts via `seenTitleDay` and lacked atomic file locks. | `packages/analytics/src/index.ts:129-143`, `reconcile_history.ts` output (`totalRawRecords: 43`, `uniqueIdsCount: 30`, `20` short simulation IDs mixed in) |
| Simulation pollution & fake metrics | `LinkedInPublisherAdapter` simulation runs called `analyticsService.recordPublishedPost(...)` with synthetic 9-digit `urn:li:share:` IDs and `Math.random()` estimates. | `packages/publisher/src/index.ts:430-432`, `packages/analytics/src/index.ts:221-229` |
| Publisher exception swallowing | `PublisherAgent.publishContent()` caught exceptions and returned `{ success: false, mode: "SIMULATION" }`, hiding uncertain `RECONCILIATION_REQUIRED` states. | `packages/agents/src/agents/publisher-agent.ts:33-36` |
| Unchecked late mutations & lack of intra-post check | `BrandOS-LinkedIn.patch` was not yet merged on `main`; fallback formatting and late hook insertion ran without final rendered-text inspection for repeated sentences or stock boilerplate. | `media_1797079899738_9ed557e5.patch`, `post_history.json:91` |
| Coupled notification/publish error paths | In `scratch/run_pipeline.ts`, post-publish notification exceptions fell into `main().catch(...)` after LinkedIn confirmed live creation. Also `--force` bypassed Stage 1b/Stage 3 idempotency. | `scratch/run_pipeline.ts:226,351,685-720` |
| Seeded unverified quantitative claims | Portfolio/experience data modules contained hard-coded `%` and latency assertions without verified measurement artifacts. | `experience-mining.ts`, `fallback-project-engine.ts`, `skill-evidence-registry.ts`, `tradeoff-engine.ts`, `hook-engine.ts` |

## 3. Corrective Architecture Implemented

- Centralized all publishing paths behind `PublicationCoordinator` (`packages/publisher/src/coordinator.ts`).
- Added durable account-scoped reservation & outbox storage (`PublicationLedger`, `PublicationAttempt`, `NotificationOutbox` in `packages/database/prisma/schema.prisma`, backed by `PublicationLedgerStore` and `FilePublicationLedger` using OS-level `O_CREAT | O_EXCL` `.lock` files and atomic temp-rename).
- Integrated and strengthened `BrandOS-LinkedIn.patch` (`packages/publisher/src/linkedin-content.ts`, `packages/shared/src/publication-safety.ts`) covering exact SHA-256, normalized NFKC hashes preserving versions/identifiers, 3-word shingle + cosine similarity (`>= 0.90` reject, `0.75-0.89` review/regenerate), intra-post sentence/paragraph/bullet/heading checks, boilerplate bans, and identity/metric evidence validation.
- Separated publication confirmation from post-publish side effects (history JSON, analytics, secondary Dev.to/Medium platforms, email/Telegram notifications) using persistent outbox events and explicit states (`PUBLISHED_WITH_NOTIFICATION_WARNING`, `PARTIALLY_COMPLETED`, `RECONCILIATION_REQUIRED`).
