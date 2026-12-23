// Single-line output protocol; encode controls so a value cannot inject another key.
function formatGithubOutput(key, value) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error("Invalid output key");
  return key + "=" + String(value).replace(/\r/g, "\\r").replace(/\n/g, "\\n") + "\n";
}
module.exports = { formatGithubOutput };
