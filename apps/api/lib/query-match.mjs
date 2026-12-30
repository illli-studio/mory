export function normalize(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function splitQueryTerms(query) {
  return normalize(query).split(/\s+/).filter(Boolean);
}

export function toFtsMatch(terms) {
  return terms
    .filter((term) => term.trim().length > 2)
    .map((term) => `"${term.replaceAll('"', " ").trim()}"`)
    .join(" OR ");
}

/**
 * Shared SQL fragment for free-text matching used by both list `q` and search.
 * Requires every term to appear in title, text, or tags (AND semantics).
 */
export function buildQueryMatchClause(query) {
  const terms = splitQueryTerms(query);
  if (!terms.length) {
    return { sql: "", params: [], terms: [] };
  }
  const likeClauses = terms.map(
    () => "(title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\')",
  );
  const params = [];
  for (const term of terms) {
    const pattern = `%${escapeLike(term)}%`;
    params.push(pattern, pattern, pattern);
  }
  return {
    sql: ` AND ${likeClauses.join(" AND ")}`,
    params,
    terms,
  };
}
