import { writeFile, mkdir } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { collectActiveMemories, countActive, db, databasePathResolved, exportSchemaVersion, iterateActiveMemories } from "./db.mjs";

/** Above this many rows, JSON snapshot is written as chunk files instead of one blob. */
const CHUNK_THRESHOLD = 2000;
const CHUNK_SIZE = 2000;

function githubApi(token, owner, repo) {
  const base = "https://api.github.com/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) + "/contents";
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + token,
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  return { base, headers };
}

async function putContents(base, headers, branch, path, contentBase64, message) {
  async function currentSha() {
    const response = await fetch(base + "/" + path.split("/").map(encodeURIComponent).join("/") + "?ref=" + encodeURIComponent(branch), { headers });
    return response.ok ? (await response.json()).sha : undefined;
  }
  const sha = await currentSha();
  const response = await fetch(base + "/" + path.split("/").map(encodeURIComponent).join("/"), {
    method: "PUT",
    headers,
    body: JSON.stringify({ message, content: contentBase64, branch, ...(sha ? { sha } : {}) }),
  });
  if (!response.ok) throw new Error(`GitHub backup failed (${response.status})`);
}

/**
 * Build a JSON export envelope without materializing every row as one giant
 * intermediate array when chunking is enabled. Small repositories still emit a
 * single memories.json for compatibility.
 */
export function buildExportEnvelope(filters = {}) {
  const exportedAt = new Date().toISOString();
  const total = countActive(filters.scope || {});
  if (total <= CHUNK_THRESHOLD) {
    return {
      schemaVersion: exportSchemaVersion,
      exportedAt,
      memories: collectActiveMemories(filters, 500),
      total,
      chunked: false,
    };
  }
  return {
    schemaVersion: exportSchemaVersion,
    exportedAt,
    total,
    chunked: true,
    chunkSize: CHUNK_SIZE,
    memories: [],
  };
}

export function* iterateExportChunks(filters = {}, chunkSize = CHUNK_SIZE) {
  const size = Math.max(1, Number(chunkSize) || CHUNK_SIZE);
  let batch = [];
  for (const memory of iterateActiveMemories(filters, 250)) {
    batch.push(memory);
    if (batch.length >= size) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}

export async function backupGithub(input) {
  if (!input.token || !input.owner || !input.repo) throw new Error("GitHub backup needs token, owner and repo.");
  const { base, headers } = githubApi(input.token, input.owner, input.repo);
  const branch = input.branch || "main";
  const put = (path, content, message) => putContents(base, headers, branch, path, content, message);

  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const sqlite = await readFile(databasePathResolved);
  const total = countActive({});
  const sqlitePath = input.sqlitePath || "mory/mory.sqlite";
  await put(sqlitePath, sqlite.toString("base64"), "backup: update Mory SQLite repository");

  if (total <= CHUNK_THRESHOLD) {
    const memories = collectActiveMemories({}, 500);
    const jsonSnapshot = JSON.stringify(
      { schemaVersion: exportSchemaVersion, exportedAt: new Date().toISOString(), memories },
      null,
      2,
    );
    const jsonPath = input.jsonPath || "mory/memories.json";
    await put(jsonPath, Buffer.from(jsonSnapshot).toString("base64"), "backup: update Mory JSON snapshot");
    return { sqlitePath, jsonPath, count: total, chunked: false };
  }

  // Large repository: write a manifest + numbered chunk files so GitHub
  // Contents API payloads stay under practical size limits.
  const manifestPath = input.jsonPath || "mory/memories.manifest.json";
  const chunkPrefix = input.chunkPrefix || "mory/memories";
  const chunkPaths = [];
  let index = 0;
  for (const chunk of iterateExportChunks({}, input.chunkSize || CHUNK_SIZE)) {
    index += 1;
    const chunkName = `${chunkPrefix}-${String(index).padStart(5, "0")}.json`;
    const body = JSON.stringify(
      {
        schemaVersion: exportSchemaVersion,
        exportedAt: new Date().toISOString(),
        chunkIndex: index,
        memories: chunk,
      },
      null,
      2,
    );
    await put(chunkName, Buffer.from(body).toString("base64"), `backup: update Mory JSON chunk ${index}`);
    chunkPaths.push(chunkName);
  }
  const manifest = JSON.stringify(
    {
      schemaVersion: exportSchemaVersion,
      exportedAt: new Date().toISOString(),
      total,
      chunkSize: input.chunkSize || CHUNK_SIZE,
      chunkCount: chunkPaths.length,
      chunks: chunkPaths,
    },
    null,
    2,
  );
  await put(manifestPath, Buffer.from(manifest).toString("base64"), "backup: update Mory JSON manifest");
  return { sqlitePath, jsonPath: manifestPath, count: total, chunked: true, chunkCount: chunkPaths.length, chunks: chunkPaths };
}

/** Optional local helper used by CLI/tests to write a paged export to disk. */
export async function writeExportFile(targetPath, filters = {}) {
  const envelope = buildExportEnvelope(filters);
  if (!envelope.chunked) {
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, JSON.stringify(envelope, null, 2) + "\n", "utf8");
    return { path: targetPath, count: envelope.memories.length, chunked: false };
  }
  const dir = targetPath.replace(/\.json$/i, "");
  await mkdir(dir, { recursive: true });
  const chunks = [];
  let count = 0;
  let index = 0;
  for (const chunk of iterateExportChunks(filters)) {
    index += 1;
    const name = `chunk-${String(index).padStart(5, "0")}.json`;
    const path = join(dir, name);
    await writeFile(path, JSON.stringify({ chunkIndex: index, memories: chunk }, null, 2) + "\n", "utf8");
    chunks.push(name);
    count += chunk.length;
  }
  await writeFile(
    join(dir, "manifest.json"),
    JSON.stringify({ schemaVersion: exportSchemaVersion, exportedAt: new Date().toISOString(), total: count, chunks }, null, 2) + "\n",
    "utf8",
  );
  return { path: join(dir, "manifest.json"), count, chunked: true, chunks };
}
