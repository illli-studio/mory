import {
  buildScopeFilter,
  db,
  listActive,
  loadMemoriesByIds,
  searchCandidateLimit,
} from "./db.mjs";
import { buildQueryMatchClause, splitQueryTerms, toFtsMatch } from "./query-match.mjs";

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    aa += a[i] ** 2;
    bb += b[i] ** 2;
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

export async function embed(text) {
  const key = process.env.MORY_EMBEDDING_API_KEY || process.env.MORY_LLM_API_KEY;
  if (!key) return undefined;
  const endpoint = (process.env.MORY_EMBEDDING_BASE_URL || process.env.MORY_LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "") + "/embeddings";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify({ model: process.env.MORY_EMBEDDING_MODEL || "text-embedding-3-small", input: text }),
  });
  if (!response.ok) return undefined;
  return (await response.json()).data?.[0]?.embedding;
}

/**
 * Candidate set for search. Uses the same LIKE matching semantics as list `q`
 * (via buildQueryMatchClause), plus optional FTS recall for longer terms.
 */
export function searchCandidates(query, scope, maxCandidates = searchCandidateLimit) {
  const terms = splitQueryTerms(query);
  const filter = buildScopeFilter(scope);

  if (!terms.length) {
    return listActive(scope, Math.min(100, maxCandidates));
  }

  const ids = [];

  const ftsMatch = toFtsMatch(terms);
  if (ftsMatch) {
    try {
      const rows = db
        .prepare(
          `SELECT m.id AS id
           FROM memory_fts f
           JOIN memories m ON m.id = f.memory_id
           WHERE memory_fts MATCH ? AND m.status = 'active'${filter.sql}
           LIMIT ?`,
        )
        .all(ftsMatch, ...filter.params, maxCandidates);
      for (const row of rows) ids.push(row.id);
    } catch {
      // Invalid FTS expression for this tokenizer; fall through to LIKE.
    }
  }

  // Shared path with GET /v1/memories?q=
  const queryMatch = buildQueryMatchClause(query);
  const likeRows = db
    .prepare(
      `SELECT id FROM memories
       WHERE status = 'active'${filter.sql}${queryMatch.sql}
       ORDER BY updated_at DESC
       LIMIT ?`,
    )
    .all(...filter.params, ...queryMatch.params, maxCandidates);
  for (const row of likeRows) ids.push(row.id);

  return loadMemoriesByIds(ids);
}

export async function search(query, scope, limit) {
  const terms = splitQueryTerms(query);
  const vector = terms.length ? await embed(query) : undefined;
  const candidates = searchCandidates(query, scope);
  const results = candidates.map((memory) => {
    const haystack = `${memory.title} ${memory.text} ${memory.tags.join(" ")} ${JSON.stringify(memory.metadata)}`
      .toLowerCase()
      .replace(/\s+/g, " ");
    const matched = terms.filter((term) => haystack.includes(term)).length;
    const keyword = terms.length ? matched / terms.length : 0;
    const semantic = cosine(vector, memory.embedding);
    return {
      memory,
      score: Math.min(1, semantic * 0.55 + keyword * 0.45),
      // Same AND semantics as GET /v1/memories?q=
      matchesAllTerms: !terms.length || matched === terms.length,
    };
  });

  return results
    .filter((item) => item.matchesAllTerms && (!terms.length || item.score > 0))
    .sort((a, b) => b.score - a.score || b.memory.updatedAt.localeCompare(a.memory.updatedAt))
    .slice(0, Math.min(100, Math.max(1, limit || 10)));
}
