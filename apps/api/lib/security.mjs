import { randomBytes, timingSafeEqual } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";

/** Long-lived credential for CLI / MCP / local agents. Never sent over HTTP unauthenticated. */
export const token = process.env.MORY_API_TOKEN || randomBytes(24).toString("hex");
/** Ephemeral browser session credential. Revealed only to same-origin browser contexts. */
export const webSessionToken = randomBytes(32).toString("hex");

function secureCompare(supplied, expected) {
  if (supplied.length !== expected.length) {
    timingSafeEqual(supplied, supplied);
    return false;
  }
  return timingSafeEqual(supplied, expected);
}

export function authorized(request) {
  const supplied = Buffer.from(String(request.headers.authorization || "").replace(/^Bearer\s+/i, ""));
  return secureCompare(supplied, Buffer.from(token)) || secureCompare(supplied, Buffer.from(webSessionToken));
}

export function allowedBrowserOrigins(port) {
  const allowed = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    "http://127.0.0.1:5173",
    "http://localhost:5173",
  ]);
  if (process.env.MORY_CORS_ORIGIN) allowed.add(process.env.MORY_CORS_ORIGIN);
  return allowed;
}

/**
 * Only same-origin browser contexts may learn the ephemeral web session token.
 * Non-browser clients (curl, other local agents) must use the master token from
 * the local config file instead. Fail closed when browser signals are missing.
 */
export function isTrustedBrowserContext(request, port) {
  const origin = request.headers.origin ? String(request.headers.origin) : "";
  const secFetchSite = request.headers["sec-fetch-site"] ? String(request.headers["sec-fetch-site"]) : "";
  const allowed = allowedBrowserOrigins(port);

  if (origin && !allowed.has(origin)) return false;
  if (secFetchSite === "cross-site") return false;
  if (secFetchSite === "same-origin" || secFetchSite === "none") return true;
  if (origin && allowed.has(origin)) return true;
  return false;
}

export function isPathInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function send(response, status, result, port) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": process.env.MORY_CORS_ORIGIN || "http://127.0.0.1:" + port,
    "access-control-allow-headers": "authorization, content-type, x-request-id",
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(result));
}
