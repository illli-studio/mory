import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { randomInt } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { spawn } from "node:child_process";

const port = randomInt(28000, 32000);
const token = "cli-export-token";
let dataDir;
let processHandle;
let exportDir;
const base = `http://127.0.0.1:${port}`;
const home = join(tmpdir(), `mory-home-${port}`);

async function api(path, options = {}) {
  const response = await fetch(base + path, { ...options, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...options.headers } });
  const body = await response.json();
  assert.equal(response.ok, true, `${response.status}: ${JSON.stringify(body)}`);
  return body;
}

function runCli(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["packages/mory-runtime/src/cli.mjs", ...args], {
      env: {
        ...process.env,
        MORY_HOME: home,
        MORY_API_URL: base,
        MORY_API_TOKEN: token,
        MORY_API_ENTRY: "apps/api/server.mjs",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`cli ${args.join(" ")} failed (${code}): ${err || out}`));
      else resolve(out);
    });
  });
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try { if ((await fetch(base + "/health")).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("API did not start");
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "mory-cli-"));
  exportDir = join(dataDir, "exports");
  await mkdir(exportDir, { recursive: true });
  await mkdir(home, { recursive: true });
  processHandle = spawn(process.execPath, ["apps/api/server.mjs"], {
    env: { ...process.env, MORY_PORT: String(port), MORY_API_TOKEN: token, MORY_DATABASE: join(dataDir, "mory.sqlite") },
    stdio: "ignore",
  });
  await waitForServer();
  // Seed enough rows to force paging past a tiny page size.
  for (let i = 0; i < 5; i += 1) {
    await api("/v1/memories", {
      method: "POST",
      body: JSON.stringify({
        title: `Export sample ${i}`,
        text: `Body for export sample ${i}`,
        kind: "note",
        source: "manual",
        scope: { projectId: "cli" },
      }),
    });
  }
});

after(async () => {
  if (processHandle && processHandle.exitCode === null && processHandle.signalCode === null) {
    await new Promise((resolve) => {
      processHandle.once("exit", resolve);
      processHandle.kill();
    });
  }
  await rm(dataDir, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

test("mory export writes a single file for small repositories", async () => {
  const out = join(exportDir, "single.json");
  const log = await runCli(["export", out, "--page-size", "2", "--chunk", "100"]);
  assert.match(log, /Exported \d+ memories/);
  const parsed = JSON.parse(await readFile(out, "utf8"));
  assert.ok(Array.isArray(parsed.memories));
  assert.equal(parsed.memories.length >= 5, true);
  assert.equal(parsed.total, parsed.memories.length);
});

test("mory export --chunked writes manifest + pages", async () => {
  const out = join(exportDir, "chunked.json");
  const log = await runCli(["export", out, "--chunked", "--page-size", "2", "--chunk", "2"]);
  assert.match(log, /chunks/i);
  const dir = join(exportDir, "chunked");
  const files = (await readdir(dir)).sort();
  assert.ok(files.includes("manifest.json"));
  assert.ok(files.some((name) => name.startsWith("chunk-")));
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  assert.ok(manifest.chunks.length >= 2);
  assert.equal(manifest.total >= 5, true);
  let loaded = 0;
  for (const name of manifest.chunks) {
    const chunk = JSON.parse(await readFile(join(dir, name), "utf8"));
    loaded += chunk.memories.length;
  }
  assert.equal(loaded, manifest.total);
});

test("mory import accepts chunked export directory", async () => {
  const dir = join(exportDir, "chunked");
  const log = await runCli(["import", dir]);
  assert.match(log, /Imported \d+ memories/);
  // Everything is already present, so mostly duplicates.
  assert.match(log, /skipped \d+ duplicates/);
});
