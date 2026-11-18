const { createHash } = require("node:crypto");
const { resolve, sep } = require("node:path");

const appOrigin = "openbudget://app";
const defaultServer = "http://localhost:8088";
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const apiMethods = new Set(["GET", "POST", "PATCH", "DELETE"]);
const requestHeaders = new Set(["accept", "content-type", "if-match", "if-none-match", "idempotency-key"]);
const privateResponseHeaders = new Set(["set-cookie", "set-cookie2"]);
const maxBodyBytes = 100 * 1024 * 1024;

function serverOrigin(value) {
  const url = new URL(value);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && loopbackHosts.has(url.hostname)))) {
    throw new Error("Use an HTTPS server address, or HTTP on localhost.");
  }
  return url.origin;
}

function apiPartition(origin) {
  return "persist:openbudget-api-" + createHash("sha256").update(serverOrigin(origin)).digest("hex");
}

function apiRequest(input, allowAuthorization = false) {
  if (!input || typeof input.url !== "string" || input.url.length > 8192 ||
      !apiMethods.has(input.method) || !Array.isArray(input.headers) || input.headers.length > 32) {
    throw new Error("Invalid OpenBudget request.");
  }
  const url = new URL(input.url);
  const origin = serverOrigin(url.origin);
  if (url.username || url.password || url.hash || !url.pathname.startsWith("/api/v1/") ||
      /%(?:2f|5c|00)/i.test(url.pathname)) {
    throw new Error("Only OpenBudget API requests are allowed.");
  }
  const body = input.body ?? null;
  if (body !== null && (!(body instanceof Uint8Array) || body.byteLength > maxBodyBytes || input.method === "GET")) {
    throw new Error("Invalid OpenBudget request body.");
  }
  const headers = new Headers();
  for (const pair of input.headers) {
    if (!Array.isArray(pair) || pair.length !== 2 || pair.some((part) => typeof part !== "string")) {
      throw new Error("Invalid OpenBudget request header.");
    }
    const name = pair[0].toLowerCase();
    if (requestHeaders.has(name) || (allowAuthorization && name === "authorization")) {
      headers.set(name, pair[1]);
    }
  }
  return { url: url.href, origin, method: input.method, headers: [...headers], body };
}

function publicHeaders(headers) {
  return [...headers].filter(([name]) => !privateResponseHeaders.has(name.toLowerCase()));
}

function isAppPage(value) {
  try {
    const url = new URL(value);
    return url.protocol === "openbudget:" && url.host === "app" && url.pathname === "/" &&
      !url.username && !url.password && !url.search;
  } catch {
    return false;
  }
}

function isAppSender(event, contents) {
  return !!contents && event.sender === contents && event.senderFrame === contents.mainFrame &&
    isAppPage(event.senderFrame?.url);
}

function assetPath(value, rendererRoot) {
  try {
    const url = new URL(value);
    if (url.protocol !== "openbudget:" || url.host !== "app" || url.username || url.password) return undefined;
    const pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith("//") || pathname.includes("\\") || pathname.includes("\0")) return undefined;
    const file = resolve(rendererRoot, pathname === "/" ? "index.html" : "." + pathname);
    return file.startsWith(resolve(rendererRoot) + sep) ? file : undefined;
  } catch {
    return undefined;
  }
}

module.exports = { apiPartition, apiRequest, appOrigin, assetPath, defaultServer, isAppPage, isAppSender, publicHeaders, serverOrigin };
