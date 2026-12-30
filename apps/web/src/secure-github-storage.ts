/**
 * Split GitHub sync credentials so the access token is not written to
 * localStorage by default (localStorage is readable by any XSS and persists
 * across browser restarts).
 *
 * - Non-secret config (owner/repo/branch/path/autoSync/deviceName) → localStorage
 * - Access token → sessionStorage by default (cleared when the tab closes)
 * - Optional "remember on this device" → also mirror token to localStorage
 *   only after explicit user consent.
 */

const CONFIG_KEY = "mory.github";
const TOKEN_SESSION_KEY = "mory.github.token";
const TOKEN_REMEMBER_KEY = "mory.github.token.remember";
const REMEMBER_FLAG_KEY = "mory.github.rememberToken";

export type SyncProvider = "" | "github" | "gitee";

export interface GithubSyncPublicConfig {
  provider: SyncProvider;
  owner: string;
  repo: string;
  branch: string;
  path: string;
  autoSync: boolean;
  deviceName: string;
  rememberToken: boolean;
}

export interface GithubSyncConfig extends GithubSyncPublicConfig {
  token: string;
}

function safeParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function loadGithubPublicConfig(): GithubSyncPublicConfig {
  const saved = safeParse<Partial<GithubSyncPublicConfig>>(localStorage.getItem(CONFIG_KEY), {});
  return {
    provider: (saved.provider as SyncProvider) || "",
    owner: saved.owner || "",
    repo: saved.repo || "",
    branch: saved.branch || "",
    path: saved.path || "",
    autoSync: Boolean(saved.autoSync),
    deviceName: saved.deviceName || "",
    rememberToken: Boolean(saved.rememberToken),
  };
}

export function loadGithubToken(): string {
  // Prefer the tab-scoped copy; only fall back to the remembered copy when
  // the user explicitly opted in.
  const sessionToken = sessionStorage.getItem(TOKEN_SESSION_KEY);
  if (sessionToken) return sessionToken;
  const remember = localStorage.getItem(REMEMBER_FLAG_KEY) === "1";
  if (!remember) return "";
  return localStorage.getItem(TOKEN_REMEMBER_KEY) || "";
}

export function saveGithubPublicConfig(config: GithubSyncPublicConfig): void {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  if (config.deviceName) localStorage.setItem("mory.deviceName", config.deviceName);
}

export function saveGithubToken(token: string, remember: boolean): void {
  const trimmed = token.trim();
  if (!trimmed) {
    clearGithubToken();
    return;
  }
  sessionStorage.setItem(TOKEN_SESSION_KEY, trimmed);
  localStorage.setItem(REMEMBER_FLAG_KEY, remember ? "1" : "0");
  if (remember) {
    localStorage.setItem(TOKEN_REMEMBER_KEY, trimmed);
  } else {
    localStorage.removeItem(TOKEN_REMEMBER_KEY);
  }
}

export function clearGithubToken(): void {
  sessionStorage.removeItem(TOKEN_SESSION_KEY);
  localStorage.removeItem(TOKEN_REMEMBER_KEY);
  localStorage.removeItem(REMEMBER_FLAG_KEY);
}

/** Drop any token that older builds wrote into the public config blob. */
export function migrateLegacyGithubConfig(): GithubSyncPublicConfig {
  const legacy = safeParse<Partial<GithubSyncConfig> & { rememberToken?: boolean }>(
    localStorage.getItem(CONFIG_KEY),
    {},
  );
  const publicConfig: GithubSyncPublicConfig = {
    provider: (legacy.provider as SyncProvider) || "",
    owner: legacy.owner || "",
    repo: legacy.repo || "",
    branch: legacy.branch || "",
    path: legacy.path || "",
    autoSync: Boolean(legacy.autoSync),
    deviceName: legacy.deviceName || "",
    rememberToken: Boolean(legacy.rememberToken),
  };

  // If an older build stored the token inside mory.github, move it out.
  if (legacy.token && legacy.token.trim()) {
    const remember = Boolean(legacy.rememberToken);
    saveGithubToken(legacy.token, remember);
  }

  // Always rewrite without a token field.
  saveGithubPublicConfig(publicConfig);
  return publicConfig;
}

export function loadGithubConfig(): GithubSyncConfig {
  migrateLegacyGithubConfig();
  return {
    ...loadGithubPublicConfig(),
    token: loadGithubToken(),
  };
}

export function saveGithubConfig(config: GithubSyncConfig): void {
  const { token, rememberToken, ...publicConfig } = config;
  saveGithubPublicConfig({ ...publicConfig, rememberToken });
  saveGithubToken(token, rememberToken);
}

export function clearGithubConfig(): void {
  clearGithubToken();
  localStorage.removeItem(CONFIG_KEY);
}
