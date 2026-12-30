import assert from "node:assert/strict";
import test from "node:test";
import { redactRelatedMemories, redactSecrets } from "../apps/api/lib/extract.mjs";

test("redactSecrets strips common credential shapes", () => {
  const cases = [
    ["sk-abcdefghijklmnopqrstuvwx_123456", "[REDACTED]"],
    ["ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", "[REDACTED]"],
    ["github_pat_11ABCDEFG0123456789abcdef", "[REDACTED]"],
    ["AKIAIOSFODNN7EXAMPLE", "[REDACTED]"],
    ["xoxb-1234567890-abcdef", "[REDACTED]"],
    ["sk_live_abcdef1234567890abcd", "[REDACTED]"],
    ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U", "[REDACTED]"],
    ["api_key=super-secret-value-here", "api_key=[REDACTED]"],
    ['password: "hunter2secret"', 'password: "[REDACTED]"'],
    ["Authorization: Bearer abcdefghijklmnopqrstuvwxyz", "Authorization: [REDACTED]"],
  ];

  for (const [input, expected] of cases) {
    assert.equal(redactSecrets(input), expected, input);
  }
});

test("redactSecrets keeps ordinary prose intact", () => {
  const text = "The project uses SQLite as its local source of truth for project mory-alpha.";
  assert.equal(redactSecrets(text), text);
});

test("redactSecrets strips PEM blocks", () => {
  const pem = "before\n-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2Vw\n-----END PRIVATE KEY-----\nafter";
  const result = redactSecrets(pem);
  assert.equal(result.includes("MC4CAQAwBQYDK2Vw"), false);
  assert.equal(result.includes("[REDACTED]"), true);
  assert.equal(result.startsWith("before"), true);
  assert.equal(result.endsWith("after"), true);
});

test("redactRelatedMemories applies the same scrubbing", () => {
  const related = redactRelatedMemories([
    { id: "a", text: "store sk-abcdefghijklmnop123456 in vault" },
    { id: "b", text: "use SQLite locally" },
  ]);
  assert.equal(related[0].text.includes("sk-"), false);
  assert.equal(related[0].text.includes("[REDACTED]"), true);
  assert.equal(related[1].text, "use SQLite locally");
});
