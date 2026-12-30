import assert from "node:assert/strict";
import test from "node:test";
import { buildQueryMatchClause, escapeLike, splitQueryTerms, toFtsMatch } from "../apps/api/lib/query-match.mjs";

test("buildQueryMatchClause requires every term (AND)", () => {
  const clause = buildQueryMatchClause("sqlite source");
  assert.equal(clause.terms.length, 2);
  assert.ok(clause.sql.includes(" AND "));
  assert.equal(clause.sql.split(" AND ").length - 1 >= 1, true);
  // 2 terms × 3 columns (title/text/tags)
  assert.equal(clause.params.length, 6);
  assert.ok(clause.params.every((p) => p.startsWith("%") && p.endsWith("%")));
});

test("buildQueryMatchClause empty for blank query", () => {
  const clause = buildQueryMatchClause("   ");
  assert.equal(clause.sql, "");
  assert.equal(clause.params.length, 0);
});

test("escapeLike neutralizes wildcards", () => {
  assert.equal(escapeLike("100%_x"), "100\\%\\_x");
});

test("toFtsMatch quotes terms and drops short ones", () => {
  assert.equal(toFtsMatch(["sqlite", "ab", "source"]), '"sqlite" OR "source"');
});

test("splitQueryTerms normalizes whitespace and case", () => {
  assert.deepEqual(splitQueryTerms("  SQLite   Source "), ["sqlite", "source"]);
});
