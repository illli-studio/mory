import { SYNC_SCHEMA_VERSION, type MemoryObject } from "@mory/memory-core";
import type { GithubSyncConfig, SyncProvider } from "./secure-github-storage";

export type { GithubSyncConfig, SyncProvider };
export interface RemoteFileResponse { content: string; encoding: string; sha: string; }
export interface SyncEnvelope {
  schemaVersion: typeof SYNC_SCHEMA_VERSION;
  exportedAt: string;
  memories: MemoryObject[];
  tombstones: string[];
  /** Present when the remote file is a chunked manifest. */
  chunked?: boolean;
  chunks?: string[];
}
export interface SyncResult { message: string; uploadedCount?: number; chunked?: boolean; chunkCount?: number; }
export interface RepositoryConnection { owner: string; repo: string; branch: string; }

/** Configuration file stored in GitHub. */
export interface SpaceConfig {
  schemaVersion: 1;
  updatedAt: string;
  entries: Array<{
    id: string;
    path: string;
    name?: string;
    description?: string;
    type: "html" | "css" | "js";
  }>;
}
export class SyncConflictError extends Error {
  constructor() {
    super("SYNC_CONFLICT");
    this.name = "SyncConflictError";
  }
}

/** Space config file path in GitHub repository. */
export const SPACE_CONFIG_PATH = "mory/space.json";

/** The main entry HTML file for the user's space. */
export const SPACE_HTML_PATH = "mory/space.html";

/** Above this many memories, push writes manifest + chunk files instead of one blob. */
export const CHUNK_THRESHOLD = 500;
export const CHUNK_SIZE = 500;

export const defaultSyncEnvelope = (memories: MemoryObject[], tombstones: string[] = []): SyncEnvelope => ({
  schemaVersion: SYNC_SCHEMA_VERSION,
  exportedAt: new Date().toISOString(),
  memories,
  tombstones,
});

export function normalizeGithubConfig(config: GithubSyncConfig): GithubSyncConfig {
  return {
    provider: config.provider ?? "",
    token: config.token.trim(),
    owner: config.owner.trim(),
    repo: config.repo.trim(),
    branch: config.branch.trim() || "main",
    path: config.path.trim() || "mory/memories.json",
    autoSync: Boolean(config.autoSync),
    deviceName: config.deviceName.trim(),
    rememberToken: Boolean(config.rememberToken),
  };
}
export function hasGithubConfig(config: GithubSyncConfig): boolean { const next = normalizeGithubConfig(config); return Boolean(next.token && next.owner && next.repo && next.branch && next.path); }

export function parseRepositoryUrl(value: string): RepositoryConnection | null {
  const input = value.trim().replace(/\.git\/?$/, "").replace(/\/$/, "");
  const match = input.match(/^(?:https?:\/\/|git@)(?:github\.com[:/]|gitee\.com[:/])([^/]+)\/([^/]+)$/i);
  if (!match) return null;
  return { owner: match[1], repo: match[2], branch: "" };
}

export async function checkGithubConnection(config: GithubSyncConfig): Promise<{ branch: string }> {
  const normalized = normalizeGithubConfig(config);
  const base = normalized.provider === "gitee" ? "https://gitee.com/api/v5" : "https://api.github.com";
  const response = await fetch(`${base}/repos/${encodeURIComponent(normalized.owner)}/${encodeURIComponent(normalized.repo)}`, {
    headers: remoteHeaders(normalized),
  });
  if (!response.ok) throw new Error(await remoteError(response, normalized.provider));
  const repository = (await response.json()) as { default_branch?: string };
  return { branch: repository.default_branch ?? "main" };
}

/** Derive chunk object paths from the configured memories.json path. */
export function chunkPathForIndex(memoriesPath: string, index: number): string {
  const base = memoriesPath.replace(/\.json$/i, "");
  return `${base}-${String(index).padStart(5, "0")}.json`;
}

function chunkEnvelope(memories: MemoryObject[]): MemoryObject[][] {
  const chunks: MemoryObject[][] = [];
  for (let i = 0; i < memories.length; i += CHUNK_SIZE) {
    chunks.push(memories.slice(i, i + CHUNK_SIZE));
  }
  return chunks.length ? chunks : [[]];
}

