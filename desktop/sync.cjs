"use strict";

const { randomUUID, createHash } = require("node:crypto");
const { calculateOverview, resolveConversion, rememberObservations } = require("./local-budget.cjs");
const { previewMerge, mergeQueue } = require("./merge-budget.cjs");
const { fileRequest } = require("./local-file-jobs.cjs");
const { applyStructure, comparePosition, deletionPreview, editStructure, currencyRequest, applyCurrency } = require("./local-operations.cjs");

const types = ["expense", "income"];
const readRequest = (url) => ({ url, method: "GET", headers: [], body: null });
const ok = (result) => result.status >= 200 && result.status < 300;
const unavailable = (result) => [502, 503, 504].includes(result.status);
const decode = (body) => Buffer.from(body ?? []).toString("utf8");
const parse = (body) => {
  try { return JSON.parse(decode(body)); } catch { return undefined; }
};
const header = (input, key) => input.headers.find(([name]) => name.toLowerCase() === key)?.[1];
const pathFor = (url) => url.pathname.slice("/api/v1".length);
class ConnectionError extends Error {}

function json(status, value, headers = []) {
  return { status, headers: [["content-type", "application/json"], ...headers],
    body: status === 204 ? null : Buffer.from(JSON.stringify(value)) };
}
function failure(status, code, message, fields) {
  return json(status, { error: { code, message, ...fields } });
}
function offline() {
  return failure(503, "DESKTOP_OFFLINE", "Connect to the server to use this feature.");
}
function signin() {
  return failure(401, "UNAUTHORIZED", "Sign in to access this account.");
}

function operation(method, path) {
  const match = /^\/(records|categories)(?:\/(-?\d+))?$/.exec(path);
  if (!match) return undefined;
  const kind = match[1];
  const target = match[2] && Number(match[2]);
  if (method === "POST" && match[2] === undefined
      || Number.isSafeInteger(target) && target !== 0 && (method === "PATCH" || method === "DELETE" && kind === "records")) {
    return { kind, target };
  }
  return undefined;
}

function flatten(items, output = []) {
  for (const { children, ...item } of items) {
    output.push(item);
    flatten(children ?? [], output);
  }
  return output;
}

function projection(workspace) {
  const records = new Map(workspace.records.map((item) => [item.id, item]));
  const categories = new Map(workspace.categories.map((item) => [item.id, item]));
  const local = { records, categories };
  for (const entry of visibleQueue(workspace)) {
    if (entry.kind === "currency") {
      applyCurrency(local, entry);
      for (const row of entry.effect.rows) {
        const record = records.get(row.id);
        if (record) records.set(row.id, { ...record, etag: entry.local.etag });
      }
      continue;
    }
    if (entry.kind === "account" || applyStructure(local, entry)) continue;
    const collection = entry.kind === "records" ? records : categories;
    if (entry.conflict?.reason === "NOT_FOUND" && !collection.has(entry.target)) continue;
    if (entry.method === "DELETE") {
      collection.delete(entry.target);
    } else {
      if (entry.kind === "records" && collection.get(entry.target)?.occurred_on !== entry.local.occurred_on) {
        collection.delete(entry.target);
      }
      collection.set(entry.target, entry.local);
    }
  }
  return local;
}

function visibleQueue(workspace) {
  const suppressed = new Set();
  return workspace.queue.filter((entry) => {
    if (entry.dependsOn.some((id) => suppressed.has(id))) {
      suppressed.add(entry.id);
      return false;
    }
    if (entry.conflict && (entry.kind === "currency" || entry.structure || entry.conflict.reason === "NOT_FOUND")) {
      suppressed.add(entry.id);
    }
    return !(entry.kind === "currency" && entry.conflict);
  });
}

function localAccount(workspace) {
  let { account, etag } = workspace;
  for (const entry of visibleQueue(workspace)) {
    if (entry.conflict || !["account", "currency"].includes(entry.kind)) continue;
    account = { ...account, updated_at: entry.local.updated_at,
      preferences: { ...account.preferences, ...entry.local.preferences } };
    etag = entry.local.etag;
  }
  return { account, etag };
}

function nextPosition(items) {
  let greatest = 0n;
  for (const { position } of items) greatest = position == null ? greatest + 1n
    : BigInt(position) > greatest ? BigInt(position) : greatest;
  return String(greatest + 1n);
}

function bumpedOrder(tag, amount) {
  const original = /^(.*-)(\d+)"$/.exec(tag ?? "");
  return original ? original[1] + String(BigInt(original[2]) + BigInt(amount)) + '"' : tag;
}

