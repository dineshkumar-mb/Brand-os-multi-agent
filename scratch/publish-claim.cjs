// Durable, fail-closed claim for the GitHub Actions live lane. An unresolved
// claim is intentionally not reusable: reconcile the remote outcome first.
const { execFileSync } = require("node:child_process");
const { existsSync, mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

function claimPath(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Invalid publication day");
  return `scratch/.state/publish_claim_${day}.json`;
}

function acquirePublishClaim({ cwd, day, pipelineId }) {
  const file = claimPath(day);
  if (existsSync(join(cwd, file))) throw new Error("Publication already claimed; reconcile before retrying");
  const git = (...args) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
  mkdirSync(join(cwd, "scratch", ".state"), { recursive: true });
  writeFileSync(join(cwd, file), JSON.stringify({ day, pipelineId, claimedAt: new Date().toISOString() }, null, 2) + "\n", { flag: "wx" });
  try {
    git("add", "-f", "--", file);
    git("-c", "user.name=github-actions[bot]", "-c", "user.email=github-actions[bot]@users.noreply.github.com",
      "commit", "--only", "-m", "chore: claim today's publishing slot [skip ci]", "--", file);
    // No force, rebase or retry. A stale checkout must not proceed to publish.
    git("push", "origin", "HEAD:refs/heads/main");
  } catch {
    throw new Error("Could not confirm remote publication claim. No publish attempted in this run; check main before retrying.");
  }
}

module.exports = { claimPath, acquirePublishClaim };
