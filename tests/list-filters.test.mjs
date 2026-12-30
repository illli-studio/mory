import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { randomInt } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { spawn } from "node:child_process";

const port = randomInt(27000, 31000);
const token = "filter-test-token";
let dataDir;
let processHandle;
const base = `http://127.0.0.1:${port}`;

async function request(path, options = {}) {
  const response = await fetch(base + path, { ...options, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...options.headers } });
  const body = await response.json();
  assert.equal(response.ok, true, `${response.status}: ${JSON.stringify(body)}`);
  return body;
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try { if ((await fetch(base + "/health")).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("API did not start in time");
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "mory-filter-"));
  processHandle = spawn(process.execPath, ["apps/api/server.mjs"], {
    env: { ...process.env, MORY_PORT: String(port), MORY_API_TOKEN: token, MORY_DATABASE: join(dataDir, "mory.sqlite") },
    stdio: "ignore",
  });
  await waitForServer();
  await request("/v1/memories", {
    method: "POST",
    body: JSON.stringify({ title: "Note alpha", text: "SQLite source of truth alpha", kind: "note", source: "manual", tags: ["alpha", "db"], scope: { projectId: "p1" } }),
  });
  await request("/v1/memories", {
    method: "POST",
    body: JSON.stringify({ title: "Bill beta", text: "Hosting bill for beta project", kind: "bill", source: "manual", tags: ["billing"], scope: { projectId: "p1" } }),
  });
  await request("/v1/memories", {
    method: "POST",
    body: JSON.stringify({ title: "Private note", text: "Secret planning note", kind: "note", source: "manual", isPrivate: true, tags: ["private"], scope: { projectId: "p1" } }),
  });
});

after(async () => {
  if (processHandle && processHandle.exitCode === null && processHandle.signalCode === null) {
    await new Promise((resolve) => {
      processHandle.once("exit", resolve);
      processHandle.kill();
    });
  }
  await rm(dataDir, { recursive: true, force: true });
});

test("list endpoint filters by kind, tag, privacy, and query in SQL", async () => {
  const notes = await request("/v1/memories?kind=note&limit=50");
  assert.equal(notes.memories.every((memory) => memory.kind === "note"), true);
  assert.ok(notes.total >= 2);

  const bills = await request("/v1/memories?kind=bill&limit=50");
  assert.equal(bills.total >= 1, true);
  assert.equal(bills.memories.some((memory) => memory.kind === "bill"), true);

  const tagged = await request("/v1/memories?tag=alpha&limit=50");
  assert.equal(tagged.total, 1);
  assert.match(tagged.memories[0].title, /alpha/i);

  const privateOnly = await request("/v1/memories?privacy=private&limit=50");
  assert.equal(privateOnly.total, 1);
  assert.equal(privateOnly.memories[0].isPrivate, true);

  const query = await request("/v1/memories?q=source%20of%20truth&limit=50");
  assert.equal(query.total, 1);
  assert.match(query.memories[0].text, /source of truth/i);

  const scoped = await request("/v1/memories?projectId=p1&kind=note&limit=50");
  assert.equal(scoped.memories.every((memory) => memory.kind === "note"), true);
});

test("stats endpoint returns aggregates for filters", async () => {
  const all = await request("/v1/stats");
  assert.ok(all.stats.total >= 3);
  assert.ok(all.stats.byKind.note >= 2);
  assert.ok(all.stats.tags.length >= 1);

  const notesOnly = await request("/v1/stats?kind=note");
  assert.ok(notesOnly.stats.total >= 2);
  assert.equal(notesOnly.stats.byKind.bill, undefined);
});

test("timeRange filters on capture time (created_at), not wall-clock import", async () => {
  const past = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
  const created = await request("/v1/memories", {
    method: "POST",
    body: JSON.stringify({
      title: "Old captured note",
      text: "Captured forty days ago and must stay out of week filter",
      kind: "note",
      source: "manual",
      createdAt: past,
      updatedAt: past,
      scope: { projectId: "time" },
    }),
  });
  assert.equal(created.duplicate, false);
  assert.equal(created.memory.createdAt, past);

  const week = await request("/v1/memories?timeRange=week&projectId=time&limit=50");
  assert.equal(week.memories.some((memory) => memory.id === created.memory.id), false);

  const all = await request("/v1/memories?projectId=time&limit=50");
  assert.equal(all.memories.some((memory) => memory.id === created.memory.id), true);

  const today = new Date().toISOString();
  const fresh = await request("/v1/memories", {
    method: "POST",
    body: JSON.stringify({
      title: "Captured today",
      text: "Captured now and should appear in today filter",
      kind: "note",
      source: "manual",
      createdAt: today,
      scope: { projectId: "time" },
    }),
  });
  const todayList = await request("/v1/memories?timeRange=today&projectId=time&limit=50");
  assert.equal(todayList.memories.some((memory) => memory.id === fresh.memory.id), true);

  await request(`/v1/memories/${created.memory.id}`, { method: "DELETE" });
  await request(`/v1/memories/${fresh.memory.id}`, { method: "DELETE" });
});

test("export supports limit/offset paging for large repositories", async () => {
  const full = await request("/v1/export");
  assert.equal(full.paged, false);
  assert.ok(Array.isArray(full.memories));
  assert.ok(full.total >= full.memories.length);

  const page1 = await request("/v1/export?limit=1&offset=0");
  assert.equal(page1.paged, true);
  assert.equal(page1.limit, 1);
  assert.equal(page1.memories.length, 1);

  if (page1.total > 1) {
    const page2 = await request("/v1/export?limit=1&offset=1");
    assert.equal(page2.memories.length, 1);
    assert.notEqual(page2.memories[0].id, page1.memories[0].id);
  }
});

test("search and list q agree on multi-term AND matching", async () => {
  await request("/v1/memories", {
    method: "POST",
    body: JSON.stringify({
      title: "Agreement fixture",
      text: "alpha beta only together appear in this note",
      kind: "note",
      source: "manual",
      scope: { projectId: "agree" },
    }),
  });
  const listHit = await request("/v1/memories?q=alpha%20beta&projectId=agree&limit=20");
  assert.equal(listHit.memories.length, 1);
  const listMiss = await request("/v1/memories?q=alpha%20missingterm&projectId=agree&limit=20");
  assert.equal(listMiss.memories.length, 0);

  const searchHit = await request("/v1/memories/search", {
    method: "POST",
    body: JSON.stringify({ query: "alpha beta", scope: { projectId: "agree" }, limit: 10 }),
  });
  assert.equal(searchHit.results.length, 1);
  const searchMiss = await request("/v1/memories/search", {
    method: "POST",
    body: JSON.stringify({ query: "alpha missingterm", scope: { projectId: "agree" }, limit: 10 }),
  });
  assert.equal(searchMiss.results.length, 0);
});
