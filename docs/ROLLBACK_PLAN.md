# Rollback Plan — BrandOS Publication Safety & Content Quality Hardening

## 1. Pre-Conditions & Safety Principles

- **Never restore deleted LinkedIn posts** or purge `normalizedContentHash` entries in `publication_ledger.json` / `post_history.json` during rollback, otherwise duplicate historical content could republish.
- Rollbacks revert application code or schedule dispatchers while preserving `scratch/.state/publication_ledger.json`, `post_history.json`, and `scratch/.backups/` intact.

## 2. Emergency Publish Kill-Switch (Zero Code Change)

1. Switch `PUBLISH_MODE=SIMULATION` in GitHub Repository Secrets / deployment environment variables to halt live social requests immediately.
2. Disable automatic dispatch by disabling `daily-automated-post.yml` and `watchdog-auto-heal.yml` in GitHub Actions UI if an unexpected incident occurs.

## 3. Code Rollback Procedure

To revert the PR cleanly on `main`:

```powershell
git checkout main
git pull origin main
git revert --no-edit <merge-commit-sha>
git push origin main
```

If rolling back database schema additions (`PublicationLedger`, `PublicationAttempt`, `NotificationOutbox`), note that the added tables are additive and unused by previous application builds, so no destructive `DROP TABLE` is needed during emergency code rollback.

## 4. History & State File Restoration

If `reconcile_history.ts --apply` was executed and you need to restore the previous JSON state:
1. Locate the timestamped snapshot in `scratch/.backups/history_<timestamp>/`.
2. Copy backed-up `post_history.json`, `server__post_history.json`, `worker__post_history.json`, and `publication_ledger.json` back to their original paths.
3. Verify JSON validity before re-enabling `PUBLISH_MODE=LIVE`.
