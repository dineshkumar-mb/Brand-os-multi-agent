# Content Quality, Evidence Validation & Multi-Layer Deduplication

## 1. Seven-Layer Deduplication Pipeline

Implemented across `packages/shared/src/publication-safety.ts`, `packages/publisher/src/linkedin-content.ts`, `packages/publisher/src/coordinator.ts`, and `packages/agents/src/agents/post-deduplication.ts`:

| Layer | Mechanism | Scope |
| :--- | :--- | :--- |
| 1. Exact Duplicate | SHA-256 of trimmed LF-normalized text (`exactContentHash`) | Cross-account isolated via durable ledger + history JSON |
| 2. Normalized Duplicate | NFKC normalization, lowercase prose, collapsed whitespace, stripped tracking URLs (`utm_*`, `fbclid`, `gclid`, `ref`), stripped hashtag permutations & cosmetic emoji, while preserving version numbers (`18.2.0` vs `19.0.0`), Big-O / code tokens, and canonical URLs | `normalizedContentHash` unique constraint in ledger + `checkLinkedInText` |
| 3. Near-Duplicate Similarity | Weighted score combining word-token Jaccard (`0.35`), 3-word shingle Jaccard (`0.35`), and TF cosine similarity (`0.30`), plus 64-bit `SimHash` | Weighted similarity `>= 0.90` rejected; `0.75-0.89` flagged for regeneration/rejection |
| 4. Topic & Problem Cooldown | Repository & project ID cooldown (`14d`), same-concept/title cooldown, and sub-problem differentiation so broad runtimes like `Node.js` (e.g., event loop vs BullMQ retries) remain allowed when engineering problems differ | `PostHistoryDeduplicationAgent`, `TopicNoveltyEngine` |
| 5. Intra-Post Repetition | Detects repeated sentences (`>= 28` normalized chars), near-identical sentences (`>= 0.85`), repeated paragraphs, duplicate bullet points, repeated Markdown headings, and echoed intro/conclusion | `detectInternalContentDuplication` (ignores fenced code blocks) |
| 6. Visual Duplication | Content-hash & layout diversity tracking across generated SVGs | `VisualPlanningAgent`, `ImageRelevanceVerificationAgent` |
| 7. Final Publisher Guard | Executed immediately before external HTTP POST inside `PublicationCoordinator`, covering scheduled runs, manual API calls, worker jobs, fallback posts, and `--force` dispatches | `PublicationCoordinator.publish` |

## 2. Technical Evidence & Identity Rules (`validateTechnicalContentQuality`)

Verified career identity enforced by `TechnicalReviewerAgent` and `ContentQualityValidator`:

- **Author:** Dinesh Kumar Manni Brundha (Full Stack Developer, 4+ years experience).
- **Employment boundaries:**
  - `Innotrat Labs`: Full Stack Developer, **June 2025 - November 2026** (past experience; never framed as current employment). **Only `InnoIDE`** may be associated with Innotrat Labs (and InnoIDE remains blocked from automated live posts by the existing confidential guard in `scratch/run_pipeline.ts`).
  - `Neelan Oxysoft`: Frontend Developer, **July 2022 - June 2025**.
  - **Personal projects** (`TaskFlow`, `EMI Management & Loan Intelligence`, `HRMS`, `AI Code Reviewer`, `AI Mock Interview`, `Carrier-OS`, `BrandOS`, `Streamify`) must never be attributed to former employers.
- **No fabricated metrics:** Unsubstantiated percentage claims (`70% faster`, `40% reduction`, `35% fewer re-renders`), arbitrary sub-second/millisecond timings (`sub-2.5s`, `sub-100ms`, `p99 1200ms`), and invented user/team counts are rejected unless explicitly backed by verified evidence strings or clearly marked as hypothetical examples.
- **Anti-boilerplate rules:** Blocks stock openings (`"In today's rapidly evolving..."`, `"Our integration test suite was completely green"`), repeated catchphrases (`"Added operational overhead in exchange for fault isolation"`, `"The real payoff isn't the API syntax"`), raw leaked JSON, and empty outputs.

## 3. Safe 3-Attempt Fallback Policy

When candidates fail quality or duplication checks:
1. Primary trending topic candidate evaluated against all 16 gates + quality validator.
2. Rejected candidates never bypass validation into fallback routes.
3. `FallbackProjectEngine` selects verified portfolio engineering topics not in cooldown and evaluates them through `TechnicalReviewerAgent`, `PostHistoryDeduplicationAgent`, `LinkedInAlgorithmAuditor`, and `validateTechnicalContentQuality`.
4. If candidates are exhausted or fail validation, the pipeline returns `NO_POST_TODAY` rather than recycling old articles or lowering thresholds.
