import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { backupGithub, buildExportEnvelope } from "./lib/backup.mjs";
import {
  actor,
  addEvent,
  allActiveMemories,
  collectActiveMemories,
  countActive,
  countFiltered,
  db,
  exportSchemaVersion,
  findByHash,
  getMemory,
  insert,
  linkEntities,
  listActive,
  listFiltered,
  makeMemory,
  memoryStats,
  schemaVersion,
} from "./lib/db.mjs";
import { extract, messageText } from "./lib/extract.mjs";
import { embed, search } from "./lib/search.mjs";
import {
  authorized,
  isPathInside,
  isTrustedBrowserContext,
  send,
  webSessionToken,
} from "./lib/security.mjs";

const port = Number(process.env.MORY_PORT || 8787);
const webDist = process.env.MORY_WEB_DIST ? resolve(process.env.MORY_WEB_DIST) : undefined;

async function sendWeb(response, pathname) {
  if (!webDist) return false;
  let decodedPath = pathname;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decodedPath.includes("\0")) return false;
  const relativePath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  if (!relativePath || relativePath.includes("\0")) return false;
  const safePath = resolve(webDist, relativePath);
  if (!isPathInside(webDist, safePath)) return false;
  try {
    const body = await readFile(safePath);
    const type = safePath.endsWith(".html")
      ? "text/html; charset=utf-8"
      : safePath.endsWith(".js")
        ? "text/javascript; charset=utf-8"
        : safePath.endsWith(".css")
          ? "text/css; charset=utf-8"
          : safePath.endsWith(".svg")
            ? "image/svg+xml"
            : "application/octet-stream";
    response.writeHead(200, {
      "content-type": type,
      "cache-control": safePath.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable",
    });
    response.end(body);
    return true;
  } catch {
    if (pathname !== "/" && !pathname.includes(".")) return sendWeb(response, "/");
    return false;
  }
}

async function requestBody(request) {
  const maxBytes = 2 * 1024 * 1024;
  if (Number(request.headers["content-length"] || 0) > maxBytes) {
    throw new Error("request body exceeds 2 MiB limit");
  }
  let raw = "";
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("request body exceeds 2 MiB limit");
    raw += chunk;
  }
  return raw ? JSON.parse(raw) : {};
}

function reply(response, status, result) {
  send(response, status, result, port);
}

