import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { randomInt } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { spawn } from "node:child_process";

const port = randomInt(21000, 26000);
const token = "smoke-test-token";
let dataDir;
let webDist;
let processHandle;
const base = `http://127.0.0.1:${port}`;

async function request(path, options = {}) {
  const response = await fetch(base + path, { ...options, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...options.headers } });
  const body = await response.json();
  assert.equal(response.ok, true, `${response.status}: ${JSON.stringify(body)}`);
  return body;
}

async function rawRequest(path, options = {}) {
  const response = await fetch(base + path, options);
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body, headers: response.headers };
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try { if ((await fetch(base + "/health")).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("API did not start in time");
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "mory-smoke-"));
  webDist = join(dataDir, "web");
  await mkdir(join(webDist, "assets"), { recursive: true });
  await writeFile(join(webDist, "index.html"), "<!doctype html><title>mory</title>", "utf8");
  await writeFile(join(webDist, "assets", "app.js"), "console.log('mory')", "utf8");
  await writeFile(join(dataDir, "secret.txt"), "must-not-leak", "utf8");
  processHandle = spawn(process.execPath, ["apps/api/server.mjs"], {
    env: {
      ...process.env,
      MORY_PORT: String(port),
      MORY_API_TOKEN: token,
      MORY_DATABASE: join(dataDir, "mory.sqlite"),
      MORY_WEB_DIST: webDist,
    },
    stdio: "ignore",
  });
  await waitForServer();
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

test("memory lifecycle and export/import contract", async () => {
  const health = await request("/health", { method: "GET" });
  assert.equal(health.schemaVersion, 3);
  const remembered = await request("/v1/memories/remember", { method: "POST", body: JSON.stringify({ text: "The Mory smoke test remembers durable project context for future agents.", source: "test", scope: { projectId: "smoke" } }) });
  assert.equal(remembered.addedCount, 1);
  const memoryId = remembered.memories[0].id;

  const context = await request("/v1/context", { method: "POST", body: JSON.stringify({ query: "durable project context", scope: { projectId: "smoke" } }) });
  assert.match(context.context, /durable project context/);

  const exported = await request("/v1/export", { method: "GET" });
  assert.equal(exported.memories.length, 1);
  assert.equal(exported.memories[0].id, memoryId);

  const found = await request(`/v1/memories/${memoryId}`, { method: "GET" });
  assert.equal(found.memory.id, memoryId);
  const originalHash = found.memory.hash;
  const updated = await request(`/v1/memories/${memoryId}`, { method: "PATCH", body: JSON.stringify({ text: "The Mory smoke test was edited and persisted through the update API." }) });
  assert.equal(updated.memory.text, "The Mory smoke test was edited and persisted through the update API.");
  assert.notEqual(updated.memory.hash, originalHash);
  const reloaded = await request(`/v1/memories/${memoryId}`, { method: "GET" });
  assert.equal(reloaded.memory.text, updated.memory.text);
  await request(`/v1/memories/${memoryId}`, { method: "DELETE" });
  const listed = await request("/v1/memories", { method: "GET" });
  assert.equal(listed.total, 0);
});

test("runtime-config only reveals a session token to trusted browser contexts", async () => {
  const denied = await rawRequest("/runtime-config");
  assert.equal(denied.status, 403);
  assert.equal(denied.body.token, undefined);

  const crossSite = await rawRequest("/runtime-config", {
    headers: {
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    },
  });
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.body.token, undefined);

  const allowed = await rawRequest("/runtime-config", {
    headers: {
      origin: base,
      "sec-fetch-site": "same-origin",
    },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.apiUrl, base);
  assert.ok(typeof allowed.body.token === "string" && allowed.body.token.length >= 32);
  assert.notEqual(allowed.body.token, token);

  const sessionAuth = await fetch(base + "/v1/memories", {
    headers: { authorization: `Bearer ${allowed.body.token}` },
  });
  assert.equal(sessionAuth.status, 200);

  const forged = await fetch(base + "/v1/memories", {
    headers: { authorization: "Bearer not-a-real-token" },
  });
  assert.equal(forged.status, 401);
});

test("static files cannot escape the web dist directory", async () => {
  const index = await rawRequest("/");
  assert.equal(index.status, 200);
  assert.match(String(index.body), /mory/);

  const asset = await rawRequest("/assets/app.js");
  assert.equal(asset.status, 200);
  assert.match(String(asset.body), /console\.log/);

  for (const attack of [
    "/../secret.txt",
    "/%2e%2e/secret.txt",
    "/assets/../../secret.txt",
    "/..%2fsecret.txt",
    "/....//secret.txt",
  ]) {
    const result = await rawRequest(attack);
    assert.notEqual(result.status, 200, `path escape should fail: ${attack}`);
    assert.ok(!String(result.body).includes("must-not-leak"), `secret leaked via ${attack}`);
  }
});

