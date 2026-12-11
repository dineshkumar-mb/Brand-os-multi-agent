const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, rmSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { acquirePublishClaim, claimPath } = require("../publish-claim.cjs");
const { mayAutoPublish } = require("../../packages/agents/src/publish-safety.ts");

test("Vitest never enables publishing even when dummy provider tokens are present", () => {
  const tokens = { LINKEDIN_ACCESS_TOKEN: "dummy", DEVTO_API_KEY: "dummy", PUBLISH_MODE: "LIVE" };
  assert.equal(mayAutoPublish(true, { ...tokens, VITEST: "true", NODE_ENV: "production" }), false);
  assert.equal(mayAutoPublish(true, { ...tokens, NODE_ENV: "test" }), false);
  assert.equal(mayAutoPublish(false, tokens), false);
  assert.equal(mayAutoPublish(true, tokens), true);
});

test("two checkouts cannot both claim one day; a history failure leaves the next run blocked", (t) => {
  const root = mkdtempSync(join(tmpdir(), "brand-publish-claim-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();
  const origin = join(root, "origin.git");
  git(root, "init", "--bare", "-b", "main", origin);
  git(root, "clone", origin, "seed");
  const seed = join(root, "seed");
  git(seed, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "seed");
  git(seed, "push", "origin", "HEAD");
  for (const dir of ["first", "stale"]) git(root, "clone", origin, dir);
  const day = "2026-12-12";
  const publish = { calls: 0 };
  function simulate(cwd, pipelineId) {
    acquirePublishClaim({ cwd, day, pipelineId });
    publish.calls++; // mocked external side effect
    throw new Error("simulated history write failure");
  }
  assert.throws(() => simulate(join(root, "first"), "first"), /history write failure/);
  assert.throws(() => simulate(join(root, "stale"), "stale"), /Could not confirm/);
  git(root, "clone", origin, "fresh");
  assert.throws(() => simulate(join(root, "fresh"), "fresh"), /already claimed/);
  assert.equal(JSON.parse(readFileSync(join(root, "fresh", claimPath(day)), "utf8")).pipelineId, "first");
  assert.equal(publish.calls, 1);
});