const server = createServer(async (request, response) => {
  if (request.method === "OPTIONS") return reply(response, 204, {});
  const url = new URL(request.url, "http://localhost");

  if (url.pathname === "/health") {
    return reply(response, 200, {
      ok: true,
      service: "mory-api",
      storage: "sqlite",
      schemaVersion,
      search: "fts5+like+optional-vector",
    });
  }

  if (url.pathname === "/runtime-config") {
    if (!isTrustedBrowserContext(request, port)) {
      return reply(response, 403, { error: "runtime-config is only available to the local browser console" });
    }
    return reply(response, 200, { apiUrl: `http://127.0.0.1:${port}`, token: webSessionToken });
  }

  if (request.method === "GET" && !url.pathname.startsWith("/v1/") && (await sendWeb(response, url.pathname))) return;
  if (!authorized(request)) return reply(response, 401, { error: "invalid token" });

  try {
    if (request.method === "GET" && url.pathname === "/v1/stats") {
      const filters = {
        scope: {
          userId: url.searchParams.get("userId") || undefined,
          projectId: url.searchParams.get("projectId") || undefined,
        },
        kind: url.searchParams.get("kind") || undefined,
        source: url.searchParams.get("source") || undefined,
        privacy: url.searchParams.get("privacy") || undefined,
        tag: url.searchParams.get("tag") || undefined,
        timeRange: url.searchParams.get("timeRange") || undefined,
        query: url.searchParams.get("q") || undefined,
      };
      return reply(response, 200, { stats: memoryStats(filters) });
    }

    if (request.method === "GET" && url.pathname === "/v1/memories") {
      const filters = {
        scope: {
          userId: url.searchParams.get("userId") || undefined,
          projectId: url.searchParams.get("projectId") || undefined,
        },
        kind: url.searchParams.get("kind") && url.searchParams.get("kind") !== "all" ? url.searchParams.get("kind") : undefined,
        source: url.searchParams.get("source") && url.searchParams.get("source") !== "all" ? url.searchParams.get("source") : undefined,
        privacy: url.searchParams.get("privacy") && url.searchParams.get("privacy") !== "all" ? url.searchParams.get("privacy") : undefined,
        tag: url.searchParams.get("tag") || undefined,
        timeRange: url.searchParams.get("timeRange") || undefined,
        query: url.searchParams.get("q") || undefined,
        sortBy: url.searchParams.get("sortBy") || undefined,
        limit: Number(url.searchParams.get("limit") || 50),
        offset: Number(url.searchParams.get("offset") || 0),
      };
      const hasFilters = Boolean(filters.kind || filters.source || filters.privacy || filters.tag || filters.timeRange || filters.query || filters.sortBy);
      if (hasFilters) {
        const memories = listFiltered(filters);
        return reply(response, 200, { memories, total: countFiltered(filters), offset: filters.offset, limit: filters.limit });
      }
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 50)));
      const memories = listActive(filters.scope, limit);
      return reply(response, 200, { memories, total: countActive(filters.scope) });
    }

    if (request.method === "POST" && url.pathname === "/v1/memories/search") {
      const input = await requestBody(request);
      return reply(response, 200, { results: await search(input.query || "", input.scope || {}, Number(input.limit || 10)) });
    }

    if (request.method === "POST" && url.pathname === "/v1/context") {
      const input = await requestBody(request);
      const results = await search(input.query || "", input.scope || {}, Number(input.limit || 12));
      const memories = results.map((item) => item.memory);
      return reply(response, 200, {
        query: input.query || "",
        memories,
        context: memories.map((memory) => `- ${memory.text}`).join("\n"),
      });
    }

    if (request.method === "POST" && url.pathname === "/v1/memories/remember") {
      const input = await requestBody(request);
      const text = messageText(input.messages || input.text || input.content);
      if (!text) return reply(response, 400, { error: "messages or text is required" });
      const rawId = randomUUID();
      const scope = input.scope || {};
      db.prepare("INSERT INTO raw_events(id,content,source,actor_json,scope_json,created_at) VALUES (?,?,?,?,?,?)").run(
        rawId,
        text,
        input.source || "agent",
        JSON.stringify(actor(input.actor)),
        JSON.stringify(scope),
        new Date().toISOString(),
      );
      const related = (await search(text, scope, 10)).map((item) => item.memory);
      const extracted = await extract(input, related);
      const added = [];
      const duplicates = [];
      for (const candidate of extracted.candidates) {
        const memory = makeMemory(
          {
            ...candidate,
            source: input.source || "agent",
            actor: actor(input.actor),
            scope,
            metadata: { ...input.metadata, ...candidate.metadata },
            sourceEventIds: [rawId],
            embedding: await embed(candidate.text),
          },
          "agent",
        );
        const duplicate = findByHash(memory.hash, scope);
        if (duplicate) {
          duplicates.push(duplicate);
          continue;
        }
        insert(memory);
        addEvent("ADD", memory, { sourceEventId: rawId });
        linkEntities(memory);
        if (candidate.supersedes) {
          db.prepare("INSERT INTO relations(id,from_memory_id,to_memory_id,type,created_at) VALUES (?,?,?,?,?)").run(
            randomUUID(),
            memory.id,
            candidate.supersedes,
            "supersedes",
            memory.createdAt,
          );
          db.prepare("UPDATE memories SET status = 'superseded', updated_at = ? WHERE id = ?").run(memory.updatedAt, candidate.supersedes);
        }
        added.push(memory);
      }
      return reply(response, 201, {
        eventId: rawId,
        extractor: extracted.extractor,
        memories: added,
        duplicates,
        addedCount: added.length,
      });
    }

    if (request.method === "POST" && url.pathname === "/v1/memories") {
      const memory = makeMemory(await requestBody(request));
      const duplicate = findByHash(memory.hash, memory.scope);
      if (duplicate) return reply(response, 200, { memory: duplicate, duplicate: true });
      const sameId = getMemory(memory.id);
      if (sameId && sameId.status !== "deleted") return reply(response, 200, { memory: sameId, duplicate: true });
      if (sameId?.status === "deleted") {
        db.prepare("DELETE FROM memories WHERE id = ?").run(memory.id);
        db.prepare("DELETE FROM memory_fts WHERE memory_id = ?").run(memory.id);
      }
      insert(memory);
      addEvent("ADD", memory);
      linkEntities(memory);
      return reply(response, 201, { memory, duplicate: false });
    }

    const match = url.pathname.match(/^\/v1\/memories\/([^/]+)$/);
    if (match && request.method === "GET") {
      const memory = getMemory(match[1]);
      return memory ? reply(response, 200, { memory }) : reply(response, 404, { error: "memory not found" });
    }

    if (match && request.method === "PATCH") {
      const current = getMemory(match[1]);
      if (!current) return reply(response, 404, { error: "memory not found" });
      const input = await requestBody(request);
      const nextText = String(input.text || input.content || input.payload?.content || current.text).trim();
      const contentChanged = nextText !== current.text || String(input.title || current.title) !== current.title;
      const next = makeMemory(
        {
          ...current,
          ...input,
          id: current.id,
          text: nextText,
          hash: undefined,
          contentHash: undefined,
          embedding: contentChanged ? await embed(nextText) : current.embedding,
          sourceEventIds: [...current.sourceEventIds, randomUUID()],
        },
        current.source,
      );
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM memory_fts WHERE memory_id = ?").run(current.id);
        db.prepare("DELETE FROM memories WHERE id = ?").run(current.id);
        insert(next);
        addEvent("UPDATE", next, { oldHash: current.hash, newHash: next.hash });
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return reply(response, 200, { memory: next });
    }

    if (match && request.method === "DELETE") {
      const memory = getMemory(match[1]);
      if (!memory) return reply(response, 404, { error: "memory not found" });
      db.prepare("UPDATE memories SET status = 'deleted', updated_at = ? WHERE id = ?").run(new Date().toISOString(), memory.id);
      db.prepare("DELETE FROM memory_fts WHERE memory_id = ?").run(memory.id);
      addEvent("DELETE", memory);
      return reply(response, 200, { ok: true });
    }

    if (request.method === "GET" && url.pathname === "/v1/export") {
      const limitParam = url.searchParams.get("limit");
      const offsetParam = url.searchParams.get("offset");
      // Full export by default. When limit is set, return a paged slice so
      // large repositories can be drained without loading everything at once.
      if (limitParam !== null) {
        const limit = Math.min(2000, Math.max(1, Number(limitParam) || 200));
        const offset = Math.max(0, Number(offsetParam) || 0);
        const memories = listFiltered({ limit, offset });
        return reply(response, 200, {
          schemaVersion: exportSchemaVersion,
          exportedAt: new Date().toISOString(),
          memories,
          total: countFiltered({}),
          offset,
          limit,
          paged: true,
        });
      }
      const envelope = buildExportEnvelope({});
      if (!envelope.chunked) {
        return reply(response, 200, {
          schemaVersion: envelope.schemaVersion,
          exportedAt: envelope.exportedAt,
          memories: envelope.memories,
          total: envelope.total,
          paged: false,
        });
      }
      // Chunked full export: stream pages from SQL without one giant array.
      const memories = collectActiveMemories({}, 500);
      return reply(response, 200, {
        schemaVersion: envelope.schemaVersion,
        exportedAt: envelope.exportedAt,
        memories,
        total: envelope.total,
        paged: false,
        note: "prefer ?limit= paging for very large exports",
      });
    }

    if (request.method === "POST" && url.pathname === "/v1/memories/reconcile") {
      const input = await requestBody(request);
      if (!Array.isArray(input.memories)) return reply(response, 400, { error: "memories array is required" });
      const deleteIds = Array.isArray(input.deleteIds) ? input.deleteIds.map(String) : [];
      const prune = Boolean(input.prune);
      const desired = new Map();
      for (const item of input.memories.slice(0, 50000)) {
        const memory = makeMemory(item);
        desired.set(memory.id, memory);
      }

      let inserted = 0;
      let updated = 0;
      let deleted = 0;
      db.exec("BEGIN");
      try {
        for (const memory of desired.values()) {
          const existing = getMemory(memory.id);
          if (!existing) {
            insert(memory);
            addEvent("IMPORT", memory);
            linkEntities(memory);
            inserted += 1;
            continue;
          }
          if (existing.hash === memory.hash && existing.status === "active") continue;
          db.prepare("DELETE FROM memory_fts WHERE memory_id = ?").run(memory.id);
          db.prepare("DELETE FROM memories WHERE id = ?").run(memory.id);
          insert(memory);
          addEvent("UPDATE", memory, { oldHash: existing.hash, newHash: memory.hash });
          updated += 1;
        }

        const pendingDeletes = new Set(deleteIds);
        if (prune) {
          for (const memory of allActiveMemories({})) {
            if (desired.has(memory.id)) continue;
            pendingDeletes.add(memory.id);
          }
        }
        for (const id of pendingDeletes) {
          if (desired.has(id)) continue;
          const existing = getMemory(id);
          if (!existing || existing.status === "deleted") continue;
          db.prepare("UPDATE memories SET status = 'deleted', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
          db.prepare("DELETE FROM memory_fts WHERE memory_id = ?").run(id);
          addEvent("DELETE", existing);
          deleted += 1;
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return reply(response, 200, { inserted, updated, deleted, desiredCount: desired.size });
    }

    if (request.method === "POST" && url.pathname === "/v1/import") {
      const input = await requestBody(request);
      if (!Array.isArray(input.memories)) return reply(response, 400, { error: "memories array is required" });
      const added = [];
      const duplicates = [];
      db.exec("BEGIN");
      try {
        for (const item of input.memories.slice(0, 10000)) {
          const memory = makeMemory(item);
          const duplicate = findByHash(memory.hash, memory.scope);
          if (duplicate) {
            duplicates.push(duplicate.id);
            continue;
          }
          const existing = getMemory(memory.id);
          if (existing && existing.status !== "deleted") {
            duplicates.push(memory.id);
            continue;
          }
          if (existing?.status === "deleted") {
            db.prepare("DELETE FROM memories WHERE id = ?").run(memory.id);
            db.prepare("DELETE FROM memory_fts WHERE memory_id = ?").run(memory.id);
          }
          insert(memory);
          addEvent("IMPORT", memory);
          linkEntities(memory);
          added.push(memory);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return reply(response, 201, { addedCount: added.length, duplicateCount: duplicates.length, memories: added });
    }

    if (request.method === "POST" && url.pathname === "/v1/backup/github") {
      return reply(response, 200, await backupGithub(await requestBody(request)));
    }

    return reply(response, 404, { error: "not found" });
  } catch (error) {
    return reply(response, 400, { error: error instanceof Error ? error.message : "bad request" });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Mory API listening on http://127.0.0.1:${port} (${process.env.MORY_DATABASE || "./data/mory.sqlite"})`);
});
