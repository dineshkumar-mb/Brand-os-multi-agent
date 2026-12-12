# BrandOS Publication Recovery & Operations Runbook

## 1. Environment Variables (Names Only)

- Publishing credentials: `LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_PERSON_URN`, `LINKEDIN_ORGANIZATION_ID`, `MEDIUM_INTEGRATION_TOKEN`, `DEVTO_API_KEY`
- Database & Queue: `DATABASE_URL`, `REDIS_URL`, `PUBLISH_MODE` (`LIVE` | `SIMULATION` | `AUTO`)
- Scheduling: `CONTENT_TIMEZONE` (default `Asia/Kolkata`), `CONTENT_GENERATION_DAYS` (default `TUESDAY,THURSDAY`), `CONTENT_GENERATION_TIME` (default `09:00`), `ALLOW_SERVERLESS_CRON`
- Notifications: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `WEBHOOK_NOTIFICATION_URL`
- AI Providers: `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `NVIDIA_NIM_API_KEY`

Never print, log, or commit secret values. `redactSecrets()` masks tokens, `Bearer` headers, cookies, and DSN credentials across structured logs (`BRANDOS_EVENT`).

## 2. Inspecting Ledger & Reconciliation State

- **API Endpoint:** `GET /api/v1/publications/ledger` returns `records`, `outbox`, `pendingReconciliationCount`, and `lastSuccessfulPublication`.
- **Dashboard UI:** Open **Publishing Queue & Ledger** (`PublisherQueuePage.tsx`) to inspect slot locks, normalized hashes, notification warnings, and pending reconciliations.
- **Local File Ledger:** `scratch/.state/publication_ledger.json` stores atomic JSON state synchronized with PostgreSQL (`publication_ledger` / `notification_outbox` tables) when connected.

## 3. Handling `RECONCILIATION_REQUIRED` / `UNKNOWN_OUTCOME`

When a run exits with code `43` or logs `RECONCILIATION_REQUIRED`:

1. **Do NOT manually re-trigger the posting workflow.**
2. Check LinkedIn profile `https://www.linkedin.com/in/dineshkumar-mb/` recent activity.
3. Run read-only API reconciliation (`PublicationReconciliationService.reconcileLinkedInRecord`) or verify whether the post landed:
   - **If the post IS live on LinkedIn:** Update the matching record in `scratch/.state/publication_ledger.json` (and PostgreSQL `publication_ledger` if active) to `publicationStatus: "PUBLISHED"`, `externalPostId`, `externalPostUrl`, and `reconciliationStatus: "RECONCILED"`, then record the post in `post_history.json` (or run `reconcile_history.ts --apply` after verification).
   - **If the post is NOT live on LinkedIn:** Mark that record `FAILED_RETRYABLE` with `reconciliationStatus: "RECONCILED"` so the next scheduled run can safely execute a fresh publish.

## 4. Handling `PUBLISHED_WITH_NOTIFICATION_WARNING`

When LinkedIn succeeded (`201`) and email/Telegram/history failed:
- LinkedIn post is complete and locked against retries.
- Only notification outbox events (`status: "FAILED"`) or history files require follow-up. Never delete ledger entries to resend an alert.

## 5. Historical Data Reconciliation CLI

`scratch/reconcile_history.ts` audits `post_history.json`, `server/post_history.json`, `worker/post_history.json`, and `publication_ledger.json`:

```powershell
# Default safe dry-run (reads files only, writes nothing)
.\node_modules\.bin\ts-node.cmd --transpile-only scratch\reconcile_history.ts --dry-run

# JSON report output
.\node_modules\.bin\ts-node.cmd --transpile-only scratch\reconcile_history.ts --report-only

# Apply migration after review (automatically backs up originals to scratch/.backups/)
.\node_modules\.bin\ts-node.cmd --transpile-only scratch\reconcile_history.ts --apply
```
