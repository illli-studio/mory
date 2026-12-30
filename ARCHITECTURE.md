# Mory Architecture

Mory is a **local-first personal memory operating system**: a Node API + web
console + CLI/MCP runtime that capture, store, search, and optionally sync
durable memories for humans and agents.

This document describes the **current implementation**, not a future Rust/Tauri
roadmap.

---

## Repository layout

```text
apps/
  api/                     Local HTTP API (Node 22 + node:sqlite)
    server.mjs             Routing, auth, static web serving
    lib/db.mjs             Schema, migrations, SQL query layer
    lib/search.mjs         FTS5 + LIKE candidates + optional embeddings
    lib/query-match.mjs    Shared multi-term AND matching (list q / search)
    lib/extract.mjs        LLM/local memory extraction + secret redaction
    lib/backup.mjs         Paged export envelope + GitHub chunk backup
    lib/security.mjs       Token auth, browser trust, path containment
  web/                     React 19 + Vite + Tailwind 4 console
    src/mory-key.ts        GitHub key sessions and memory access
    src/components/        Key entry, sharing and sandboxed spaces

packages/
  memory-core/             Shared MemoryObject model + toApi/fromApi converters
  memory-client/           Thin TypeScript SDK (published into runtime client/)
  mory-runtime/            npm package @illli-studio/mory
    src/cli.mjs            init/start/stop/export/import/mcp/doctor/status
    src/mcp.mjs            MCP stdio server (mory_remember/search/context/…)

tests/                     node:test API/CLI/security suites
```

---

## Runtime shapes

### Full local runtime (`mory start`)

```text
MCP agents       ──┬──►  HTTP API 127.0.0.1:8787  ──►  SQLite (~/.mory/mory.sqlite)
CLI / SDK        ──┘         │
                             ├── FTS5 + LIKE search
                             ├── optional LLM extract / embeddings
                             └── GitHub backup (SQLite file + JSON/chunks)
```

- Master API token lives in `~/.mory/config.json` (CLI/MCP).
- Web UI is served from the same process when `MORY_WEB_DIST` / bundle `web/`
  is present.

### Static web mode (Cloudflare Pages)

The web app opens GitHub spaces through Mory keys or shared links. It does not use the local SQLite API or an IndexedDB memory store.

---

## Core principles

| Principle | How it is implemented |
| --- | --- |
| Storage | CLI and MCP use SQLite. Web spaces use GitHub. |
| Append-oriented events | `raw_events` + `events` log; tombstone deletes (`status='deleted'`) |
| Content-addressed dedupe | SHA-256 `hash` + unique lookup in same scope |
| Sync-optional | GitHub/Gitee are backup/transport, not the runtime DB |
| Secret hygiene | LLM extract redacts keys/tokens before outbound calls |
| Large-repo safe | SQL paging, virtualized feed, chunked export/backup |

---

## Storage (SQLite schema v3)

Primary table `memories` (wire fields map 1:1 with `@mory/memory-core`):

| Column | Wire field | Notes |
| --- | --- | --- |
| `id` | `id` | UUID |
| `text` / `title` | `text` / `title` | body + display title |
| `hash` | `hash` | content hash for dedupe |
| `created_at` | `createdAt` / `capturedAt` | capture timestamp |
| `updated_at` | `updatedAt` | last write |
| `scope_json` + `scope_user_id` / `scope_project_id` | `scope` | indexed scope filter |
| `tags_json`, `metadata_json` | `tags`, `metadata` | |
| `url`, `is_private`, `memory_type`, `score`, `preview`, `origin_json` | optional wire fields | |
| `embedding_json` | optional vector | when embedding API configured |

Supporting tables: `raw_events`, `events`, `relations`, `entities`,
`memory_fts` (FTS5), `schema_meta`.

Indexes: `(status, hash)`, `(status, updated_at)`, scope + status + updated_at.

**Migrations:** `migrateSchema()` adds missing columns (scope, url, privacy,
type, score, preview, origin) and backfills scope ids from `scope_json`.

---

## HTTP API (selected)

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | service + DB schemaVersion |
| `GET /runtime-config` | browser-only session token |
| `GET /v1/memories` | list; `q/kind/source/tag/privacy/timeRange/sortBy/limit/offset` |
| `GET /v1/stats` | aggregates (`byKind`, `bySource`, tags) |
| `POST /v1/memories/search` | ranked search (same AND matching + FTS + optional vectors) |
| `POST /v1/context` | prompt-ready context pack |
| `POST /v1/memories/remember` | extract + persist (+ LLM redaction) |
| `POST /v1/memories` / `PATCH` / `GET` / `DELETE` | CRUD with hash dedupe + tombstone |
| `GET /v1/export?limit=&offset=` | paged export envelope |
| `POST /v1/import` | hash-deduped import |
| `POST /v1/memories/reconcile` | desired-state merge (upsert + delete + prune) |
| `POST /v1/backup/github` | SQLite file + JSON or chunk manifest |

Auth: `Authorization: Bearer <token>` on `/v1/*` (master or web session token).

---

## Search

1. Split query into terms (`query-match.mjs`).
2. **AND** match across title/text/tags (shared by list `q` and search).
3. Search additionally unions FTS5 hits for longer terms.
4. Optional embedding cosine blend when `MORY_EMBEDDING_API_KEY` is set.
5. Candidates capped (default 400) — never score the full table in JS.

---

## Web console

| Concern | Implementation |
| --- | --- |
| Entry | Mory key or public share link |
| Runtime | Sandboxed iframe with the Mory SDK |
| Persistence | GitHub repository via the key session |

---

## CLI / MCP (`@illli-studio/mory`)

```text
mory init | start [--background] | stop | status | doctor | token
mory export [path] [--chunked] [--page-size N] [--chunk N]
mory import [path|dir]
mory mcp [--check]
```

Export pages `GET /v1/export?limit=&offset=`. Large/chunked exports write
`chunk-00001.json` + `manifest.json`. Import accepts a single envelope,
manifest, or chunk directory.

MCP tools: `mory_remember`, `mory_search`, `mory_context`, `mory_get`,
`mory_list`, `mory_update`, `mory_forget`.

---

## Security

- API binds `127.0.0.1` only.
- `/runtime-config` fails closed without browser same-origin signals; returns
  session token only (never the master CLI token).
- Static file serving uses `path.relative` containment checks.
- LLM extraction redacts PEM blocks, API keys, JWTs, bearer tokens, etc.
- GitHub PAT: session-scoped by default.

---

## Planned (not implemented yet)

These are **future** packages, not present in the tree today:

- `sync-github` / `sync-webdav` packages
- `connectors` (clipboard/browser/files capture pipeline)
- `memory-indexer` advanced derivations
- OPFS attachment storage
- Desktop agent / browser extension apps

When those land, update this file in the same PR.

---

## Principles to keep when changing the system

1. Never require cloud for local capture or search.
2. Keep wire converters in `memory-core` as the single mapping authority.
3. Prefer SQL-side filters; avoid loading full tables into Node or the browser.
4. Keep export/backup chunk thresholds aligned (API 2000, web sync 500).
5. Add a test for every new security boundary or large-repo path.