function localOrder(workspace, kind) {
  return '"local-' + kind + '-' + workspace.localRevision + '-' + (workspace.orderRevisions?.[kind] ?? "new").replaceAll('"', "") + '"';
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function decimal(value, places) {
  if (typeof value !== "string" || !/^\d+(\.\d+)?$/.test(value)) throw new Error("Invalid amount.");
  const [whole, fraction = ""] = value.split(".");
  if (/[^0]/.test(fraction.slice(places))) throw new Error("Invalid amount precision.");
  const digits = (whole + fraction.slice(0, places).padEnd(places, "0")).replace(/^0+(?=\d)/, "");
  if (digits.length > 38 || digits === "0") throw new Error("Invalid amount.");
  const formatted = digits.padStart(places + 1, "0");
  return places ? formatted.slice(0, -places) + "." + formatted.slice(-places) : formatted;
}

const thousandths = new Set("BHD IQD JOD KWD LYD OMR TND".split(" "));
const units = new Set("BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" "));
function precision(currency) {
  return thousandths.has(currency) ? 3 : units.has(currency) ? 0 : 2;
}
function compareDecimal(a, b) {
  const [aw, af = ""] = a.split(".");
  const [bw, bf = ""] = b.split(".");
  const x = aw.replace(/^0+(?=\d)/, "");
  const y = bw.replace(/^0+(?=\d)/, "");
  return compare(x.length, y.length) || compare(x, y) || compare(af.padEnd(18, "0"), bf.padEnd(18, "0"));
}

function categoryTree(categories, parent, type, sort, direction) {
  const siblings = [...categories.values()].filter((item) => item.parent_id === parent && item.record_type === type);
  if (sort !== "manual") {
    const order = (a, b) => sort === "name" ? a.name.toLowerCase().localeCompare(b.name.toLowerCase()) : compare(a[sort], b[sort]);
    siblings.sort((a, b) => direction * order(a, b) || a.id - b.id);
  } else if (siblings.some((item) => item.position != null)) siblings.sort((a, b) => comparePosition(a, b, direction));
  else if (direction < 0) siblings.reverse();
  return siblings.map((item) => ({ ...item, children: categoryTree(categories, item.id, type, sort, direction) }));
}

function descendants(categories, root) {
  const ids = new Set([root]);
  let change = true;
  while (change) {
    change = false;
    for (const category of categories.values()) {
      if (ids.has(category.parent_id) && !ids.has(category.id)) {
        ids.add(category.id);
        change = true;
      }
    }
  }
  return ids;
}
function matchDescription(text, filter) {
  if (text == null) return false;
  // Match the database's ILIKE wildcards without potentially exponential backtracking.
  if (!/[%_\\]/.test(filter)) return text.toLowerCase().includes(filter.toLowerCase());
  const pattern = [...("%" + filter.toLowerCase() + "%")];
  const source = [...text.toLowerCase()];
  let matched = new Array(source.length + 1).fill(false);
  matched[0] = true;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    const next = new Array(source.length + 1).fill(false);
    if (char === "%") {
      next[0] = matched[0];
      for (let j = 1; j <= source.length; j++) next[j] = next[j - 1] || matched[j];
    } else {
      const literal = char === "\\" ? pattern[++i] : char;
      for (let j = 1; j <= source.length; j++) next[j] = matched[j - 1] && (char === "_" || source[j - 1] === literal);
    }
    matched = next;
  }
  return matched[source.length];
}

function selectRecords(params, local) {
  const type = params.get("record_type") ?? "all";
  const sort = params.get("sort") ?? "occurred_on";
  const direction = params.get("direction") === "asc" ? 1 : -1;
  const categoryID = Number(params.get("category_id"));
  const allowedCategories = categoryID && (params.get("subtree") === "true"
    ? descendants(local.categories, categoryID) : new Set([categoryID]));
  const criteria = Object.fromEntries(params);
  if (criteria.description && [...criteria.description].length > 128) {
    throw new Error("Description filter is too long.");
  }
  const amount = (record) => record.conversion.converted_amount;
  const records = [...local.records.values()].filter((record) =>
    (type === "all" || record.record_type === type)
    && (!allowedCategories || allowedCategories.has(record.category.id))
    && (!criteria.currency || record.currency === criteria.currency)
    && (!criteria.date_from || record.occurred_on >= criteria.date_from)
    && (!criteria.date_to || record.occurred_on <= criteria.date_to)
    && (!criteria.created_from || Date.parse(record.created_at) >= Date.parse(criteria.created_from))
    && (!criteria.created_to || Date.parse(record.created_at) <= Date.parse(criteria.created_to))
    && (!criteria.description || matchDescription(record.description, criteria.description))
    && (!(criteria.amount_min || criteria.amount_max) || record.conversion.status !== "missing")
    && (!criteria.amount_min || compareDecimal(amount(record), criteria.amount_min) >= 0)
    && (!criteria.amount_max || compareDecimal(amount(record), criteria.amount_max) <= 0));
  const order = ["created_at", "updated_at"].includes(sort) ? sort : "occurred_on";
  return records.sort((a, b) => direction * compare(a[order], b[order]) ||
    (order === "occurred_on" ? comparePosition(a, b) : a.id - b.id))
    .map((record) => {
      const category = local.categories.get(record.category.id);
      return category ? { ...record, category: { id: category.id, name: category.name } } : record;
    });
}

function localList(workspace, url, local) {
  const params = url.searchParams;
  let records;
  try { records = selectRecords(params, local); }
  catch (error) { return failure(400, "VALIDATION_ERROR", error.message); }
  const limit = Math.min(1000, Math.max(1, Number(params.get("limit")) || 100));
  const cursor = params.get("cursor");
  params.delete("cursor");
  const revision = createHash("sha256").update(workspace.snapshotKey + ":" + workspace.localRevision + ":" + params).digest("hex").slice(0, 16);
  const offset = cursor ? Number(/^local-([a-f0-9]{16})-(\d+)$/.exec(cursor)?.[2]) : 0;
  if (!Number.isSafeInteger(offset) || cursor && !cursor.startsWith("local-" + revision + "-")) {
    return failure(400, "DESKTOP_CURSOR_CHANGED", "The journal changed. Reload the first page.");
  }
  const items = records.slice(offset, offset + limit);
  const next_cursor = offset + limit < records.length ? "local-" + revision + "-" + (offset + limit) : null;
  return json(200, { items, next_cursor, order_revision: localOrder(workspace, "records") });
}

function optimistic(workspace, local, info, method, input, target, tag) {
  const current = local[info.kind].get(target);
  if (method !== "POST" && (!current || current.etag !== tag)) {
    return { error: failure(current ? 412 : 404, current ? "PRECONDITION_FAILED" : "NOT_FOUND", "The local copy changed. Refresh before saving.") };
  }
  if (method === "DELETE") return { value: current };
  const allowedFields = info.kind === "categories"
    ? (method === "POST" ? ["name", "record_type", "parent_id"] : ["name"])
    : ["category_id", "amount", "currency", "occurred_on", "description", "manual_rate", "quote_token", "currency_change_confirmed"];
  if (Object.keys(input).some((key) => !allowedFields.includes(key))) {
    return { error: failure(400, "VALIDATION_ERROR", "Invalid local changes.") };
  }
  const now = new Date().toISOString();
  const common = { id: target, created_at: current?.created_at ?? now, updated_at: now };
  if (info.kind === "categories") {
    const name = typeof input.name === "string" && input.name.trim();
    const type = current?.record_type ?? input.record_type;
    const parent_id = current ? current.parent_id : input.parent_id ?? null;
    if (!name || [...name].length > 128 || !types.includes(type)) return { error: failure(400, "VALIDATION_ERROR", "Invalid category.") };
    let depth = 1;
    let ancestor = parent_id;
    while (ancestor !== null) {
      const category = local.categories.get(ancestor);
      if (!category || category.record_type !== type || ++depth > 5) return { error: failure(400, "VALIDATION_ERROR", "Invalid category parent.") };
      ancestor = category.parent_id;
    }
    const duplicate = [...local.categories.values()].some((item) => item.id !== target && item.record_type === type && item.name.toLowerCase() === name.toLowerCase());
    if (duplicate) return { error: failure(409, "CONFLICT", "A category with this name already exists.") };
    const position = current?.position ?? (current ? undefined : nextPosition([...local.categories.values()]
      .filter((item) => item.record_type === type && item.parent_id === parent_id)));
    return { value: { ...common, name, parent_id, record_type: type, position, updated_at: current?.name === name ? current.updated_at : now } };
  }
  const currency = input.currency ?? current?.currency;
  const category = local.categories.get(input.category_id ?? current?.category.id);
  const main = localAccount(workspace).account.preferences.main_currency;
  if (!category || current && category.record_type !== current.record_type) {
    return { error: failure(400, "VALIDATION_ERROR", "Select a category of the same transaction type.") };
  }
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) || Object.hasOwn(input, "quote_token")) {
    return { error: failure(400, "VALIDATION_ERROR", "Invalid currency or exchange rate.") };
  }
  const occurredOn = input.occurred_on ?? current?.occurred_on;
  const description = Object.hasOwn(input, "description") ? input.description : current?.description ?? null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(occurredOn ?? "") || Number.isNaN(Date.parse(occurredOn))
      || new Date(occurredOn).toISOString().slice(0, 10) !== occurredOn
      || description !== null && (typeof description !== "string" || [...description].length > 128)) {
    return { error: failure(400, "VALIDATION_ERROR", "Invalid transaction date or description.") };
  }
  let amount;
  try { amount = decimal(input.amount ?? current?.amount, precision(currency)); }
  catch (error) { return { error: failure(400, "VALIDATION_ERROR", error.message) }; }
  let conversion;
  try {
    conversion = resolveConversion({ current, amount, currency, date: occurredOn, main,
      manualRate: input.manual_rate, observations: workspace.observations ?? [] });
  } catch (error) { return { error: failure(400, "VALIDATION_ERROR", error.message) }; }
  const unchanged = current && current.category.id === category.id && current.amount === amount
    && current.currency === currency && current.occurred_on === occurredOn && current.description === description
    && JSON.stringify(current.conversion) === JSON.stringify(conversion);
  const position = current?.occurred_on === occurredOn ? current.position
    : nextPosition([...local.records.values()].filter((item) => item.occurred_on === occurredOn));
  return { value: { ...common, amount, currency, description, conversion, occurred_on: occurredOn, position,
    updated_at: unchanged ? current.updated_at : now,
    category: { id: category.id, name: category.name }, record_type: category.record_type } };
}

function emptyWorkspace() {
  return { records: [], categories: [], queue: [], localRevision: 0, nextId: -1 };
}
function guestWorkspace() {
  const now = new Date().toISOString();
  return { ...emptyWorkspace(), workspaceID: randomUUID(), snapshotKey: "local", etag: '"guest-0"',
    account: { id: -1, email: "", created_at: now, updated_at: now,
      preferences: { theme: "system", language: "en", date_format: "DD.MM.YYYY",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", main_currency: "USD",
        record_sort: "occurred_on", record_sort_direction: "desc", category_sort: "manual", category_sort_direction: "asc" } } };
}
function fxPayload(record, input, current) {
  if (record.currency === record.conversion.target_currency || input.manual_rate || input.quote_token
      || current && current.currency === record.currency && current.occurred_on === record.occurred_on) return input;
  const { rate, effective_date } = record.conversion;
  return { ...input, deferred_conversion: rate && effective_date ? { rate, effective_date } : {} };
}

