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

## 4. Crash & Lease Ownership Fencing Semantics

- Every reservation generates a fresh cryptographic ownership identity: `leaseOwnerId`, `leaseToken` (16 random bytes hex), and monotonically increasing `fencingVersion` (`1` on insert, incremented on reclaim/retry).
- Every state transition (`markSubmitting`, `renewLease`, `markPublished`, `markFailed`, `markReconciliationRequired`) validates `publicationId`, `leaseOwnerId`, `leaseToken`, `fencingVersion`, expected `publicationStatus`, and (before submission) `leaseExpiresAt > CURRENT_TIMESTAMP` evaluated against PostgreSQL's server clock.
- If zero rows match (stale/expired worker), `LeaseOwnershipLostError` (`LEASE_OWNERSHIP_LOST`) is thrown immediately before any external API request and without overwriting the active owner's state.
- **Pre-submission crash (`submittedAt == null` and `leaseExpiresAt <= CURRENT_TIMESTAMP`):** Next worker atomically reclaims the reservation (`attemptCount++`, `fencingVersion++`, new `leaseOwnerId` & `leaseToken`) and may publish.
- **Post-submission crash (`submittedAt != null`):** Next worker NEVER issues a second HTTP POST. Once the lease expires, it transitions the record to `RECONCILIATION_REQUIRED` and invokes `PublicationReconciliationService.reconcileLinkedInRecord(...)` (read-only `GET /v2/ugcPosts?q=authors=...`) to recover any accepted post ID or keep it locked for manual review.

## 5. Sub-Operation Isolation & Production Workflow DB Safety

- Each `CoordinatedPublishResult` reports independent channel/step statuses inside `subStatuses`:
  `linkedin`, `medium`, `devto`, `historyPersistence`, `imageUpload`, `analyticsCollection`, `emailNotification`, `telegramNotification`, `commentProcessing`.
- If `linkedin === "PUBLISHED"` and `emailNotification === "FAILED"` or `telegramNotification === "FAILED"`, the aggregate outcome resolves cleanly to `PUBLISHED_WITH_NOTIFICATION_WARNING`, preserving LinkedIn success and blocking retries.
- `.github/workflows/daily-automated-post.yml` binds `DATABASE_URL: ${{ secrets.DATABASE_URL }}` (no ephemeral `postgres` service, no `localhost:5432` fallback, no `prisma db push`) and verifies schema connectivity before generation/publishing, while versioned migrations deploy via controlled `.github/workflows/migrate-production-db.yml`.
