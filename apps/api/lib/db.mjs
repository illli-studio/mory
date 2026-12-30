import { createHash, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { buildQueryMatchClause } from "./query-match.mjs";

export const schemaVersion = 3;
export const exportSchemaVersion = 2;
export const searchCandidateLimit = 400;

const databasePath = resolve(process.env.MORY_DATABASE || "./data/mory.sqlite");
await mkdir(dirname(databasePath), { recursive: true });

export const databasePathResolved = databasePath;
export const db = new DatabaseSync(databasePath);
db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");

db.exec(`
  CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    title TEXT NOT NULL,
    kind TEXT NOT NULL,
    source TEXT NOT NULL,
    actor_type TEXT,
    actor_id TEXT,
    scope_json TEXT NOT NULL,
    scope_user_id TEXT,
    scope_project_id TEXT,
    metadata_json TEXT NOT NULL,
    tags_json TEXT NOT NULL,
    hash TEXT NOT NULL,
    confidence REAL NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    source_event_ids_json TEXT NOT NULL,
    embedding_json TEXT,
    url TEXT,
    is_private INTEGER NOT NULL DEFAULT 0,
    memory_type TEXT NOT NULL DEFAULT 'raw',
    score REAL,
    preview TEXT,
    origin_json TEXT
  );
  CREATE INDEX IF NOT EXISTS memories_hash_idx ON memories(hash);
  CREATE INDEX IF NOT EXISTS memories_status_hash_idx ON memories(status, hash);
  CREATE INDEX IF NOT EXISTS memories_status_updated_idx ON memories(status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS memories_scope_user_idx ON memories(scope_user_id, status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS memories_scope_project_idx ON memories(scope_project_id, status, updated_at DESC);
  CREATE TABLE IF NOT EXISTS raw_events (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    source TEXT,
    actor_json TEXT,
    scope_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    memory_id TEXT,
    source_event_id TEXT,
    old_hash TEXT,
    new_hash TEXT,
    actor_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS relations (
    id TEXT PRIMARY KEY,
    from_memory_id TEXT NOT NULL,
    to_memory_id TEXT NOT NULL,
    type TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS entities (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    normalized TEXT NOT NULL UNIQUE,
    entity_type TEXT NOT NULL,
    linked_memory_ids_json TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
    memory_id UNINDEXED,
    title,
    text,
    tags
  );
`);

function tableColumns(tableName) {
  return new Set(db.prepare(`PRAGMA table_info(${tableName})`).all().map((row) => row.name));
}

function migrateSchema() {
  const columns = tableColumns("memories");
  const addColumn = (name, ddl) => {
    if (!columns.has(name)) db.exec(`ALTER TABLE memories ADD COLUMN ${ddl}`);
  };

  db.exec("BEGIN");
  try {
    addColumn("scope_user_id", "scope_user_id TEXT");
    addColumn("scope_project_id", "scope_project_id TEXT");
    addColumn("url", "url TEXT");
    addColumn("is_private", "is_private INTEGER NOT NULL DEFAULT 0");
    addColumn("memory_type", "memory_type TEXT NOT NULL DEFAULT 'raw'");
    addColumn("score", "score REAL");
    addColumn("preview", "preview TEXT");
    addColumn("origin_json", "origin_json TEXT");
    db.exec(`UPDATE memories SET
      scope_user_id = COALESCE(scope_user_id, json_extract(scope_json, '$.userId')),
      scope_project_id = COALESCE(scope_project_id, json_extract(scope_json, '$.projectId'))
      WHERE scope_user_id IS NULL OR scope_project_id IS NULL`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS memories_status_hash_idx ON memories(status, hash);
    CREATE INDEX IF NOT EXISTS memories_status_updated_idx ON memories(status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS memories_scope_user_idx ON memories(scope_user_id, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS memories_scope_project_idx ON memories(scope_project_id, status, updated_at DESC);
  `);
}

const storedSchemaVersion = Number(db.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get()?.value || 0);
if (storedSchemaVersion > schemaVersion) {
  throw new Error(`Mory database schema ${storedSchemaVersion} is newer than this runtime supports (${schemaVersion}).`);
}
migrateSchema();
if (storedSchemaVersion < schemaVersion) {
  db.prepare("INSERT INTO schema_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run("schemaVersion", String(schemaVersion));
}

export const readJson = (value, fallback) => {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

export const normalize = (value) => String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
export const digest = (value) => createHash("sha256").update(value).digest("hex");
export const actor = (value) => value || { type: "agent", id: "api" };

export function rowMemory(row) {
  if (!row) return undefined;
  return {
    id: row.id,
    text: row.text,
    title: row.title,
    kind: row.kind,
    source: row.source,
    actor: { type: row.actor_type || "agent", id: row.actor_id || undefined },
    scope: readJson(row.scope_json, {}),
    metadata: readJson(row.metadata_json, {}),
    tags: readJson(row.tags_json, []),
    hash: row.hash,
    confidence: row.confidence,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sourceEventIds: readJson(row.source_event_ids_json, []),
    embedding: readJson(row.embedding_json, undefined),
    url: row.url || undefined,
    isPrivate: Boolean(row.is_private),
    type: row.memory_type || "raw",
    score: typeof row.score === "number" ? row.score : undefined,
    preview: row.preview || undefined,
    origin: readJson(row.origin_json, undefined),
  };
}

export function makeMemory(input, fallbackSource) {
  const text = String(input.text || input.content || input.payload?.content || "").trim();
  if (!text) throw new Error("text is required");
  const title = String(input.title || input.payload?.title || text.slice(0, 72)).trim();
  const now = new Date().toISOString();
  const url = String(input.url || input.payload?.url || "").trim() || undefined;
  return {
    id: input.id || randomUUID(),
    text,
    title,
    kind: input.kind || "note",
    source: input.source || fallbackSource || "api",
    actor: actor(input.actor),
    scope: input.scope || {},
    metadata: input.metadata || input.fields || {},
    tags: Array.isArray(input.tags) ? input.tags : [],
    hash: input.hash || input.contentHash || digest(normalize(title + "\n" + text)),
    confidence: Number(input.confidence ?? 1),
    status: input.status || "active",
    createdAt: input.createdAt || now,
    updatedAt: input.updatedAt || now,
    sourceEventIds: input.sourceEventIds || [],
    embedding: input.embedding,
    url,
    isPrivate: Boolean(input.isPrivate),
    type: input.type || "raw",
    score: typeof input.score === "number" && Number.isFinite(input.score) ? input.score : Math.min(100, Math.max(1, Math.round(text.length / 12) + 20)),
    preview: input.preview || text.replace(/\s+/g, " ").trim().slice(0, 180),
    origin: input.origin && typeof input.origin === "object" ? input.origin : undefined,
  };
}

export function buildScopeFilter(scope) {
  const clauses = [];
  const params = [];
  const userId = scope?.userId ? String(scope.userId) : "";
  const projectId = scope?.projectId ? String(scope.projectId) : "";
  if (userId) {
    clauses.push("scope_user_id = ?");
    params.push(userId);
  }
  if (projectId) {
    clauses.push("scope_project_id = ?");
    params.push(projectId);
  }
  for (const [key, value] of Object.entries(scope || {})) {
    if (key === "userId" || key === "projectId") continue;
    if (value === undefined || value === null || value === "") continue;
    const safeKey = String(key).replace(/[^a-zA-Z0-9_]/g, "");
    if (!safeKey) continue;
    clauses.push(`json_extract(scope_json, '$.${safeKey}') = ?`);
    params.push(String(value));
  }
  return {
    sql: clauses.length ? ` AND ${clauses.join(" AND ")}` : "",
    params,
  };
}

export function buildListFilters(filters = {}) {
  const clauses = ["status = 'active'"];
  const params = [];
  const scope = buildScopeFilter(filters.scope || {});
  if (scope.sql) {
    clauses.push(scope.sql.replace(/^ AND /, ""));
    params.push(...scope.params);
  }
  if (filters.kind) {
    clauses.push("kind = ?");
    params.push(String(filters.kind));
  }
  if (filters.source) {
    clauses.push("source = ?");
    params.push(String(filters.source));
  }
  if (filters.privacy === "private") {
    clauses.push("is_private = 1");
  } else if (filters.privacy === "public") {
    clauses.push("is_private = 0");
  }
  if (filters.tag) {
    const needle = `%${String(filters.tag).replace(/^#/, "").toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    clauses.push("lower(tags_json) LIKE ? ESCAPE '\\'");
    params.push(needle);
  }
  if (filters.timeRange && filters.timeRange !== "all") {
    // created_at is the capture timestamp (MemoryObject.capturedAt on the wire).
    // Keep this aligned with apps/web matchesTimeRange(), which also filters
    // on capturedAt using UTC ISO calendar days / rolling windows.
    const now = filters.now ? new Date(filters.now) : new Date();
    const iso = now.toISOString();
    if (filters.timeRange === "today") {
      clauses.push("substr(created_at, 1, 10) = ?");
      params.push(iso.slice(0, 10));
    } else if (filters.timeRange === "week") {
      clauses.push("created_at >= ?");
      params.push(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString());
    } else if (filters.timeRange === "month") {
      clauses.push("created_at >= ?");
      params.push(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString());
    }
  }
  if (filters.query) {
    const queryMatch = buildQueryMatchClause(filters.query);
    if (queryMatch.sql) {
      // Strip the leading AND from the shared helper; clauses are AND-joined below.
      clauses.push(queryMatch.sql.replace(/^ AND /, ""));
      params.push(...queryMatch.params);
    }
  }
  return {
    where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
    params,
  };
}

/**
 * Page through active memories without loading the whole table into memory.
 * Yields rowMemory objects in stable (updated_at DESC, id DESC) order.
 */
export function* iterateActiveMemories(filters = {}, pageSize = 250) {
  const size = Math.min(1000, Math.max(1, Number(pageSize) || 250));
  const { where, params } = buildListFilters(filters);
  const sortColumn = filters.sortBy === "score" ? "score DESC, updated_at DESC, id DESC" : "updated_at DESC, id DESC";
  let offset = 0;
  for (;;) {
    const rows = db
      .prepare(`SELECT * FROM memories ${where} ORDER BY ${sortColumn} LIMIT ? OFFSET ?`)
      .all(...params, size, offset);
    if (!rows.length) return;
    for (const row of rows) yield rowMemory(row);
    if (rows.length < size) return;
    offset += size;
  }
}

export function collectActiveMemories(filters = {}, pageSize = 250) {
  return [...iterateActiveMemories(filters, pageSize)];
}

export function listFiltered(filters = {}) {
  const limit = Math.min(200, Math.max(1, Number(filters.limit) || 50));
  const offset = Math.max(0, Number(filters.offset) || 0);
  const { where, params } = buildListFilters(filters);
  const sortColumn = filters.sortBy === "score" ? "score DESC, updated_at DESC" : "updated_at DESC";
  return db
    .prepare(`SELECT * FROM memories ${where} ORDER BY ${sortColumn} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
    .map(rowMemory);
}

export function countFiltered(filters = {}) {
  const { where, params } = buildListFilters(filters);
  return Number(db.prepare(`SELECT COUNT(*) AS count FROM memories ${where}`).get(...params)?.count || 0);
}

export function memoryStats(filters = {}) {
  const { where, params } = buildListFilters(filters);
  const todayKey = new Date().toISOString().slice(0, 10);
  const andToday = where ? `${where} AND substr(created_at,1,10) = ?` : "WHERE substr(created_at,1,10) = ?";
  const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM memories ${where}`).get(...params)?.count || 0);
  const today = Number(db.prepare(`SELECT COUNT(*) AS count FROM memories ${andToday}`).get(...params, todayKey)?.count || 0);
  const byKind = {};
  for (const row of db.prepare(`SELECT kind, COUNT(*) AS count FROM memories ${where} GROUP BY kind`).all(...params)) {
    byKind[row.kind] = Number(row.count);
  }
  const bySource = {};
  for (const row of db.prepare(`SELECT source, COUNT(*) AS count FROM memories ${where} GROUP BY source`).all(...params)) {
    bySource[row.source] = Number(row.count);
  }
  const tags = db
    .prepare(
      `SELECT lower(j.value) AS tag, COUNT(*) AS count
       FROM (SELECT tags_json FROM memories ${where}) m, json_each(m.tags_json) j
       GROUP BY lower(j.value)
       ORDER BY count DESC, tag ASC
       LIMIT 10`,
    )
    .all(...params)
    .map((row) => ({ tag: row.tag, count: Number(row.count) }));
  return { total, today, byKind, bySource, tags };
}

export function getMemory(id) {
  return rowMemory(db.prepare("SELECT * FROM memories WHERE id = ?").get(id));
}

export function findByHash(hash, scope) {
  const filter = buildScopeFilter(scope);
  return rowMemory(
    db.prepare(`SELECT * FROM memories WHERE status = 'active' AND hash = ?${filter.sql} LIMIT 1`).get(hash, ...filter.params),
  );
}

export function listActive(scope, limit = 50, offset = 0) {
  const filter = buildScopeFilter(scope);
  return db
    .prepare(
      `SELECT * FROM memories WHERE status = 'active'${filter.sql} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...filter.params, limit, offset)
    .map(rowMemory);
}

export function countActive(scope) {
  const filter = buildScopeFilter(scope);
  return Number(
    db.prepare(`SELECT COUNT(*) AS count FROM memories WHERE status = 'active'${filter.sql}`).get(...filter.params)?.count || 0,
  );
}

export function allActiveMemories(scope) {
  const filter = buildScopeFilter(scope);
  return db
    .prepare(`SELECT * FROM memories WHERE status = 'active'${filter.sql} ORDER BY updated_at DESC`)
    .all(...filter.params)
    .map(rowMemory);
}

export function insert(memory) {
  const scopeUserId = memory.scope?.userId ? String(memory.scope.userId) : null;
  const scopeProjectId = memory.scope?.projectId ? String(memory.scope.projectId) : null;
  db.prepare(
    `INSERT INTO memories (
      id,text,title,kind,source,actor_type,actor_id,
      scope_json,scope_user_id,scope_project_id,
      metadata_json,tags_json,hash,confidence,status,created_at,updated_at,source_event_ids_json,embedding_json,
      url,is_private,memory_type,score,preview,origin_json
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    memory.id,
    memory.text,
    memory.title,
    memory.kind,
    memory.source,
    memory.actor.type,
    memory.actor.id || null,
    JSON.stringify(memory.scope || {}),
    scopeUserId,
    scopeProjectId,
    JSON.stringify(memory.metadata || {}),
    JSON.stringify(memory.tags || []),
    memory.hash,
    memory.confidence,
    memory.status,
    memory.createdAt,
    memory.updatedAt,
    JSON.stringify(memory.sourceEventIds || []),
    memory.embedding ? JSON.stringify(memory.embedding) : null,
    memory.url || null,
    memory.isPrivate ? 1 : 0,
    memory.type || "raw",
    typeof memory.score === "number" ? memory.score : null,
    memory.preview || null,
    memory.origin ? JSON.stringify(memory.origin) : null,
  );
  db.prepare("INSERT INTO memory_fts(memory_id,title,text,tags) VALUES (?,?,?,?)").run(
    memory.id,
    memory.title,
    memory.text,
    (memory.tags || []).join(" "),
  );
}

export function addEvent(type, memory, extra = {}) {
  db.prepare(
    "INSERT INTO events(id,type,memory_id,source_event_id,old_hash,new_hash,actor_json,created_at) VALUES (?,?,?,?,?,?,?,?)",
  ).run(
    randomUUID(),
    type,
    memory?.id || null,
    extra.sourceEventId || null,
    extra.oldHash || null,
    extra.newHash || null,
    JSON.stringify(memory?.actor || extra.actor || {}),
    new Date().toISOString(),
  );
}

export function linkEntities(memory) {
  const names = [...new Set(memory.text.match(/\b[A-Z][A-Za-z0-9_-]{2,}\b/g) || [])].slice(0, 20);
  for (const name of names) {
    const normalized = normalize(name);
    const existing = db.prepare("SELECT * FROM entities WHERE normalized = ?").get(normalized);
    if (existing) {
      const ids = new Set(readJson(existing.linked_memory_ids_json, []));
      ids.add(memory.id);
      db.prepare("UPDATE entities SET linked_memory_ids_json = ? WHERE id = ?").run(JSON.stringify([...ids]), existing.id);
    } else {
      db.prepare("INSERT INTO entities(id,name,normalized,entity_type,linked_memory_ids_json) VALUES (?,?,?,?,?)").run(
        randomUUID(),
        name,
        normalized,
        "concept",
        JSON.stringify([memory.id]),
      );
    }
  }
}

export function loadMemoriesByIds(ids) {
  if (!ids.length) return [];
  const unique = [...new Set(ids)];
  const rows = [];
  for (let index = 0; index < unique.length; index += 500) {
    const chunk = unique.slice(index, index + 500);
    const placeholders = chunk.map(() => "?").join(",");
    rows.push(...db.prepare(`SELECT * FROM memories WHERE id IN (${placeholders})`).all(...chunk));
  }
  return rows.map(rowMemory);
}