function importEntries(rows, job, local, workspace) {
  const categories = new Map(local.categories);
  const records = new Map();
  let nextCategory = Math.min(0, workspace.nextId) - 1;
  const now = new Date().toISOString();
  for (const row of rows) {
    let category = categories.get(row.target_category_id);
    if (!category) {
      let parent = null;
      for (const name of row.create_path) {
        category = [...categories.values()].find((value) => value.record_type === row.record_type
          && value.parent_id === parent && value.name.toLowerCase() === name.toLowerCase());
        if (!category) {
          category = { id: nextCategory--, name, parent_id: parent, record_type: row.record_type, created_at: now, updated_at: now };
          categories.set(category.id, category);
        }
        parent = category.id;
      }
    }
    records.set(row.number, { id: row.number, record_type: row.record_type, currency: row.currency, occurred_on: row.occurred_on,
      amount: row.amount, description: row.description ?? null, conversion: row.conversion,
      category: { id: category.id, name: category.name }, created_at: now, updated_at: now });
  }
  return mergeQueue({ records, categories }, local, workspace, "import:" + job, new Set(), (record) => {
    const snapshot = record.conversion;
    return { snapshot, payload: fxPayload(record, snapshot.source === "manual" ? { manual_rate: snapshot.rate } : {}) };
  });
}

