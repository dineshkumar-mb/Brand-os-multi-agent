# LinkedIn reply inbox

Open **LinkedIn Studio → LinkedIn reply inbox**. Paste the post link, the
published post text or verified context, and up to 10 comments (one per
line; keep multiline comments on one line). Use **Draft replies**, edit any
suggestion, and click **Copy reply**. Open the LinkedIn thread, match the
original comment, and post it yourself. Drafts are not saved between page
visits. If a draft is skipped, you can still reply manually.

This first version does not connect to LinkedIn, crawl, fetch threads,
post replies, or run on a schedule. Drafting reuses the existing Brand OS
AI gateway; a working configured AI provider is needed for substantive
comments. The post URL is just a navigation link, not fetched. Don't paste
private information: comment text and context are sent to the configured
provider. Production deployments must set `JWT_SECRET`.

Test locally after building the workspace dependencies:

```sh
pnpm exec vitest run server/src/controllers/__tests__/linkedin-replies.test.ts
```

API tests use a stub AI provider and local HTTP only; no LinkedIn
credentials or live posts are needed.
