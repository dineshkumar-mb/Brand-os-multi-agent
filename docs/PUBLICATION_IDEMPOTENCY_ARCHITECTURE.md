# BrandOS Publication Idempotency & State Machine Architecture

## 1. Execution Sequence (Post-Hardening)

Every manual, scheduled, worker, fallback, or CLI publish request routes through `publisherService` -> `PublicationCoordinator.publish(...)`:

```
Scheduler / API / Worker / CLI
  -> 1. Test-isolation & credential permission guard (mayAutoPublish + mock fetch detection)
  -> 2. Account resolution (LinkedIn /userinfo or /v2/me or explicit URN -> SHA-256 accountHash)
  -> 3. Render final platform payload (LinkedIn commentary vs Markdown)
  -> 4. Pre-publish ContentQualityValidator (empty check, JSON leak, boilerplate, identity, metrics)
  -> 5. Layer 1-3 Fingerprinting (exactContentHash, normalizedContentHash, semanticFingerprint, simHash)
  -> 6. Live History + Near-Duplicate check (reloads postHistoryTracker, checks >= 0.90 / 0.75-0.89)
  -> 7. Schedule slot key derivation (Asia/Kolkata local date for slot, UTC for stored timestamps)
  -> 8. Atomic Reservation in Authoritative PublicationLedger (PostgreSQL transaction + P2002 unique constraints + conditional lease CAS in production/LIVE; fails closed with ReservationStorageUnavailableError if DB unreachable; file-locked storage restricted strictly to isolated dev/test runs)
  -> 9. Mark PUBLISHING (stamps submittedAt BEFORE external HTTP POST)
  -> 10. Execute external API request (429 Retry-After honored; 5xx/timeout -> RECONCILIATION_REQUIRED)
  -> 11. Persist externalPostId & canonical URL immediately in PublicationLedger
  -> 12. Independently run post-publish side effects (history JSON, analytics, comments)
  -> 13. Enqueue & dispatch independent NotificationOutbox events
  -> 14. Emit secret-redacted BRANDOS_EVENT structured logs
```

## 2. Publication State Machine

States (`PublicationState`):

- `DRAFT` / `VALIDATING` / `APPROVED` / `REJECTED`
- `RESERVED`: Exclusive lease (`leaseExpiresAt`) acquired with `submittedAt = null`
- `PUBLISHING`: `submittedAt` stamped prior to external HTTP request
- `PUBLISHED`: External provider returned 2xx + valid `externalPostId`, side effects succeeded
- `PARTIALLY_COMPLETED`: External publication succeeded, non-fatal side effect (notifications, history, analytics, secondary platform) failed
- `FAILED_RETRYABLE`: Confirmed pre-submission failure; safe for next scheduled/retry attempt
- `FAILED_PERMANENT`: Non-retryable failure (`401`, `403`, missing credentials, policy `400`/`422`)
- `SKIPPED_DUPLICATE`: Exact, normalized, or near-duplicate content blocked
- `SKIPPED_ALREADY_PUBLISHED`: Target `(platform, accountId, scheduleSlot)` already succeeded
- `UNKNOWN_OUTCOME` / `RECONCILIATION_REQUIRED`: Network timeout after POST, HTTP 5xx, `DUPLICATE_POST`, missing external ID on 2xx, or expired lease with non-null `submittedAt`

## 3. Durable Ledger & Unique Constraints

Schema in `packages/database/prisma/schema.prisma`:

- **`PublicationLedger`**
  - Unique constraints:
    - `@@unique([platform, accountId, scheduleSlot])`
    - `@@unique([platform, accountId, normalizedContentHash])`
    - `@@unique([platform, accountId, externalPostId])`
  - Account-scoped: Independent accounts (`urn:li:person:A` vs `urn:li:person:B`) and independent platforms (`LINKEDIN` vs `DEVTO` vs `MEDIUM`) maintain isolated slots and content ledgers.
- **`PublicationAttempt`**: Tracks `workerId`, `attemptNumber`, `stage`, `status`, `errorCategory`.
- **`NotificationOutbox`**: Keyed by unique `eventId` (`${publicationId}:${channel}:${eventType}`) so retries deliver notifications without ever triggering another social post.

## 4. Crash & Lease Recovery Semantics

- **Pre-submission crash (`submittedAt == null` and `now > leaseExpiresAt`):** Next worker safely takes over the reservation in place (`attemptCount++`) and may publish.
- **Post-submission crash (`submittedAt != null`):** Next worker NEVER issues a second HTTP POST. It transitions the record to `RECONCILIATION_REQUIRED` and invokes `PublicationReconciliationService.reconcileLinkedInRecord(...)` (read-only `GET /v2/ugcPosts?q=authors=...`) to recover any accepted post ID or keep it locked for manual review.

## 5. Sub-Operation Isolation

Each `CoordinatedPublishResult` reports independent channel/step statuses inside `subStatuses`:
`linkedin`, `medium`, `devto`, `historyPersistence`, `imageUpload`, `analyticsCollection`, `emailNotification`, `telegramNotification`, `commentProcessing`.

If `linkedin === "PUBLISHED"` and `emailNotification === "FAILED"` or `telegramNotification === "FAILED"`, the aggregate outcome resolves cleanly to `PUBLISHED_WITH_NOTIFICATION_WARNING`, preserving LinkedIn success and blocking retries.