function createSync({ load, save, send, clearSession = async () => {}, fetchRate, publish = () => {} }) {
  let persisted;
  let selectedOrigin;
  let token;
  let verifiedAccountId;
  let connected = false;
  let syncing = false;
  let locked = true;
  let revision = 0;
  let queue = Promise.resolve();
  let scheduled = false;
  let syncTask;
  let lastCheck;
  const rateAttempted = new Map();
  const lastRateRecord = new Map();

  function serialize(work) {
    const task = queue.then(async () => {
      persisted ??= (await load()) ?? { version: 1, active: {}, workspaces: {} };
      if (persisted.version !== 1) throw new Error("Unsupported OpenBudget offline store.");
      if (!persisted.workspaces.local) await replace("local", guestWorkspace());
      return work();
    });
    queue = task.catch(() => {});
    return task;
  }
  const linkedKey = () => persisted?.active[selectedOrigin];
  const activeKey = () => locked ? "local" : linkedKey();
  const active = () => persisted?.workspaces[activeKey()];
  const guestHasData = () => {
    const local = projection(persisted.workspaces.local);
    return local.records.size !== 0 || local.categories.size !== 0;
  };
  const needsMerge = () => !locked && active()?.snapshotKey && !active().guestDecision && guestHasData();
  function status() {
    const workspace = active();
    const entries = locked ? [] : workspace?.queue ?? [];
    const conflicts = entries.filter(({ conflict }) => conflict).map((entry) => ({
      id: entry.id, method: entry.method, path: entry.path, reason: entry.conflict.reason,
      local: entry.local, server: entry.conflict.server,
      canKeepLocal: entry.conflict.reason === "PRECONDITION_FAILED" && entry.method === "PATCH" && Boolean(entry.conflict.server?.etag),
      blocked: dependents(entries, entry.id).size - 1,
    }));
    return { state: syncing ? "syncing" : locked ? "signin" : !connected ? "offline" : conflicts.length ? "conflict" : "online",
      pending: entries.length, conflicts, revision, lastSync: workspace && (lastCheck ?? workspace.lastSync),
      ready: Boolean(workspace?.snapshotKey), online: !locked && connected, mergeRequired: Boolean(needsMerge()) };
  }
  function changed() { revision++; publish(status()); }
  function replace(key, workspace) {
    return save({ ...persisted, workspaces: { ...persisted.workspaces, [key]: workspace } }).then(() => {
      persisted = { ...persisted, workspaces: { ...persisted.workspaces, [key]: workspace } };
    });
  }
  async function lock() {
    token = undefined;
    verifiedAccountId = undefined;
    lastCheck = undefined;
    locked = true;
    if (linkedKey()) {
      const next = { ...persisted, active: { ...persisted.active } };
      delete next.active[selectedOrigin];
      await save(next);
      persisted = next;
    }
    changed();
  }
  function disconnected() {
    if (connected) { connected = false; changed(); }
  }
  async function upstream(request, useToken = true) {
    const headers = request.headers.filter(([name]) => name.toLowerCase() !== "authorization");
    if (useToken && token) headers.push(["authorization", "Bearer " + token]);
    let response;
    try {
      response = await send({ ...request, headers });
    } catch (error) {
      disconnected();
      throw new ConnectionError("The server is unavailable.", { cause: error });
    }
    const path = new URL(request.url).pathname;
    if (response.status >= 500 && (path.startsWith("/api/v1/auth/") || path === "/api/v1/account")) {
      disconnected();
      throw new ConnectionError("The server is unavailable.");
    }
    if (!connected) { connected = true; changed(); }
    return response;
  }
  async function readRemoteAccount() {
    const response = await upstream(readRequest(selectedOrigin + "/api/v1/account"));
    const account = parse(response.body);
    return { response, account, etag: header(response, "etag") };
  }
  async function bindAccount(response, expected) {
    const { account, etag } = response;
    if (!ok(response.response) || !Number.isSafeInteger(account?.id) || !account.preferences || !etag
        || expected !== undefined && account.id !== expected) {
      await lock();
      return false;
    }
    const key = selectedOrigin + "|" + account.id;
    const existing = persisted.workspaces[key];
    const workspace = existing ?? emptyWorkspace();
    const changesCurrency = workspace.snapshotKey && workspace.account.preferences.main_currency !== account.preferences.main_currency;
    const baseline = changesCurrency ? { remoteAccount: { account, etag } } : { account, etag, remoteAccount: undefined };
    const next = {
      ...persisted, active: { ...persisted.active, [selectedOrigin]: key },
      workspaces: { ...persisted.workspaces, [key]: { ...workspace, ...baseline } },
    };
    const accountChanged = !existing || linkedKey() !== key || (workspace.remoteAccount?.etag ?? workspace.etag) !== etag;
    if (accountChanged) {
      await save(next);
      persisted = next;
    }
    verifiedAccountId = account.id;
    locked = false;
    if (accountChanged) changed();
    return true;
  }
  function requestSyncSoon() {
    if (scheduled) return;
    scheduled = true;
    const timer = setTimeout(() => {
      scheduled = false;
      void sync().catch(() => {});
    }, 10);
    timer.unref?.();
  }
  async function auth(req, path) {
    if (path === "/auth/refresh" && !linkedKey()) {
      return json(200, { access_token: "desktop-local", token_type: "Bearer", expires_in: 0 });
    }
    if (path === "/auth/logout") {
      if (!locked && connected) {
        try { await upstream(req, false); }
        catch (error) { if (!(error instanceof ConnectionError)) throw error; }
      }
      await lock();
      await clearSession(selectedOrigin);
      return json(204);
    }
    const explicitSignin = path === "/auth/login" || path === "/auth/register";
    const expected = explicitSignin ? undefined : persisted.workspaces[linkedKey()]?.account.id;
    try {
      if (explicitSignin) await lock();
      const response = await upstream(req, false);
      if (!ok(response)) {
        if (path === "/auth/refresh" && response.status === 401) await lock();
        return response;
      }
      token = parse(response.body)?.access_token;
      if (!token) { await lock(); return signin(); }
      if (!await bindAccount(await readRemoteAccount(), expected)) return signin();
      changed();
      requestSyncSoon();
      // Renderer compatibility only. The real bearer token stays in the main process.
      return json(response.status, { access_token: "desktop-session", token_type: "Bearer", expires_in: 900 });
    } catch (error) {
      if (!(error instanceof ConnectionError)) throw error;
      // Only a previously active session on this exact origin can reopen offline.
      if (path === "/auth/refresh" && persisted.workspaces[linkedKey()]) {
        locked = false;
        token = undefined;
        verifiedAccountId = undefined;
        changed();
        return json(200, { access_token: "desktop-session", token_type: "Bearer", expires_in: 0 });
      }
      return offline();
    }
  }
  async function verifyAccount(expected, canRefresh = true) {
    if (!token) {
      const response = await upstream({ ...readRequest(selectedOrigin + "/api/v1/auth/refresh"), method: "POST" }, false);
      if (response.status === 401) { await lock(); return false; }
      if (!ok(response)) return false;
      token = parse(response.body)?.access_token;
    }
    if (!token) return false;
    const current = await readRemoteAccount();
    if (current.response.status === 401) {
      token = undefined;
      if (canRefresh) return verifyAccount(expected, false);
      await lock();
      return false;
    }
    if (current.response.status >= 500) return false;
    return bindAccount(current, expected);
  }
  function localRead(url, path, workspace) {
    const { account, etag } = localAccount(workspace);
    if (path === "/account") return json(200, account, [["etag", etag]]);
    if (!workspace.snapshotKey) return offline();
    const local = projection(workspace);
    if (path === "/analytics/overview") {
      try { return json(200, calculateOverview({ ...workspace, account }, url, local)); }
      catch (error) { return failure(400, "VALIDATION_ERROR", error.message); }
    }
    if (path === "/records") return localList(workspace, url, local);
    if (path === "/categories") {
      const type = url.searchParams.get("record_type");
      const sort = url.searchParams.get("sort") ?? "manual";
      const direction = url.searchParams.get("direction") === "desc" ? -1 : 1;
      return json(200, { items: categoryTree(local.categories, null, type, sort, direction), order_revision: localOrder(workspace, "categories") });
    }
    const match = /^\/(records|categories)\/(-?\d+)$/.exec(path);
    const item = match && local[match[1]].get(Number(match[2]));
    if (!match) return offline();
    if (!item) return failure(404, "NOT_FOUND", "The local copy was not found.");
    const category = match[1] === "records" ? local.categories.get(item.category.id) : undefined;
    const value = match[1] === "categories" ? { ...item, children: categoryTree(local.categories, item.id, item.record_type, "manual", 1) }
      : category ? { ...item, category: { id: category.id, name: category.name } } : item;
    return json(200, value, [["etag", item.etag]]);
  }
  async function updatePreferences(req, workspace, preferences) {
    const current = localAccount(workspace);
    const tag = header(req, "if-match");
    if (!tag) return failure(428, "PRECONDITION_REQUIRED", "If-Match is required.");
    const key = header(req, "idempotency-key");
    const prior = advancedRetry(req, "/account", workspace);
    if (prior) return prior;
    if (tag !== current.etag) return failure(412, "PRECONDITION_FAILED", "Reload your settings before saving.");
    const choices = {
      theme: ["system", "light", "dark"], language: ["en", "ru"],
      date_format: ["DD.MM.YYYY", "MM/DD/YYYY", "YYYY-MM-DD"],
      record_sort: ["occurred_on", "created_at", "updated_at"],
      record_sort_direction: ["asc", "desc"], category_sort: ["manual", "name", "created_at", "updated_at"],
      category_sort_direction: ["asc", "desc"],
    };
    if (Object.entries(preferences).some(([key, value]) => key === "timezone"
      ? !validTimezone(value) : !choices[key]?.includes(value))) {
      return failure(400, "VALIDATION_ERROR", "Invalid local preferences.");
    }
    if (!validWriteKey(key)) return failure(400, "VALIDATION_ERROR", "Invalid operation key.");
    const id = randomUUID();
    const etag = '"local-' + id + '"';
    const updated_at = new Date().toISOString();
    const account = { ...current.account, updated_at, preferences: { ...current.account.preferences, ...preferences } };
    const previous = workspace.queue.findLast((entry) => entry.local?.etag === tag && ["account", "currency"].includes(entry.kind));
    const entry = { id, key, tag, method: "PATCH", kind: "account", path: "/account", search: "",
      target: account.id, local: { preferences, updated_at, etag }, payload: JSON.stringify({ preferences }),
      initialBody: decode(req.body), initialPath: "/account", initialTag: tag, etagFrom: previous?.id,
      dependsOn: previous ? [previous.id] : [], value: account, status: 200 };
    await saveAdvanced(workspace, entry);
    return json(200, account, [["etag", etag]]);
  }
  function validWriteKey(key) {
    return key && Buffer.byteLength(key) <= 128 && key.trim() === key;
  }
  function advancedRetry(req, path, workspace) {
    const key = header(req, "idempotency-key");
    const prior = workspace.queue.find((entry) => entry.key === key);
    if (Object.hasOwn(workspace.importReceipts ?? {}, key) || Object.hasOwn(workspace.currencyReceipts ?? {}, key)
      || prior && (prior.initialBody !== decode(req.body) || prior.initialPath !== path || prior.method !== req.method
        || prior.initialTag !== header(req, "if-match") || prior.initialSearch !== (new URL(req.url).search || undefined))) {
      return failure(409, "IDEMPOTENCY_CONFLICT", "This operation key was already used for a different local change.");
    }
    return prior && json(prior.status, prior.value, prior.local?.etag ? [["etag", prior.local.etag]] : []);
  }
  async function saveAdvanced(workspace, entry, patch) {
    await replace(activeKey(), { ...workspace, ...patch, queue: [...workspace.queue, entry], localRevision: workspace.localRevision + 1 });
    changed();
    if (!locked) requestSyncSoon();
  }
  async function structureRequest(req, url, path, workspace) {
    if (!(/^\/categories\/-?\d+\/(?:move|deletion-preview)$/.test(path)
      || /^\/records\/-?\d+\/move$/.test(path) || req.method === "DELETE" && /^\/categories\/-?\d+$/.test(path))) return;
    const kind = path.startsWith("/records") ? "records" : "categories";
    if (req.method !== "GET") {
      const prior = advancedRetry(req, path, workspace);
      if (prior) return prior;
    }
    const local = projection(workspace);
    const answer = editStructure({ req, url, path, local, orderRevision: localOrder(workspace, kind) });
    if (!answer?.mutation) return answer && json(answer.status, answer.value);
    const key = header(req, "idempotency-key");
    if (!validWriteKey(key)) return failure(400, "VALIDATION_ERROR", "Invalid operation key.");
    const { mutation, status, value } = answer;
    const id = randomUUID();
    const tag = header(req, "if-match");
    const previous = workspace.queue.findLast((entry) => entry.local?.etag === tag);
    const orderChange = {};
    const body = parse(req.body);
    const deleting = Boolean(mutation.deleteSnapshot);
    if (deleting) {
      orderChange.categories = 1;
      if (mutation.effect.deletedRecords.length) orderChange.records = 1;
    } else {
      const prior = local[kind].get(mutation.target);
      const changedOrder = mutation.local.parent_id !== prior.parent_id || mutation.local.occurred_on !== prior.occurred_on
        || mutation.effect.positions.length > 0;
      if (changedOrder) orderChange[kind] = 1;
      const increments = workspace.queue.reduce((sum, entry) => sum + (entry.orderChange?.[kind] ?? 0), 0);
      body.order_revision = bumpedOrder(workspace.orderRevisions?.[kind], increments) ?? body.order_revision;
    }
    const related = new Set([mutation.target, ...(mutation.relatedIDs ?? []), ...(mutation.deleteSnapshot?.categoryIds ?? [])]);
    const affectedRecords = new Set(mutation.deleteSnapshot?.recordIds ?? []);
    const dependsOn = workspace.queue.filter((entry) => entry === previous || entry.kind === "currency" && !deleting
      || !deleting && entry.orderChange?.[kind]
      || entry.kind === kind && related.has(entry.target) || deleting && entry.kind === "records" && affectedRecords.has(entry.target))
      .map((entry) => entry.id);
    const item = { ...mutation.local, etag: '"local-' + id + '"' };
    const entry = { ...mutation, id, key, tag, kind, method: req.method, path, search: url.search, status, orderChange, structure: true,
      local: item, payload: deleting ? "" : JSON.stringify(body), etagFrom: previous?.id, dependsOn,
      initialBody: decode(req.body), initialPath: path, initialTag: tag, initialSearch: url.search || undefined };
    entry.value = deleting ? value : { [kind === "records" ? "record" : "category"]: item,
      order_revision: localOrder({ ...workspace, localRevision: workspace.localRevision + 1 }, kind) };
    await saveAdvanced(workspace, entry);
    return json(status, entry.value, [["etag", item.etag]]);
  }
  async function localCurrencyRequest(req, url, path, workspace) {
    if (!path.startsWith("/currency-jobs")) return;
    const answer = currencyRequest({ req, url, path, workspace, local: projection(workspace),
      main: localAccount(workspace).account.preferences.main_currency });
    if (!answer) return;
    if (answer.mutation) {
      const id = randomUUID();
      const entry = { ...answer.mutation, id, key: header(req, "idempotency-key"), method: "POST",
        path: "/sync/main-currency", search: "", dependsOn: workspace.queue.map((item) => item.id),
        local: { preferences: { main_currency: answer.mutation.local.main_currency }, updated_at: new Date().toISOString(), etag: '"local-' + id + '"' } };
      await saveAdvanced(workspace, entry, answer.patch);
    } else if (answer.patch) await replace(activeKey(), { ...workspace, ...answer.patch });
    return json(answer.status, answer.value, answer.headers);
  }
  async function requestImpl(req) {
    const url = new URL(req.url);
    const path = pathFor(url);
    const isAuth = req.method === "POST" && ["/auth/login", "/auth/register", "/auth/refresh", "/auth/logout"].includes(path);
    if (!selectedOrigin || isAuth && path !== "/auth/logout") {
      if (selectedOrigin !== url.origin) {
        selectedOrigin = url.origin;
        locked = true;
        token = undefined;
        verifiedAccountId = undefined;
        connected = false;
        lastCheck = undefined;
        changed();
      }
    }
    if (selectedOrigin !== url.origin) return failure(409, "DESKTOP_SERVER_CHANGED", "The selected server changed. Reload and try again.");
    if (isAuth) return auth(req, path);
    let workspace = active();
    if (!workspace) return signin();
    if (req.method === "PATCH" && path === "/account") {
      const input = parse(req.body);
      const prefs = input?.preferences;
      const account = localAccount(workspace).account;
      if (prefs && typeof prefs === "object" && !Array.isArray(prefs) &&
          Object.keys(input).every((key) => key === "preferences" || key === "email" && input.email === account.email)) {
        return updatePreferences(req, workspace, prefs);
      }
    }
    if (workspace.snapshotKey) {
      const structural = await structureRequest(req, url, path, workspace);
      if (structural) return structural;
      const currency = await localCurrencyRequest(req, url, path, workspace);
      if (currency) return currency;
    }
    const importId = /^\/imports\/([^/]+)(?:\/|$)/.exec(path)?.[1];
    const receiptKey = url.searchParams.get("key") ?? header(req, "idempotency-key");
    const localImport = path === "/imports" || path.startsWith("/imports/");
    if (workspace.snapshotKey && (path === "/exports" && req.method === "GET" && (locked || !connected || workspace.queue.length)
      || localImport && (path === "/imports" && req.method === "POST" || locked || !connected || Object.hasOwn(workspace.importJobs ?? {}, importId)
        || Object.hasOwn(workspace.importReceipts ?? {}, receiptKey)))) {
      const local = projection(workspace);
      const source = "desktop:" + persisted.workspaces.local.workspaceID;
      const result = await fileRequest({ req, url, path, workspace: { ...workspace, account: localAccount(workspace).account }, local, source, selectRecords,
        makeEntries: (rows, job) => importEntries(rows, job, local, workspace) });
      if (result) {
        if (result.workspace) {
          const queue = result.workspace.queue.map((entry) => {
            if (workspace.queue.includes(entry)) return entry;
            const currency = workspace.queue.findLast((item) => item.kind === "currency");
            return { ...entry, orderChange: { [entry.kind]: 1 }, dependsOn: currency ? [...entry.dependsOn, currency.id] : entry.dependsOn };
          });
          await replace(activeKey(), { ...result.workspace, account: workspace.account, queue });
          if (workspace.localRevision !== result.workspace.localRevision) {
            changed();
            requestSyncSoon();
          }
        }
        return result.body ? { status: result.status, headers: result.headers, body: result.body }
          : json(result.status, result.value, result.headers);
      }
    }
    const info = operation(req.method, path);
    if (info && workspace.snapshotKey) {
      const queued = await enqueue(req, url, path, info, workspace);
      if (queued) return queued;
    }
    workspace = active();
    if (req.method === "GET" && (locked || !connected || workspace.snapshotKey &&
        (/^\/(?:records|categories)(?:\/-?\d+)?$/.test(path) || path === "/account" || path === "/analytics/overview"))) {
      return localRead(url, path, workspace);
    }
    if (locked || !connected) return offline();
    if ((req.method !== "GET" || path === "/exports") && workspace.queue.length) {
      return failure(409, "DESKTOP_PENDING_CHANGES", "Synchronize or resolve your local changes before using this feature.");
    }
    try {
      const response = await upstream(req);
      if (req.method === "GET" && unavailable(response)) {
        disconnected();
        return localRead(url, path, workspace);
      }
      if (ok(response) && req.method === "PATCH" && path === "/account" && header(response, "x-session-revoked") === "true") {
        await lock();
        await clearSession(selectedOrigin);
        return response;
      }
      if (ok(response) && req.method !== "GET") requestSyncSoon();
      if (ok(response) && path === "/account") {
        const remote = { response, account: parse(response.body), etag: header(response, "etag") };
        if (!await bindAccount(remote, workspace.account.id)) return signin();
      }
      return response;
    } catch (error) {
      if (!(error instanceof ConnectionError)) throw error;
      return req.method === "GET" ? localRead(url, path, workspace) : offline();
    }
  }
  async function enqueue(req, url, path, info, workspace) {
    const { kind } = info;
    const target = req.method === "POST" ? workspace.nextId : info.target;
    const input = req.method === "DELETE" ? {} : parse(req.body);
    const tag = header(req, "if-match");
    const key = header(req, "idempotency-key");
    const local = projection(workspace);
    if (Object.hasOwn(workspace.importReceipts ?? {}, key) || Object.hasOwn(workspace.currencyReceipts ?? {}, key)) {
      return failure(409, "IDEMPOTENCY_CONFLICT", "This operation key was already used for a local import.");
    }
    const prior = workspace.queue.find((entry) => entry.key === key);
    if (prior) {
      if (prior.status || prior.initialBody !== decode(req.body) || prior.initialPath !== path || prior.method !== req.method || prior.initialTag !== tag) {
        return failure(409, "IDEMPOTENCY_CONFLICT", "This operation key was already used for a different local change.");
      }
      return queuedResponse(prior);
    }
    if (!input || typeof input !== "object" || Array.isArray(input) || req.method !== "DELETE" && !Object.keys(input).length) {
      return failure(400, "VALIDATION_ERROR", "Invalid local changes.");
    }
    const draft = optimistic(workspace, local, info, req.method, input, target, tag);
    if (draft.error) {
      return (!connected || workspace.queue.length) ? draft.error : undefined;
    }
    if (!key || key.length > 128 || key.trim() !== key) return failure(400, "VALIDATION_ERROR", "Invalid operation key.");
    const id = randomUUID();
    const draftItem = { ...draft.value, etag: '"local-' + id + '"' };
    const latestLocal = (kind, target) => workspace.queue.findLast((entry) => entry.local?.etag === tag
      && (entry.kind === kind && entry.target === target || entry.kind === "currency" && kind === "records"));
    const previous = tag?.startsWith('"local-') ? latestLocal(kind, target) : undefined;
    const relatedId = kind === "records" ? draft.value.category?.id : draft.value.parent_id;
    const related = relatedId < 0 ? workspace.queue.find((entry) => entry.kind === "categories" && entry.method === "POST" && entry.target === relatedId) : undefined;
    const currency = kind === "records" && workspace.queue.findLast((entry) => entry.kind === "currency");
    const dependencies = [...new Set([previous?.id, related?.id, currency?.id].filter(Boolean))];
    const affectsOrder = req.method === "POST" || req.method === "DELETE" || kind === "records" &&
      draft.value.occurred_on !== local.records.get(target)?.occurred_on;
    const entry = { id, key, method: req.method, kind, target, path, search: url.search, tag, etagFrom: previous?.id,
      payload: kind === "records" && req.method !== "DELETE" ? JSON.stringify(fxPayload(draftItem, input, local.records.get(target))) : decode(req.body),
      initialBody: decode(req.body), initialPath: path, initialTag: tag,
      dependsOn: dependencies, local: draftItem, orderChange: affectsOrder ? { [kind]: 1 } : undefined };
    const existingQueue = workspace.queue.length;
    await replace(activeKey(), { ...workspace, queue: [...workspace.queue, entry], nextId: req.method === "POST" ? target - 1 : workspace.nextId,
      localRevision: workspace.localRevision + 1 });
    if (connected && !existingQueue && verifiedAccountId === workspace.account.id) {
      try {
        const response = await upstream(writeRequest(entry));
        if (ok(response)) {
          await acknowledge(entry, response);
          requestSyncSoon();
          return response;
        }
        if (response.status < 500 && ![401, 429].includes(response.status)) {
          const current = active();
          await replace(activeKey(), { ...current, queue: current.queue.filter((item) => item.id !== id) });
          return response;
        }
        if (response.status === 401) { token = undefined; verifiedAccountId = undefined; }
      } catch (error) {
        // The durable request survives an uncertain transport failure.
        if (!(error instanceof ConnectionError)) throw error;
      }
    }
    changed();
    if (connected || locked && fetchRate) requestSyncSoon();
    return queuedResponse(entry);
  }
  function queuedResponse(entry) {
    return json(entry.method === "POST" ? 201 : entry.method === "DELETE" ? 204 : 200, entry.local,
      [["etag", entry.local.etag], ["x-openbudget-sync", "pending"]]);
  }
  function writeRequest(entry) {
    const headers = [["idempotency-key", entry.key], ["content-type", "application/json"]];
    if (entry.tag) headers.push(["if-match", entry.tag]);
    let payload = entry.payload;
    if (entry.kind === "currency") {
      const rows = [...entry.effect.rows].sort((a, b) => a.id - b.id);
      const revision = createHash("sha256");
      const rates = [];
      for (const { id, etag, conversion } of rows) {
        revision.update(id + ":" + etag + "\n");
        if (conversion.source_currency === conversion.target_currency) continue;
        if (conversion.source === "manual") rates.push({ id, manual_rate: conversion.rate });
        else if (conversion.rate && conversion.effective_date) {
          rates.push({ id, deferred_conversion: { rate: conversion.rate, effective_date: conversion.effective_date } });
        }
      }
      payload = JSON.stringify({ source_currency: entry.effect.sourceCurrency, target_currency: entry.effect.targetCurrency,
        record_revision: revision.digest("hex"), rates });
    }
    return { url: selectedOrigin + "/api/v1" + entry.path + entry.search, method: entry.method, headers,
      body: payload ? Buffer.from(payload) : null };
  }
  async function acknowledge(entry, response) {
    let workspace = active();
    if (entry.kind === "currency") {
      if (!await verifyAccount(workspace.account.id) || !await refreshSnapshot()) return false;
      workspace = active();
      const records = new Map(workspace.records.map((record) => [record.id, record]));
      const queue = workspace.queue.filter((item) => item.id !== entry.id)
        .map((waiting) => rebaseLocalDependency(waiting, entry, waiting.kind === "account"
          ? { ...workspace.account, etag: workspace.etag } : records.get(waiting.target), records));
      await replace(activeKey(), { ...workspace, queue, localRevision: workspace.localRevision + 1 });
      changed();
      return true;
    }
    const result = parse(response.body);
    if (entry.kind === "account") {
      const tag = header(response, "etag");
      if (!result?.preferences || !tag) throw new Error("The server returned incompatible account preferences.");
      const queue = workspace.queue.filter((item) => item.id !== entry.id)
        .map((waiting) => rebaseLocalDependency(waiting, entry, { ...result, etag: tag }));
      await replace(activeKey(), { ...workspace, account: result, etag: tag, queue, localRevision: workspace.localRevision + 1 });
      changed();
      return true;
    }
    const saved = entry.structure ? result?.record ?? result?.category : result;
    const entity = saved && { ...saved, position: saved.position ?? entry.local.position };
    if (entry.method !== "DELETE" && (!entity || !Number.isSafeInteger(entity.id) || entity.id < 1 || typeof entity.etag !== "string")) {
      throw new Error("The server returned an incompatible saved resource.");
    }
    let data;
    if (entry.structure) {
      const local = { records: new Map(workspace.records.map((item) => [item.id, item])),
        categories: new Map(workspace.categories.map((item) => [item.id, item])) };
      applyStructure(local, entity ? { ...entry, local: entity } : entry);
      data = { records: [...local.records.values()], categories: [...local.categories.values()] };
    } else data = { [entry.kind]: entity ? putResource(workspace[entry.kind], entry.kind === "categories" ? { ...entity, children: undefined } : entity)
      : workspace[entry.kind].filter(({ id }) => id !== entry.target) };
    const remaining = workspace.queue.filter((item) => item.id !== entry.id).map((waiting) => rebaseLocalDependency(waiting, entry, entity));
    const portableIdentities = { ...workspace.portableIdentities };
    if (entry.kind === "records" && portableIdentities[entry.target] && entry.target !== entity?.id) {
      if (entity) portableIdentities[entity.id] = portableIdentities[entry.target];
      delete portableIdentities[entry.target];
    }
    const orderRevisions = { ...workspace.orderRevisions };
    for (const [kind, count] of Object.entries(entry.orderChange ?? {})) orderRevisions[kind] = bumpedOrder(orderRevisions[kind], count);
    if (entry.structure && result?.order_revision) orderRevisions[entry.kind] = result.order_revision;
    await replace(activeKey(), { ...workspace, ...data, orderRevisions, queue: remaining, portableIdentities, localRevision: workspace.localRevision + 1 });
    changed();
    return true;
  }
  async function conflict(entry, response) {
    const workspace = active();
    const reason = parse(response.body)?.error?.code ?? ({ 400: "VALIDATION_ERROR", 404: "NOT_FOUND", 409: "CONFLICT", 412: "PRECONDITION_FAILED" })[response.status] ?? "REQUEST_FAILED";
    let server = null;
    let deleted = false;
    if (entry.target > 0) {
      try {
        const path = ["account", "currency"].includes(entry.kind) ? "/account" : "/" + entry.kind + "/" + entry.target;
        const result = await upstream(readRequest(selectedOrigin + "/api/v1" + path));
        if (ok(result)) server = { ...parse(result.body), etag: header(result, "etag") ?? parse(result.body)?.etag };
        deleted = result.status === 404;
      } catch (error) {
        // Preserve the conflict even if its remote details cannot be loaded.
        if (!(error instanceof ConnectionError)) throw error;
      }
    }
    const next = { ...workspace, queue: workspace.queue.map((item) => item.id === entry.id ? { ...item, conflict: { reason, server } } : item) };
    if (server && Array.isArray(workspace[entry.kind])) next[entry.kind] = putResource(workspace[entry.kind],
      entry.kind === "categories" ? { ...server, children: undefined } : server);
    else if (deleted && Array.isArray(workspace[entry.kind])) next[entry.kind] = workspace[entry.kind].filter((item) => item.id !== entry.target);
    await replace(activeKey(), next);
    changed();
  }
  async function hydrate() {
    const workspace = active();
    const makeRead = (path) => upstream(readRequest(selectedOrigin + "/api/v1" + path));
    const probe = await makeRead("/sync/changes");
    if (probe.status !== 404 && !ok(probe)) return;
    const baseline = ok(probe) ? parse(probe.body) : undefined;
    if (baseline && !validChangePage(baseline)) return;
    const trees = await Promise.all(types.map((type) => makeRead("/categories?record_type=" + type + "&sort=manual&direction=asc")));
    if (trees.some((tree) => !ok(tree))) return;
    const categoryPages = trees.map((tree) => parse(tree.body));
    const categories = categoryPages.flatMap((page) => flatten(page?.items ?? []));
    const records = [];
    const cursorSet = new Set();
    let cursor;
    let orderRevision;
    do {
      const result = await makeRead("/records?record_type=all&sort=occurred_on&direction=desc&limit=1000" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""));
      if (!ok(result)) return;
      const page = parse(result.body);
      if (!Array.isArray(page?.items) || orderRevision && page.order_revision !== orderRevision) return;
      orderRevision = page.order_revision;
      records.push(...page.items);
      cursor = page.next_cursor;
      if (cursor && cursorSet.has(cursor)) return;
      cursorSet.add(cursor);
    } while (cursor);
    if (baseline) {
      const probeAfter = await makeRead("/sync/changes");
      const end = ok(probeAfter) && parse(probeAfter.body);
      if (!validChangePage(end) || end.cursor !== baseline.cursor) return;
    }
    return storeSnapshot(workspace, categories, records, baseline?.cursor, {
      records: baseline?.record_order_revision ?? orderRevision,
      categories: baseline?.category_order_revision ?? categoryPages[0]?.order_revision,
    });
  }
  async function refreshSnapshot() {
    const workspace = active();
    if (workspace.syncCursor === undefined) return hydrate();
    const state = { records: new Map(workspace.records.map((record) => [record.id, record])),
      categories: new Map(workspace.categories.map((category) => [category.id, category])) };
    let cursor = workspace.syncCursor;
    let page;
    do {
      const response = await upstream(readRequest(selectedOrigin + "/api/v1/sync/changes?limit=1000&after=" + encodeURIComponent(cursor)));
      if (response.status === 409 || response.status === 404) return hydrate();
      if (!ok(response)) return;
      page = parse(response.body);
      if (!validChangePage(page) || BigInt(page.cursor) < BigInt(cursor) || page.has_more && page.cursor === cursor) return;
      for (const change of page.changes) {
        const collection = state[change.kind];
        if (!collection || !Number.isSafeInteger(change.id) || change.id <= 0) return;
        if (change.item === null) collection.delete(change.id);
        else {
          if (!change.item || change.item.id !== change.id) return;
          collection.set(change.id, { ...change.item, position: change.position ?? change.item.position });
        }
      }
      cursor = page.cursor;
    } while (page.has_more);
    return storeSnapshot(workspace, [...state.categories.values()], [...state.records.values()], cursor, {
      records: page.record_order_revision, categories: page.category_order_revision,
    });
  }
  function validChangePage(page) {
    return page && typeof page.cursor === "string" && /^\d{1,19}$/.test(page.cursor) && Array.isArray(page.changes) &&
      typeof page.has_more === "boolean" && typeof page.record_order_revision === "string" &&
      typeof page.category_order_revision === "string";
  }
  async function storeSnapshot(workspace, categories, received, syncCursor, orderRevisions) {
    const { account, etag } = workspace.remoteAccount ?? workspace;
    const categoryNames = new Map(categories.map(({ id, name }) => [id, name]));
    if (received.some((record) => !categoryNames.has(record.category.id)
        || record.conversion.target_currency !== account.preferences.main_currency)) return;
    const datePositions = new Map();
    const records = received.map((record) => {
      const fallback = (datePositions.get(record.occurred_on) ?? 0) + 1;
      datePositions.set(record.occurred_on, fallback);
      return { ...record, position: record.position ?? String(fallback),
        category: { ...record.category, name: categoryNames.get(record.category.id) } };
    });
    const snapshotKey = createHash("sha256").update(JSON.stringify([categories, records])).digest("hex");
    lastCheck = new Date().toISOString();
    const dataChanged = Boolean(workspace.remoteAccount) || workspace.snapshotKey !== snapshotKey ||
      JSON.stringify(workspace.orderRevisions) !== JSON.stringify(orderRevisions);
    if (dataChanged || workspace.syncCursor !== syncCursor || !workspace.lastSync) {
      const observations = rememberObservations(workspace.observations ?? [], records, account.preferences.main_currency);
      await replace(activeKey(), { ...workspace, account, etag, remoteAccount: undefined,
        categories, records, observations, snapshotKey, syncCursor, orderRevisions, lastSync: lastCheck });
      if (dataChanged) changed();
    }
    return true;
  }
  async function warmRates() {
    if (!fetchRate) return;
    const workspace = active();
    const records = [...projection(workspace).records.values()];
    const main = localAccount(workspace).account.preferences.main_currency;
    const pairs = new Map(records.filter((record) => record.currency !== main).map((record) => [record.currency + "|latest", [record.currency]]));
    if (locked) for (const record of records) {
      if (record.conversion.status) pairs.set(record.currency + "|" + record.occurred_on, [record.currency, record.occurred_on]);
    }
    const now = Date.now();
    const requests = [...pairs.values()].filter(([currency, date]) => (rateAttempted.get(currency + "|" + main + "|" + date) ?? 0) < now)
      .slice(0, 8);
    if (!requests.length) return;
    const fetched = await Promise.all(requests.map(async ([currency, date]) => {
      const key = currency + "|" + main + "|" + date;
      let observation;
      try { observation = await fetchRate(currency, main, date); } catch { /* Retry when the network recovers. */ }
      rateAttempted.set(key, now + (observation ? 15 * 60_000 : 30_000));
      return observation;
    }));
    const byDate = new Map((workspace.observations ?? []).map((item) => [JSON.stringify([item.base, item.quote, item.date]), item]));
    for (const item of fetched.filter(Boolean)) byDate.set(JSON.stringify([item.base, item.quote, item.date]), item);
    const observations = [...byDate.values()];
    if (!fetched.some(Boolean)) return;
    let queue = workspace.queue;
    if (locked) {
      const latest = new Map();
      const current = new Map(records.map((record) => [record.id, record]));
      for (const entry of queue) {
        if (entry.kind === "records") latest.set(entry.target, entry.id);
        if (entry.kind === "currency") for (const row of entry.effect.rows) latest.set(row.id, entry.id);
      }
      const refreshed = (id, entry) => {
        const record = current.get(id);
        if (latest.get(id) !== entry.id || !record?.conversion.status || record.conversion.target_currency !== main) return;
        return resolveConversion({ amount: record.amount, currency: record.currency, date: record.occurred_on, main, observations });
      };
      queue = queue.map((entry) => {
        if (entry.kind === "currency") {
          const rows = entry.effect.rows.map((row) => {
            const conversion = refreshed(row.id, entry);
            return conversion ? { ...row, conversion } : row;
          });
          return { ...entry, effect: { ...entry.effect, rows } };
        }
        const conversion = entry.kind === "records" && refreshed(entry.target, entry);
        return conversion ? { ...entry, local: { ...entry.local, conversion } } : entry;
      });
    }
    await replace(activeKey(), { ...workspace, observations, queue });
    if (locked) changed();
  }
  async function reconcileRates() {
    const workspace = active();
    const queued = new Set(workspace.queue.filter(({ kind }) => kind === "records").map(({ target }) => target));
    const pending = workspace.records.filter((record) => record.conversion.status && !queued.has(record.id));
    const start = pending.findIndex((record) => record.id === lastRateRecord.get(activeKey())) + 1;
    const batch = pending.slice(start, start + 12);
    if (batch.length < 12) batch.push(...pending.slice(0, Math.min(start, 12 - batch.length)));
    let records = workspace.records;
    for (const record of batch) {
      const response = await upstream({ url: selectedOrigin + "/api/v1/records/" + record.id + "/reconcile-rate",
        method: "POST", headers: [["if-match", record.etag]], body: null });
      if (response.status === 429 || unavailable(response)) break;
      lastRateRecord.set(activeKey(), record.id);
      if (!ok(response)) continue;
      const next = parse(response.body);
      if (next?.id === record.id && next.etag !== record.etag) records = putResource(records, next);
    }
    if (records !== workspace.records) {
      const observations = rememberObservations(workspace.observations ?? [], records, workspace.account.preferences.main_currency);
      await replace(activeKey(), { ...workspace, records, observations, localRevision: workspace.localRevision + 1 });
      changed();
    }
  }
  function buildMerge() {
    if (!needsMerge()) return null;
    const guest = persisted.workspaces.local;
    const workspace = active();
    const local = projection(guest);
    const remote = projection(workspace);
    const token = createHash("sha256").update(JSON.stringify([linkedKey(), guest.workspaceID, guest.localRevision,
      workspace.snapshotKey, workspace.localRevision])).digest("hex");
    return { local, remote, token, ...previewMerge(local, remote) };
  }
  async function syncImpl() {
    const workspace = active();
    if (!workspace) return status();
    if (locked) {
      await warmRates();
      return status();
    }
    syncing = !workspace.snapshotKey || workspace.queue.length > 0;
    if (syncing) publish(status());
    try {
      if (await verifyAccount(workspace.account.id)) {
        let canRefresh = true;
        while (!locked && active()) {
          const entries = active().queue;
          const blocked = new Set(entries.map(({ id }) => id));
          const entry = entries.find((item) => !item.conflict && item.dependsOn.every((id) => !blocked.has(id)));
          if (!entry) break;
          const response = await upstream(writeRequest(entry));
          if (ok(response)) {
            if (!await acknowledge(entry, response)) break;
          }
          else if (response.status === 401 && canRefresh) {
            canRefresh = false;
            token = undefined;
            if (!await verifyAccount(workspace.account.id)) break;
          } else if (response.status === 401 || response.status === 429 || response.status >= 500) break;
          else await conflict(entry, response);
        }
        if (!locked && active()) {
          await refreshSnapshot();
          if (active().snapshotKey && !active().queue.some((item) => item.kind === "currency")) await reconcileRates();
          await warmRates();
        }
      }
    } catch (error) {
      // Keep the queue and last complete snapshot through outages.
      if (!(error instanceof ConnectionError)) throw error;
    }
    finally { syncing = false; publish(status()); }
    return status();
  }
  function sync() {
    syncTask ??= serialize(syncImpl).finally(() => { syncTask = undefined; });
    return syncTask;
  }
  return {
    status, sync,
    request: (req) => serialize(() => requestImpl(req)),
    mergePreview: () => serialize(() => {
      const preview = buildMerge();
      return preview && { token: preview.token, count: preview.count, categoryCount: preview.categoryCount, duplicates: preview.duplicates };
    }),
    merge: (choice) => serialize(async () => {
      if (locked || !needsMerge()) throw new Error("No local budget to merge.");
      if (choice.mode === "merge") {
        if (!await verifyAccount(active().account.id)) throw new Error("Sign in again before merging.");
        if (!await refreshSnapshot()) throw new Error("The server preview could not be refreshed. Try again.");
      }
      const preview = buildMerge();
      if (!preview || preview.token !== choice.token) throw new Error("The budgets changed. Reload the preview.");
      const workspace = active();
      if (choice.mode === "separate") {
        await replace(activeKey(), { ...workspace, guestDecision: "separate" });
      } else {
        const candidates = new Map(preview.duplicates.map(({ local, matches }) => [local.id, matches]));
        const assigned = new Set();
        for (const id of new Set(choice.oneRecord)) {
          const available = candidates.get(id)?.find((match) => !assigned.has(match.id));
          if (!available) throw new Error("Each server transaction can stand for only one local transaction.");
          assigned.add(available.id);
        }
        const guest = persisted.workspaces.local;
        const main = localAccount(workspace).account.preferences.main_currency;
        const { entries, nextId } = mergeQueue(preview.local, preview.remote, workspace, guest.workspaceID, new Set(choice.oneRecord), (record) => {
          const sameTarget = record.conversion.target_currency === main;
          const manualRate = sameTarget && record.conversion.source === "manual" ? record.conversion.rate : undefined;
          const snapshot = sameTarget ? record.conversion : resolveConversion({
            amount: record.amount, currency: record.currency, date: record.occurred_on, main, observations: workspace.observations ?? [],
          });
          return { snapshot, payload: fxPayload({ ...record, conversion: snapshot }, manualRate ? { manual_rate: manualRate } : {}) };
        });
        const currency = workspace.queue.findLast((item) => item.kind === "currency");
        const queued = entries.map((entry) => ({ ...entry, orderChange: { [entry.kind]: 1 },
          dependsOn: currency ? [...entry.dependsOn, currency.id] : entry.dependsOn }));
        await replace(activeKey(), { ...workspace, guestDecision: "merged", nextId, queue: [...workspace.queue, ...queued],
          localRevision: workspace.localRevision + 1 });
        requestSyncSoon();
      }
      changed();
      return status();
    }),
    resolve: (id, action) => serialize(async () => {
      const workspace = active();
      const entry = workspace?.queue.find((item) => item.id === id && item.conflict);
      if (!entry || locked) return status();
      let queue;
      if (action === "keep-local") {
        const tag = entry.conflict.server?.etag;
        if (!tag || entry.method !== "PATCH" || entry.conflict.reason !== "PRECONDITION_FAILED") return status();
        queue = workspace.queue.map((item) => item.id === id
          ? { ...item, key: randomUUID(), tag, initialTag: tag, conflict: undefined } : item);
      } else if (action === "discard") {
        const discard = dependents(workspace.queue, id);
        queue = workspace.queue.filter((item) => !discard.has(item.id));
      } else {
        return status();
      }
      await replace(activeKey(), { ...workspace, queue, localRevision: workspace.localRevision + 1 });
      changed();
      requestSyncSoon();
      return status();
    }),
  };
}