export async function pullGithubSnapshot(config: GithubSyncConfig): Promise<SyncEnvelope> {
  const normalized = normalizeGithubConfig(config);
  const file = await fetchRemoteFile(normalized, normalized.path);
  if (!file) throw new Error(`GitHub memory file not found: ${normalized.path}`);
  const parsed = JSON.parse(decodeBase64(file.content)) as Partial<SyncEnvelope> | MemoryObject[];

  if (Array.isArray(parsed)) return defaultSyncEnvelope(parsed);

  if (parsed.chunked && Array.isArray(parsed.chunks) && parsed.chunks.length) {
    const memories: MemoryObject[] = [];
    for (const chunkPath of parsed.chunks) {
      const chunkFile = await fetchRemoteFile(normalized, chunkPath);
      if (!chunkFile) continue;
      const chunkBody = JSON.parse(decodeBase64(chunkFile.content)) as { memories?: MemoryObject[] } | MemoryObject[];
      if (Array.isArray(chunkBody)) memories.push(...chunkBody);
      else if (Array.isArray(chunkBody.memories)) memories.push(...chunkBody.memories);
    }
    return {
      schemaVersion: SYNC_SCHEMA_VERSION,
      exportedAt: parsed.exportedAt ?? new Date().toISOString(),
      memories,
      tombstones: Array.isArray(parsed.tombstones) ? parsed.tombstones : [],
      chunked: true,
      chunks: parsed.chunks,
    };
  }

  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt: parsed.exportedAt ?? new Date().toISOString(),
    memories: Array.isArray(parsed.memories) ? parsed.memories : [],
    tombstones: Array.isArray(parsed.tombstones) ? parsed.tombstones : [],
  };
}

export async function pullGithubMemories(config: GithubSyncConfig): Promise<MemoryObject[]> {
  return (await pullGithubSnapshot(config)).memories;
}

export async function pushGithubMemories(
  config: GithubSyncConfig,
  memories: MemoryObject[],
  tombstones: string[] = [],
): Promise<SyncResult> {
  const normalized = normalizeGithubConfig(config);

  if (memories.length <= CHUNK_THRESHOLD) {
    await putRemoteEnvelope(
      normalized,
      normalized.path,
      defaultSyncEnvelope(memories, tombstones),
      `sync: update Mory memories (${memories.length})`,
    );
    return {
      message: `Pushed local memories to ${normalized.provider === "gitee" ? "Gitee" : "GitHub"}.`,
      uploadedCount: memories.length,
      chunked: false,
    };
  }

  const groups = chunkEnvelope(memories);
  for (let i = 0; i < groups.length; i += 1) {
    const path = chunkPathForIndex(normalized.path, i + 1);
    const body = {
      schemaVersion: SYNC_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      chunkIndex: i + 1,
      memories: groups[i],
    };
    await putRemoteEnvelope(normalized, path, body, `sync: update Mory memories chunk ${i + 1}/${groups.length}`);
  }

  const manifest: SyncEnvelope = {
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    memories: [],
    tombstones,
    chunked: true,
    chunks: groups.map((_, i) => chunkPathForIndex(normalized.path, i + 1)),
  };
  await putRemoteEnvelope(
    normalized,
    normalized.path,
    manifest,
    `sync: update Mory memories manifest (${memories.length} in ${groups.length} chunks)`,
  );

  return {
    message: `Pushed local memories to ${normalized.provider === "gitee" ? "Gitee" : "GitHub"} (${groups.length} chunks).`,
    uploadedCount: memories.length,
    chunked: true,
    chunkCount: groups.length,
  };
}

export async function mergeGithubMemories(config: GithubSyncConfig, localMemories: MemoryObject[], localTombstones: string[] = []) {
  const remote = await pullGithubSnapshot(config);
  const tombstones = new Set([...remote.tombstones, ...localTombstones]);
  const byId = new Map<string, MemoryObject>();
  for (const memory of [...remote.memories, ...localMemories]) {
    if (tombstones.has(memory.id)) continue;
    const existing = byId.get(memory.id);
    if (!existing || (memory.updatedAt ?? memory.capturedAt) >= (existing.updatedAt ?? existing.capturedAt)) byId.set(memory.id, memory);
  }
  return { memories: Array.from(byId.values()).sort((a, b) => b.capturedAt.localeCompare(a.capturedAt)), tombstones: Array.from(tombstones) };
}

async function putRemoteEnvelope(
  config: GithubSyncConfig,
  path: string,
  envelope: unknown,
  message: string,
): Promise<void> {
  let existing = await fetchRemoteFile(config, path);
  const content = encodeBase64(JSON.stringify(envelope, null, 2));
  for (let attempt = 0; attempt < 6; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(remoteEndpointForPath(config, path, false), {
        method: "PUT",
        headers: remoteHeaders(config),
        body: JSON.stringify({
          message,
          content,
          branch: config.branch,
          ...(existing?.sha ? { sha: existing.sha } : {}),
          ...(config.provider === "gitee" ? { access_token: config.token } : {}),
        }),
      });
    } catch (error) {
      if (attempt === 5) throw error;
      await retryDelay(attempt);
      continue;
    }
    if (response.ok) return;
    const errMessage = await remoteError(response, config.provider);
    if (response.status === 409 && attempt === 5) throw new SyncConflictError();
    if (attempt === 5 || (![408, 409, 429].includes(response.status) && response.status < 500)) throw new Error(errMessage);
    if (response.status === 409) existing = await fetchRemoteFile(config, path);
    else await retryDelay(attempt);
  }
  throw new Error(`${config.provider} push failed for ${path}.`);
}