test("hash dedup and scope stay exact under SQL lookups", async () => {
  const payload = {
    title: "Scoped memory",
    text: "SQLite remains the local source of truth for scoped project alpha.",
    kind: "note",
    source: "test",
    scope: { projectId: "alpha" },
  };

  const first = await request("/v1/memories", { method: "POST", body: JSON.stringify(payload) });
  assert.equal(first.duplicate, false);

  const dup = await request("/v1/memories", { method: "POST", body: JSON.stringify(payload) });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.memory.id, first.memory.id);

  const otherScope = await request("/v1/memories", {
    method: "POST",
    body: JSON.stringify({ ...payload, scope: { projectId: "beta" } }),
  });
  assert.equal(otherScope.duplicate, false);
  assert.notEqual(otherScope.memory.id, first.memory.id);

  const alphaList = await request("/v1/memories?projectId=alpha&limit=50");
  assert.equal(alphaList.memories.some((memory) => memory.id === first.memory.id), true);
  assert.equal(alphaList.memories.some((memory) => memory.id === otherScope.memory.id), false);
  assert.equal(alphaList.total >= 1, true);

  const betaList = await request("/v1/memories?projectId=beta&limit=50");
  assert.equal(betaList.memories.some((memory) => memory.id === otherScope.memory.id), true);
  assert.equal(betaList.memories.some((memory) => memory.id === first.memory.id), false);

  const searchScoped = await request("/v1/memories/search", {
    method: "POST",
    body: JSON.stringify({ query: "source of truth", scope: { projectId: "alpha" }, limit: 10 }),
  });
  assert.equal(searchScoped.results.some((item) => item.memory.id === first.memory.id), true);
  assert.equal(searchScoped.results.some((item) => item.memory.id === otherScope.memory.id), false);

  await request(`/v1/memories/${first.memory.id}`, { method: "DELETE" });
  await request(`/v1/memories/${otherScope.memory.id}`, { method: "DELETE" });
});

test("reconcile applies merged state without wiping unrelated local work", async () => {
  const keep = await request("/v1/memories", {
    method: "POST",
    body: JSON.stringify({
      title: "Local keep",
      text: "A local memory that must survive remote reconcile pruning rules.",
      kind: "note",
      source: "test",
      scope: { projectId: "reconcile" },
    }),
  });
  const doomed = await request("/v1/memories", {
    method: "POST",
    body: JSON.stringify({
      title: "Local doomed",
      text: "This one is explicitly tombstoned by the reconcile payload.",
      kind: "note",
      source: "test",
      scope: { projectId: "reconcile" },
    }),
  });

  const remoteNew = {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Remote merged",
    text: "Remote memory arriving through GitHub merge reconcile.",
    kind: "note",
    source: "github",
    tags: ["remote"],
    metadata: { origin: "github-merge" },
    hash: "remote-merged-hash",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const reconciled = await request("/v1/memories/reconcile", {
    method: "POST",
    body: JSON.stringify({
      memories: [remoteNew],
      deleteIds: [doomed.memory.id],
      prune: true,
    }),
  });
  assert.equal(reconciled.inserted, 1);
  assert.ok(reconciled.deleted >= 2);

  const survivors = await request("/v1/memories?projectId=reconcile&limit=50");
  assert.equal(survivors.memories.some((memory) => memory.id === doomed.memory.id), false);
  assert.equal(survivors.memories.some((memory) => memory.id === remoteNew.id), false);

  const remoteListed = await request("/v1/memories?limit=50");
  assert.equal(remoteListed.memories.some((memory) => memory.id === remoteNew.id), true);
  assert.equal(remoteListed.memories.some((memory) => memory.id === keep.memory.id), false);

  await request(`/v1/memories/${remoteNew.id}`, { method: "DELETE" });
});

test("wire fields survive API round-trip", async () => {
  const created = await request("/v1/memories", {
    method: "POST",
    body: JSON.stringify({
      title: "Field preserve",
      text: "Round-trip private origin url and score fields through the local API.",
      kind: "bookmark",
      source: "manual",
      url: "https://example.com/mory",
      isPrivate: true,
      type: "raw",
      score: 77,
      preview: "Round-trip private origin...",
      origin: { deviceId: "device-1", deviceName: "Test Device" },
      scope: { projectId: "fields" },
      tags: ["roundtrip"],
    }),
  });
  assert.equal(created.duplicate, false);

  const reloaded = await request(`/v1/memories/${created.memory.id}`);
  assert.equal(reloaded.memory.url, "https://example.com/mory");
  assert.equal(reloaded.memory.isPrivate, true);
  assert.equal(reloaded.memory.score, 77);
  assert.equal(reloaded.memory.preview, "Round-trip private origin...");
  assert.deepEqual(reloaded.memory.origin, { deviceId: "device-1", deviceName: "Test Device" });

  const exported = await request("/v1/export");
  const found = exported.memories.find((memory) => memory.id === created.memory.id);
  assert.ok(found);
  assert.equal(found.isPrivate, true);
  assert.equal(found.url, "https://example.com/mory");
  assert.equal(exported.schemaVersion, 2);

  await request(`/v1/memories/${created.memory.id}`, { method: "DELETE" });
});

test("MCP stdio exposes the memory tools", async () => {
  const mcp = spawn(process.execPath, ["packages/mory-runtime/src/cli.mjs", "mcp"], { env: { ...process.env, MORY_API_URL: base, MORY_API_TOKEN: token }, stdio: ["pipe", "pipe", "ignore"] });
  const output = new Promise((resolve) => { let text = ""; mcp.stdout.on("data", (chunk) => { text += chunk.toString(); }); mcp.on("close", () => resolve(text)); });
  mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
  mcp.stdin.end();
  const messages = (await output).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(messages[0].result.serverInfo.name, "mory");
  assert.ok(messages[1].result.tools.some((tool) => tool.name === "mory_context"));
});