function validTimezone(value) {
  if (typeof value !== "string" || !value) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; }
  catch { return false; }
}

function putResource(resources, entity) {
  const index = resources.findIndex(({ id }) => id === entity.id);
  if (index < 0) return [...resources, entity];
  if (resources[index].occurred_on !== entity.occurred_on) {
    return [...resources.filter(({ id }) => id !== entity.id), entity];
  }
  return resources.map((current, i) => i === index ? entity : current);
}
function dependents(queue, id) {
  const discard = new Set([id]);
  for (const entry of queue) if (entry.dependsOn.some((dependency) => discard.has(dependency))) discard.add(entry.id);
  return discard;
}
function rebaseLocalDependency(waiting, completed, entity, records) {
  const next = { ...waiting, dependsOn: waiting.dependsOn.filter((item) => item !== completed.id) };
  if (waiting.etagFrom === completed.id && entity) {
    next.tag = entity.etag;
    next.etagFrom = undefined;
  }
  if (waiting.kind === "currency") {
    const rows = waiting.effect.rows.map((row) => {
      if (completed.kind === "records" && entity && row.id === completed.target) {
        return { ...row, id: entity.id, etag: row.etag === completed.local.etag ? entity.etag : row.etag };
      }
      if (records && row.etag === completed.local.etag && records.has(row.id)) return { ...row, etag: records.get(row.id).etag };
      return row;
    });
    return { ...next, effect: { ...waiting.effect, rows } };
  }
  if (!entity) return next;
  if (waiting.structure) {
    if (completed.target < 0 && completed.method === "POST") {
      const mapped = (id) => id === completed.target ? entity.id : id;
      if (waiting.target === completed.target && waiting.kind === completed.kind) {
        next.target = entity.id;
        next.path = waiting.path.replace("/" + completed.target, "/" + entity.id);
        next.local = { ...next.local, id: entity.id };
      }
      if (waiting.deleteSnapshot) {
        const categoryIds = completed.kind === "categories" ? waiting.deleteSnapshot.categoryIds.map(mapped) : waiting.deleteSnapshot.categoryIds;
        const recordIds = completed.kind === "records" ? waiting.deleteSnapshot.recordIds.map(mapped) : waiting.deleteSnapshot.recordIds;
        const { category_count, record_count, snapshot } = deletionPreview(categoryIds, recordIds);
        next.deleteSnapshot = { categoryIds, recordIds };
        next.effect = { deletedCategories: categoryIds, deletedRecords: recordIds };
        next.search = "?" + new URLSearchParams({ expected_category_count: category_count, expected_record_count: record_count, expected_snapshot: snapshot });
      } else if (completed.kind === waiting.kind) {
        const body = JSON.parse(waiting.payload);
        for (const field of ["before_id", "after_id", "parent_id"]) {
          if (body[field] === completed.target) body[field] = entity.id;
        }
        next.payload = JSON.stringify(body);
        if (next.local.parent_id === completed.target) next.local = { ...next.local, parent_id: entity.id };
        next.effect = { positions: waiting.effect.positions.map(({ id, position }) => ({ id: mapped(id), position })) };
      }
    }
    return next;
  }
  if (completed.method === "POST" && waiting.kind === completed.kind && waiting.target === completed.target) {
    next.target = entity.id;
    next.path = "/" + waiting.kind + "/" + entity.id;
    next.local = { ...waiting.local, id: entity.id };
  }
  if (completed.method === "POST" && completed.kind === "categories") {
    const request = JSON.parse(waiting.payload || "{}");
    if (waiting.kind === "records" && waiting.local.category?.id === completed.target) {
      if (request.category_id === completed.target) {
        request.category_id = entity.id;
        next.payload = JSON.stringify(request);
      }
      next.local = { ...next.local, category: { id: entity.id, name: entity.name } };
    } else if (waiting.kind === "categories" && waiting.local.parent_id === completed.target) {
      if (request.parent_id === completed.target) {
        request.parent_id = entity.id;
        next.payload = JSON.stringify(request);
      }
      next.local = { ...next.local, parent_id: entity.id };
    }
  }
  return next;
}

module.exports = { createSync };