async function fetchRemoteFile(config: GithubSyncConfig, path: string): Promise<RemoteFileResponse | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(remoteEndpointForPath(config, path, true), { headers: remoteHeaders(config) });
      if (response.status === 404) return null;
      if (response.ok) return (await response.json()) as RemoteFileResponse;
      const message = await remoteError(response, config.provider);
      if (attempt === 2 || (![408, 429].includes(response.status) && response.status < 500)) throw new Error(message);
    } catch (error) {
      if (attempt === 2) throw error;
    }
    await retryDelay(attempt);
  }
  return null;
}

async function retryDelay(attempt: number): Promise<void> { await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1))); }

function remoteEndpointForPath(config: GithubSyncConfig, path: string, read: boolean): string {
  const base = config.provider === "gitee" ? "https://gitee.com/api/v5" : "https://api.github.com";
  const auth = config.provider === "gitee"
    ? `?access_token=${encodeURIComponent(config.token)}${read ? `&ref=${encodeURIComponent(config.branch)}` : ""}`
    : read
      ? `?ref=${encodeURIComponent(config.branch)}`
      : "";
  return `${base}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${path.split("/").map(encodeURIComponent).join("/")}${auth}`;
}

function remoteHeaders(config: GithubSyncConfig): HeadersInit {
  return config.provider === "gitee"
    ? { Accept: "application/json", Authorization: `token ${config.token}`, "Content-Type": "application/json" }
    : { Accept: "application/vnd.github+json", Authorization: `Bearer ${config.token}`, "Content-Type": "application/json", "X-GitHub-Api-Version": "2022-11-28" };
}
function encodeBase64(value: string): string { return btoa(unescape(encodeURIComponent(value))); }
function decodeBase64(value: string): string { return decodeURIComponent(escape(atob(value.replace(/\n/g, "")))); }
async function remoteError(response: Response, provider: SyncProvider): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string };
    return body.message ?? `${provider} request failed with ${response.status}`;
  } catch {
    return `${provider} request failed with ${response.status}`;
  }
}

/** Get space config from GitHub. */
export async function pullSpaceConfig(config: GithubSyncConfig): Promise<SpaceConfig | null> {
  const file = await fetchRemoteFile(config, SPACE_CONFIG_PATH);
  if (!file) return null;
  const parsed = JSON.parse(decodeBase64(file.content)) as SpaceConfig;
  return parsed;
}

/** Push space config to GitHub. */
export async function pushSpaceConfig(
  config: GithubSyncConfig,
  spaceConfig: SpaceConfig,
): Promise<void> {
  const normalized = normalizeGithubConfig(config);
  await putRemoteEnvelope(
    normalized,
    SPACE_CONFIG_PATH,
    spaceConfig,
    `sync: update space config`,
  );
}

/** Get space HTML from GitHub. */
export async function pullSpaceHtml(config: GithubSyncConfig): Promise<string | null> {
  const file = await fetchRemoteFile(config, SPACE_HTML_PATH);
  if (!file) return null;
  return decodeBase64(file.content);
}

/** Push space HTML to GitHub. */
export async function pushSpaceHtml(
  config: GithubSyncConfig,
  html: string,
): Promise<void> {
  const normalized = normalizeGithubConfig(config);
  const content = encodeBase64(html);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    let response: Response;
    try {
      const remoteFile = await fetchRemoteFile(config, SPACE_HTML_PATH);
      response = await fetch(remoteEndpointForPath(config, SPACE_HTML_PATH, false), {
        method: "PUT",
        headers: remoteHeaders(config),
        body: JSON.stringify({
          message: "sync: update space.html",
          content,
          branch: config.branch,
          ...(remoteFile?.sha ? { sha: remoteFile.sha } : {}),
          ...(config.provider === "gitee" ? { access_token: config.token } : {}),
        }),
      });
    } catch (error) {
      if (attempt === 5) throw error;
      await retryDelay(attempt);
      continue;
    }
    if (response.ok) return;
    const errMessage = await remoteError(response, config.provider);
    if (response.status === 409 && attempt === 5) throw new SyncConflictError();
    if (attempt === 5 || (![408, 409, 429].includes(response.status) && response.status < 500)) throw new Error(errMessage);
    await retryDelay(attempt);
  }
  throw new Error(`Failed to push space.html to ${config.provider}.`);
}
