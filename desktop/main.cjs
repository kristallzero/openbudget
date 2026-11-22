const { app, BrowserWindow, dialog, ipcMain, net, powerMonitor, protocol, safeStorage, session, shell } = require("electron");
const { mkdirSync, readFileSync } = require("node:fs");
const { readFile } = require("node:fs/promises");
const { extname, join, resolve } = require("node:path");
const { apiPartition, apiRequest, appOrigin, assetPath, defaultServer, isAppPage, isAppSender, publicHeaders, serverOrigin } = require("./boundary.cjs");
const { openSecureStore } = require("./secure-store.cjs");
const { createSync } = require("./sync.cjs");
const { fetchObservation } = require("./local-budget.cjs");
const { createReleaseChecker } = require("./updates.cjs");

const applicationID = "io.github.kristallzero.openbudget";
const rendererRoot = app.isPackaged ? join(process.resourcesPath, "renderer") : join(__dirname, "../web/dist-desktop");
const types = new Map([
  [".html", "text/html; charset=utf-8"], [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"], [".json", "application/json"], [".png", "image/png"],
  [".ico", "image/x-icon"], [".svg", "image/svg+xml"], [".woff", "font/woff"], [".woff2", "font/woff2"],
]);
const csp = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:", "font-src 'self'", "connect-src 'self'",
  "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
].join("; ");

app.setName("OpenBudget");
app.setAppUserModelId(applicationID);
if (!app.isPackaged && process.env.OPENBUDGET_DESKTOP_PROFILE) {
  const profile = resolve(process.env.OPENBUDGET_DESKTOP_PROFILE);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  app.setPath("userData", profile);
}
protocol.registerSchemesAsPrivileged([{ scheme: "openbudget", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let mainWindow;
let refreshTimer;

function readDefaultServer() {
  if (!app.isPackaged) return serverOrigin(process.env.OPENBUDGET_DEFAULT_SERVER || defaultServer);
  const config = JSON.parse(readFileSync(join(process.resourcesPath, "default-server.json"), "utf8"));
  return serverOrigin(config.server);
}

async function serveAsset(request) {
  const path = assetPath(request.url, rendererRoot);
  const mime = path && types.get(extname(path));
  if (request.method !== "GET" || !mime) return new Response(null, { status: 404 });
  try {
    return new Response(await readFile(path), {
      headers: { "Content-Type": mime, "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") return new Response(null, { status: 404 });
    throw error;
  }
}

async function sendRemote(input) {
  const request = apiRequest(input, true);
  const server = session.fromPartition(apiPartition(request.origin), { cache: false });
  const auth = new URL(request.url).pathname.startsWith("/api/v1/auth/");
  const fileOperation = /^\/api\/v1\/(?:exports|imports|currency-jobs)(?:\/|$)/.test(new URL(request.url).pathname);
  const response = await server.fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    credentials: "include",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(fileOperation ? 120_000 : 12_000),
  });
  if (auth && response.ok) await server.cookies.flushStore();
  return {
    status: response.status,
    headers: publicHeaders(response.headers),
    body: response.body ? new Uint8Array(await response.arrayBuffer()) : null,
  };
}

async function start() {
  const configServer = readDefaultServer();
  await readFile(join(rendererRoot, "index.html"));
  const store = await openSecureStore(join(app.getPath("userData"), "budget-state.bin"), safeStorage);
  const ui = session.fromPartition("persist:openbudget-ui");
  ui.protocol.handle("openbudget", serveAsset);
  ui.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ui.setPermissionCheckHandler(() => false);
  ui.on("will-download", (event, item, contents) => {
    if (contents !== mainWindow?.webContents || !item.getURL().startsWith("blob:" + appOrigin + "/")) {
      event.preventDefault();
    }
  });
  const publish = (status) => {
    const contents = mainWindow?.webContents;
    if (contents && !contents.isDestroyed() && isAppPage(contents.getURL())) contents.send("openbudget:status-changed", status);
  };
  const engine = createSync({ ...store, send: sendRemote, publish, fetchRate: (base, quote, date) => fetchObservation(base, quote, date, net.fetch),
    clearSession: (origin) => session.fromPartition(apiPartition(origin)).clearStorageData({ storages: ["cookies"] }) });
  const handle = (channel, fn) => ipcMain.handle("openbudget:" + channel, (event, ...args) => {
    if (!isAppSender(event, mainWindow?.webContents)) throw new Error("OpenBudget request source rejected.");
    return fn(...args);
  });
  handle("request", async (input) => {
    const answer = await engine.request(apiRequest(input));
    return { ...answer, headers: publicHeaders(answer.headers) };
  });
  handle("status", () => engine.status());
  handle("sync", () => engine.sync());
  const releases = createReleaseChecker({
    fetch: net.fetch,
    installed: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    openExternal: shell.openExternal,
  });
  handle("check-update", (manual) => releases.check(manual === true));
  handle("open-release", (version) => releases.open(version));
  handle("merge-preview", () => engine.mergePreview());
  handle("merge", (choice) => {
    if (!choice || !["merge", "separate"].includes(choice.mode) || !/^[a-f0-9]{64}$/.test(choice.token) ||
        !Array.isArray(choice.oneRecord) || !choice.oneRecord.every(Number.isSafeInteger)) {
      throw new Error("Invalid merge choice.");
    }
    return engine.merge(choice);
  });
  handle("resolve", (id, action) => {
    if (typeof id !== "string" || id.length === 0 || id.length > 128 || !["discard", "keep-local"].includes(action)) {
      throw new Error("Invalid conflict resolution.");
    }
    return engine.resolve(id, action);
  });

  const sync = () => { void Promise.resolve().then(() => engine.sync()).catch(() => {}); };
  function openWindow() {
    const window = new BrowserWindow({
      width: 1440, height: 960, minWidth: 680, minHeight: 480,
      title: "OpenBudget",
      show: false,
      webPreferences: {
        session: ui,
        preload: join(__dirname, "preload.cjs"),
        additionalArguments: ["--openbudget-default-server=" + configServer, "--openbudget-version=" + app.getVersion()],
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    mainWindow = window;
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => { if (!isAppPage(event.url)) event.preventDefault(); });
    contents.on("will-attach-webview", (event) => event.preventDefault());
    window.once("ready-to-show", () => window.show());
    window.on("focus", sync);
    window.on("closed", () => { if (mainWindow === window) mainWindow = undefined; });
    return window.loadURL(appOrigin + "/");
  }
  app.setAboutPanelOptions({ applicationName: "OpenBudget", applicationVersion: app.getVersion() });
  app.on("activate", () => { if (!mainWindow) openWindow().catch(failStartup); });
  app.on("second-instance", () => {
    if (!mainWindow) { openWindow().catch(failStartup); return; }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  powerMonitor.on("resume", sync);
  refreshTimer = setInterval(sync, 20_000);
  await openWindow();
}

function failStartup(error) {
  dialog.showErrorBox("OpenBudget", "OpenBudget could not open. " + (error.code === "ENOENT" ? "Build the desktop renderer first." : error.message));
  app.quit();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("before-quit", () => clearInterval(refreshTimer));
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.whenReady().then(start).catch(failStartup);
}
