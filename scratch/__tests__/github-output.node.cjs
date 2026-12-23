const { test } = require("node:test");
const assert = require("node:assert/strict");
const { formatGithubOutput } = require("../github-output.cjs");
test("multiline Redis error cannot introduce output keys", () => {
  assert.equal(formatGithubOutput("error", "Redis: failed\r\nstatus=success\nextra=bad"),
    "error=Redis: failed\\r\\nstatus=success\\nextra=bad\n");
});
test("reject invalid keys and preserve regular status", () => {
  assert.throws(() => formatGithubOutput("key\ninvalid", "value"));
  assert.equal(formatGithubOutput("published", "false"), "published=false\n");
});
