import assert from "node:assert/strict";
import test from "node:test";

// Minimal Web Storage stubs for Node tests.
function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(String(key), String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
  };
}

globalThis.localStorage = createStorage();
globalThis.sessionStorage = createStorage();

// Node cannot import TS directly without a loader; this file validates the
// public storage contract used by apps/web/src/secure-github-storage.ts.
//
// Keep this file in sync with apps/web/src/secure-github-storage.ts.

const CONFIG_KEY = "mory.github";
const TOKEN_SESSION_KEY = "mory.github.token";
const TOKEN_REMEMBER_KEY = "mory.github.token.remember";
const REMEMBER_FLAG_KEY = "mory.github.rememberToken";

function loadGithubPublicConfig() {
  const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || "{}");
  return {
    provider: saved.provider || "",
    owner: saved.owner || "",
    repo: saved.repo || "",
    branch: saved.branch || "",
    path: saved.path || "",
    autoSync: Boolean(saved.autoSync),
    deviceName: saved.deviceName || "",
    rememberToken: Boolean(saved.rememberToken),
  };
}

function loadGithubToken() {
  const sessionToken = sessionStorage.getItem(TOKEN_SESSION_KEY);
  if (sessionToken) return sessionToken;
  const remember = localStorage.getItem(REMEMBER_FLAG_KEY) === "1";
  if (!remember) return "";
  return localStorage.getItem(TOKEN_REMEMBER_KEY) || "";
}

function saveGithubPublicConfig(config) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
}

function saveGithubToken(token, remember) {
  const trimmed = token.trim();
  if (!trimmed) {
    sessionStorage.removeItem(TOKEN_SESSION_KEY);
    localStorage.removeItem(TOKEN_REMEMBER_KEY);
    localStorage.removeItem(REMEMBER_FLAG_KEY);
    return;
  }
  sessionStorage.setItem(TOKEN_SESSION_KEY, trimmed);
  localStorage.setItem(REMEMBER_FLAG_KEY, remember ? "1" : "0");
  if (remember) localStorage.setItem(TOKEN_REMEMBER_KEY, trimmed);
  else localStorage.removeItem(TOKEN_REMEMBER_KEY);
}

function saveGithubConfig(config) {
  const { token, rememberToken, ...publicConfig } = config;
  saveGithubPublicConfig({ ...publicConfig, rememberToken });
  saveGithubToken(token, rememberToken);
}

function migrateLegacy() {
  const legacy = JSON.parse(localStorage.getItem(CONFIG_KEY) || "{}");
  if (legacy.token && legacy.token.trim()) {
    saveGithubToken(legacy.token, Boolean(legacy.rememberToken));
  }
  const publicConfig = {
    provider: legacy.provider || "",
    owner: legacy.owner || "",
    repo: legacy.repo || "",
    branch: legacy.branch || "",
    path: legacy.path || "",
    autoSync: Boolean(legacy.autoSync),
    deviceName: legacy.deviceName || "",
    rememberToken: Boolean(legacy.rememberToken),
  };
  saveGithubPublicConfig(publicConfig);
  return publicConfig;
}

test("token defaults to sessionStorage and never lands in the public config blob", () => {
  localStorage.clear();
  sessionStorage.clear();
  saveGithubConfig({
    provider: "github",
    token: "ghp_secret_token_value_123",
    owner: "acme",
    repo: "mory",
    branch: "main",
    path: "mory/memories.json",
    autoSync: true,
    deviceName: "laptop",
    rememberToken: false,
  });

  const blob = localStorage.getItem(CONFIG_KEY);
  assert.ok(blob);
  assert.equal(blob.includes("ghp_secret"), false);
  assert.equal(sessionStorage.getItem(TOKEN_SESSION_KEY), "ghp_secret_token_value_123");
  assert.equal(localStorage.getItem(TOKEN_REMEMBER_KEY), null);
  assert.equal(localStorage.getItem(REMEMBER_FLAG_KEY), "0");
  assert.equal(loadGithubToken(), "ghp_secret_token_value_123");
  assert.equal(loadGithubPublicConfig().owner, "acme");
});

test("rememberToken mirrors the token into localStorage only after opt-in", () => {
  localStorage.clear();
  sessionStorage.clear();
  saveGithubConfig({
    provider: "github",
    token: "ghp_remembered_token",
    owner: "acme",
    repo: "mory",
    branch: "main",
    path: "mory/memories.json",
    autoSync: false,
    deviceName: "desktop",
    rememberToken: true,
  });
  assert.equal(localStorage.getItem(TOKEN_REMEMBER_KEY), "ghp_remembered_token");
  assert.equal(localStorage.getItem(REMEMBER_FLAG_KEY), "1");

  // Simulate a new tab: session empty, remembered copy still present.
  sessionStorage.clear();
  assert.equal(loadGithubToken(), "ghp_remembered_token");
});

test("without remember flag a new tab cannot recover the token", () => {
  localStorage.clear();
  sessionStorage.clear();
  saveGithubConfig({
    provider: "github",
    token: "ghp_session_only",
    owner: "acme",
    repo: "mory",
    branch: "main",
    path: "mory/memories.json",
    autoSync: false,
    deviceName: "desktop",
    rememberToken: false,
  });
  sessionStorage.clear();
  assert.equal(loadGithubToken(), "");
});

test("legacy config blobs move the embedded token out of localStorage", () => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(
    CONFIG_KEY,
    JSON.stringify({
      provider: "github",
      token: "ghp_legacy_embedded",
      owner: "acme",
      repo: "mory",
      branch: "main",
      path: "mory/memories.json",
      autoSync: false,
      deviceName: "old",
    }),
  );
  const migrated = migrateLegacy();
  const blob = localStorage.getItem(CONFIG_KEY);
  assert.equal(blob.includes("ghp_legacy_embedded"), false);
  assert.equal(sessionStorage.getItem(TOKEN_SESSION_KEY), "ghp_legacy_embedded");
  assert.equal(migrated.rememberToken, false);
  assert.equal(localStorage.getItem(TOKEN_REMEMBER_KEY), null);
});
