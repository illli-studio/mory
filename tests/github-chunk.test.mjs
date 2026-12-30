import assert from "node:assert/strict";
import test from "node:test";

// Pure contract for chunked GitHub sync (mirrors apps/web/src/github-sync.ts).
const CHUNK_THRESHOLD = 500;
const CHUNK_SIZE = 500;

function chunkPathForIndex(memoriesPath, index) {
  const base = memoriesPath.replace(/\.json$/i, "");
  return `${base}-${String(index).padStart(5, "0")}.json`;
}

function splitChunks(memories, size = CHUNK_SIZE) {
  const chunks = [];
  for (let i = 0; i < memories.length; i += size) chunks.push(memories.slice(i, i + size));
  return chunks.length ? chunks : [[]];
}

test("chunkPathForIndex derives numbered files from memories.json", () => {
  assert.equal(chunkPathForIndex("mory/memories.json", 1), "mory/memories-00001.json");
  assert.equal(chunkPathForIndex("mory/memories.json", 12), "mory/memories-00012.json");
  assert.equal(chunkPathForIndex("data/sync.json", 3), "data/sync-00003.json");
});

test("splitChunks produces contiguous groups under the threshold", () => {
  const items = Array.from({ length: 1200 }, (_, i) => ({ id: i }));
  const chunks = splitChunks(items);
  assert.equal(chunks.length, Math.ceil(1200 / CHUNK_SIZE));
  assert.equal(chunks.reduce((n, c) => n + c.length, 0), 1200);
  assert.equal(chunks[0][0].id, 0);
  assert.equal(chunks[chunks.length - 1].at(-1).id, 1199);
});

test("small repositories stay single-file (at or below threshold)", () => {
  const items = Array.from({ length: CHUNK_THRESHOLD }, (_, i) => ({ id: i }));
  assert.equal(items.length <= CHUNK_THRESHOLD, true);
  assert.equal(splitChunks(items, CHUNK_THRESHOLD).length, 1);
});
