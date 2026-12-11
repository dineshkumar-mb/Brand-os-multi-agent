# Brand OS publishing and recovery

## Workflow says failed, but LinkedIn shows the post

Check the publish step and LinkedIn Activity before retrying. A failure in
**Commit and Push Updated Post History** is not a failed LinkedIn post.
Get the day, pipeline ID and post ID from the run, its
`linkedin-publish-receipt` artifact and LinkedIn Activity. Reconcile the
existing post ID in the published-day marker and post history in a code-only
change. Do not rerun the publisher, create a replacement post, or remove a
claim to repair history.

GitHub Actions takes a durable claim on main for the UTC day before any live
post. The protection depends on Actions being allowed to make a normal push
to main. If GitHub refuses that push, no publish is attempted. If a claim
exists but there is no receipt, check LinkedIn Activity and the run logs.
A lost response does not prove the write was rejected. Only an owner who
confirms no post was accepted should clear that specific day's claim.
Do not remove branch protections to make this work.

## No jobs were run

Open the affected Actions run and read **Annotations**. For example,
[the scheduled run](https://github.com/dineshkumar-mb/Brand-os-multi-agent/actions/runs/42807942046)
and [the watchdog run](https://github.com/dineshkumar-mb/Brand-os-multi-agent/actions/runs/42835941273)
required approval and expired before approval. No repository code or tokens
ran in those runs. These historical runs do not need to be revived. If
a future expected run is blocked, check the event, branch, actor and the
repository or organization approval policy with an administrator before
approving it. A fresh publish is only appropriate after checking whether that
day's post already exists. Do not disable required approval.

## Credential-safe verification

Check variable presence only; don't print values, dump the environment, or
use real platform tokens to test. Do not run the live entry point to verify
this patch. Run the local claim/credential regression with Node 22.18+:

```sh
node --test scratch/__tests__/publish-safety.node.cjs
```

The simulation tests generate drafts (`autoPublish: false`) and use their own
in-memory history. The LinkedIn adapter unit tests use fake tokens and mocked
fetch for all platform calls. The live workflow still receives its normal
secrets at runtime; no credentials need to be changed for these two failures.
