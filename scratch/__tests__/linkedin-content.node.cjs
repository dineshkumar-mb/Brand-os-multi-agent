// Run with Node 22.18+ or Node 24 using node --test
const test = require("node:test");
const assert = require("node:assert/strict");
const { checkLinkedInText } = require("../../packages/publisher/src/linkedin-content.ts");
const sentence = "The queue worker processes each incoming ticket separately.";
test("formatting and link changes do not bypass history", () => {
  assert.throws(() => checkLinkedInText(sentence.toUpperCase() + " #MERN https://example.org", [sentence + " #React"]), /already/);
});
test("detect repeated sentences within and across paragraphs", () => {
  for (const sep of [" ", "\n\n"]) assert.throws(() => checkLinkedInText(sentence + sep + sentence, []), /Repeated/);
});
test("reject stock trade-off", () => {
  assert.throws(() => checkLinkedInText("Trade-off: Added operational overhead in exchange for fault isolation.", []), /boilerplate/);
});
test("allow distinct posts on the same topic", () => {
  assert.doesNotThrow(() => checkLinkedInText(sentence + " Retries must preserve the tenant ID.", [sentence]));
});
