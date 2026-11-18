"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { calculateOverview, currencyPrecision, resolveConversion } = require("./local-budget.cjs");

const header = (req, name) => req.headers.find(([key]) => key.toLowerCase() === name)?.[1];
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isID = (value) => Number.isSafeInteger(value) && value !== 0;
const own = (map, key) => map && Object.hasOwn(map, key) ? map[key] : undefined;
const asJSON = (body) => {
  try { return JSON.parse(Buffer.from(body ?? []).toString("utf8")); }
  catch { return undefined; }
};
const problem = (status, code, message) => ({ status, value: { error: { code, message } } });
const invalid = (message) => problem(400, "VALIDATION_ERROR", message);
const conflict = (message) => problem(409, "CONFLICT", message);
const missing = (message) => problem(404, "NOT_FOUND", message);
const stale = (message) => problem(412, "PRECONDITION_FAILED", message);
const precondition = () => problem(428, "PRECONDITION_REQUIRED", "If-Match is required.");
const jobID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function positionOf(item) {
  const position = item.position;
  return (typeof position === "string" && /^\d+$/.test(position)
    || Number.isSafeInteger(position) && position >= 0) ? BigInt(position) : undefined;
}

// Preserve insertion order for items loaded from older local snapshots.
function comparePosition(a, b, direction = 1) {
  const x = positionOf(a);
  const y = positionOf(b);
  if (x === undefined) return y === undefined ? 0 : -direction;
  if (y === undefined) return direction;
  return x === y ? a.id - b.id : direction * (x < y ? -1 : 1);
}

function subtree(categories, root) {
  const children = new Map();
  for (const { id, parent_id } of categories.values()) {
    const siblings = children.get(parent_id) ?? [];
    siblings.push(id);
    children.set(parent_id, siblings);
  }
  const visited = new Set();
  let height = 0;
  const remaining = [[root, 1]];
  while (remaining.length) {
    const [id, depth] = remaining.pop();
    if (visited.has(id)) throw new Error("Category tree contains a cycle.");
    visited.add(id);
    height = Math.max(height, depth);
    for (const child of children.get(id) ?? []) remaining.push([child, depth + 1]);
  }
  return { ids: visited, height };
}

function deletionPreview(categoryIds, recordIds) {
  const hash = createHash("sha256");
  for (const id of [...categoryIds].sort((a, b) => a - b)) hash.update("category:" + id + "\n");
  for (const id of [...recordIds].sort((a, b) => a - b)) hash.update("record:" + id + "\n");
  return { category_count: categoryIds.length, record_count: recordIds.length, snapshot: hash.digest("hex") };
}

function categoryDeletionState(local, id) {
  if (!local.categories.has(id)) return undefined;
  const { ids } = subtree(local.categories, id);
  const categoryIds = [...ids];
  const recordIds = [...local.records.values()].filter((record) => ids.has(record.category.id)).map((record) => record.id);
  return { categoryIds, recordIds, preview: deletionPreview(categoryIds, recordIds) };
}

function destinationPosition(items, target, before, after) {
  const sorted = [...items].sort(comparePosition);
  const previous = sorted.findIndex(({ id }) => id === target);
  const ordered = sorted.filter(({ id }) => id !== target);
  const anchor = before ?? after;
  const index = anchor == null ? ordered.length : ordered.findIndex(({ id }) => id === anchor);
  if (index < 0) return undefined;
  const next = index + (after == null ? 0 : 1);
  if (previous === next) return [];
  ordered.splice(next, 0, { id: target });
  return ordered.map(({ id }, i) => ({ id, position: String(i + 1) }));
}

function canReparent(categories, current, destination) {
  const branch = subtree(categories, current.id);
  let ancestor = destination;
  let depth = 0;
  while (ancestor !== null) {
    const parent = categories.get(ancestor);
    if (!parent || parent.record_type !== current.record_type || branch.ids.has(ancestor)
      || ++depth + branch.height > 5) return false;
    ancestor = parent.parent_id;
  }
  return true;
}

function validDate(value) {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function editStructure({ req, url, path, local, orderRevision }) {
  const match = /^\/(categories|records)\/(-?\d+)(?:\/(move|deletion-preview))?$/.exec(path);
  if (!match) return undefined;
  const [, kind, rawTarget, action] = match;
  const target = Number(rawTarget);
  const previewing = req.method === "GET" && action === "deletion-preview" && kind === "categories";
  const deleting = req.method === "DELETE" && !action && kind === "categories";
  const moving = req.method === "POST" && action === "move";
  if (!previewing && !deleting && !moving) return undefined;
  if (!isID(target)) return invalid("Invalid resource ID.");
  const current = local[kind].get(target);
  if (!current) return missing("The local copy was not found.");
  if (!previewing) {
    const tag = header(req, "if-match");
    if (!tag) return precondition();
    if (tag !== current.etag) return stale("The local copy changed. Refresh before saving.");
  }
  if (previewing || deleting) {
    const { categoryIds, recordIds, preview } = categoryDeletionState(local, target);
    if (previewing) return { status: 200, value: preview };
    if (url.searchParams.get("expected_category_count") !== String(preview.category_count)
      || url.searchParams.get("expected_record_count") !== String(preview.record_count)
      || url.searchParams.get("expected_snapshot") !== preview.snapshot) {
      return conflict("Category contents changed. Review the updated deletion count and confirm again.");
    }
    return { status: 204, mutation: { kind, target, local: current,
      effect: { deletedCategories: categoryIds, deletedRecords: recordIds },
      deleteSnapshot: { categoryIds, recordIds } } };
  }

  const body = asJSON(req.body);
  const category = kind === "categories";
  const field = category ? "parent_id" : "occurred_on";
  if (!isObject(body) || !Object.hasOwn(body, field) || typeof body.order_revision !== "string"
    || Object.keys(body).some((name) => ![field, "order_revision", "before_id", "after_id"].includes(name))
    || [body.before_id, body.after_id].some((anchor) => anchor != null && !isID(anchor))
    || body.before_id != null && body.after_id != null) return invalid("Invalid placement.");
  if (body.order_revision !== orderRevision) return stale("The local order changed. Reload and retry.");
  const destination = body[field];
  if (category) {
    if (!canReparent(local.categories, current, destination)) return invalid("Invalid category parent or subtree depth.");
  } else if (!validDate(destination)) return invalid("Invalid destination date.");

  const siblings = [...local[kind].values()].filter((item) =>
    item[field] === destination && (!category || item.record_type === current.record_type));
  const positions = destinationPosition(siblings, target, body.before_id, body.after_id);
  if (!positions) return invalid("Placement anchor must be a different item in the destination.");
  const item = { ...current, [field]: destination, position: positions.find(({ id }) => id === target)?.position ?? current.position,
    ...(current[field] !== destination ? { updated_at: new Date().toISOString() } : {}) };
  const relatedIDs = [body.before_id, body.after_id, ...(category ? [destination] : [])].filter(isID);
  return { status: 200, value: { [category ? "category" : "record"]: item, order_revision: orderRevision },
    mutation: { kind, target, local: item, effect: { positions }, relatedIDs, orderRevision } };
}

function applyStructure(local, entry) {
  const effect = entry.effect;
  if (!effect || !effect.deletedCategories && !effect.positions) return false;
  // The conflict card retains the original intent. Show the live tree while it is reviewed.
  if (entry.conflict) return true;
  if (effect.deletedCategories) {
    const current = categoryDeletionState(local, entry.target);
    if (current?.preview.snapshot !== deletionPreview(effect.deletedCategories, effect.deletedRecords).snapshot) return true;
    for (const id of effect.deletedCategories) local.categories.delete(id);
    for (const id of effect.deletedRecords) local.records.delete(id);
  } else {
    const items = local[entry.kind];
    const current = items.get(entry.target);
    const category = entry.kind === "categories";
    const field = category ? "parent_id" : "occurred_on";
    if (!current || category && !canReparent(local.categories, current, entry.local.parent_id)) return true;
    items.set(entry.target, { ...entry.local, position: entry.local.position ?? current.position });
    for (const { id, position } of effect.positions) {
      const value = items.get(id);
      if (value && value[field] === entry.local[field] && (!category || value.record_type === entry.local.record_type)) {
        items.set(id, { ...value, position });
      }
    }
  }
  return true;
}

function recordCurrencyContext(record) {
  const { id, amount, currency, occurred_on, conversion } = record;
  return JSON.stringify([id, amount, currency, occurred_on, conversion.target_currency, conversion.rate,
    conversion.source, conversion.status, conversion.requested_date, conversion.effective_date, conversion.converted_amount]);
}

function currencyContext(main, records) {
  const hash = createHash("sha256").update(main);
  for (const record of [...records.values()].sort((a, b) => a.id - b.id)) hash.update(recordCurrencyContext(record));
  return hash.digest("hex");
}

function proposedConversion(record, main, manualRate, observations = []) {
  return resolveConversion({ current: record, amount: record.amount, currency: record.currency,
    date: record.occurred_on, main, manualRate, observations });
}

function currencyRows(records, target, observations, rows = []) {
  const prior = new Map(rows.map((row) => [row.record_id, row]));
  return [...records.values()].sort((a, b) => a.id - b.id).map((record) => {
    const old = prior.get(record.id);
    const same = old && recordCurrencyContext(old.record) === recordCurrencyContext(record);
    if (same && old.proposal?.source === "manual") return { ...old, record };
    let proposal;
    try { proposal = proposedConversion(record, target, undefined, observations); }
    catch { proposal = null; }
    if (proposal?.status === "missing") proposal = null;
    const manual_approval_required = Boolean(proposal && proposal.source !== "identity"
      && ["manual", "imported"].includes(record.conversion.source));
    const approved = Boolean(same && old.approved && JSON.stringify(old.proposal) === JSON.stringify(proposal));
    return { record_id: record.id, record, proposal, manual_approval_required, approved };
  });
}

function currencySummary(job, local) {
  // The same decimal and minor-unit calculations power the preview and the budget.
  const records = new Map(job.rows.filter(({ proposal }) => proposal).map(({ record, proposal }) =>
    [record.id, { ...record, conversion: proposal }]));
  const workspace = { account: { preferences: { main_currency: job.target_currency } } };
  const { summary } = calculateOverview(workspace, new URL("openbudget://app/?period=all"), { records, categories: local.categories });
  return {
    ...summary,
    missing_count: job.rows.length - records.size,
    approval_count: job.rows.filter(({ manual_approval_required, approved }) => manual_approval_required && !approved).length,
  };
}

function verifyCurrencyJob(store, context, records) {
  if (store.job.status !== "preparing") return store.job;
  if (store.context !== context) return { ...store.job, stale: true };
  const rows = store.job.rows.map((row) => ({ ...row, record: records.get(row.record_id) }));
  return { ...store.job, rows, stale: false };
}

function currencyReply(status, value, patch, mutation) {
  return { status, value, headers: [["etag", value.etag]], patch, mutation };
}

function saveCurrencyJob(workspace, job, main, context, key, fingerprint, status, mutation) {
  const patch = {
    currencyJobs: { ...workspace.currencyJobs, [job.id]: { job, main, context } },
    currencyReceipts: { ...workspace.currencyReceipts, [key]: { fingerprint, id: job.id, status } },
  };
  return currencyReply(status, job, patch, mutation);
}

function currencyRequest({ req, url, path, workspace, local, main }) {
  const match = /^\/currency-jobs\/([^/]+)(?:\/(refresh|apply|cancel)|\/records\/(-?\d+))?$/.exec(path);
  const create = path === "/currency-jobs" && req.method === "POST";
  if (!create && !match) return undefined;
  main ??= workspace.account.preferences.main_currency;
  const getByKey = path === "/currency-jobs/status" && req.method === "GET";
  const receipt = getByKey && own(workspace.currencyReceipts, url.searchParams.get("key"));
  const id = getByKey ? receipt?.status === 201 && receipt.id : match?.[1];
  if (id && !jobID.test(id)) return invalid("Invalid currency preview ID.");
  const stored = id && own(workspace.currencyJobs, id);
  if (!create && !stored) return undefined; // A legacy server-owned draft can still be opened online.
  const context = currencyContext(main, local.records);
  const current = stored && verifyCurrencyJob(stored, context, local.records);
  if (req.method === "GET" && !match?.[2] && !match?.[3]) return currencyReply(200, current);
  const action = create ? "create" : match[2] ?? (match[3] && "resolve");
  if (!action || req.method !== (action === "resolve" ? "PATCH" : "POST")) return undefined;

  const tag = header(req, "if-match");
  if (!create && !tag) return precondition();
  const key = header(req, "idempotency-key");
  if (!key || Buffer.byteLength(key) > 128 || key.trim() !== key) return invalid("Idempotency-Key must contain 1 to 128 characters.");
  const bytes = Buffer.from(req.body ?? []);
  const fingerprint = createHash("sha256").update(JSON.stringify([req.method, path, tag])).update(bytes).digest("hex");
  const prior = own(workspace.currencyReceipts, key);
  if (prior && prior.fingerprint !== fingerprint || own(workspace.importReceipts, key)
    || workspace.queue.some((entry) => entry.key === key) && !prior) {
    return problem(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used for a different local change.");
  }
  if (prior) return currencyReply(prior.status, verifyCurrencyJob(workspace.currencyJobs[prior.id], context, local.records));
  if (bytes.length > 4096) return problem(413, "REQUEST_TOO_LARGE", "Currency request exceeds 4 KiB.");
  const body = bytes.length && asJSON(bytes);
  const now = new Date().toISOString();
  const newTag = '"local-currency-' + randomUUID() + '"';

  if (create) {
    if (!isObject(body) || Object.keys(body).length !== 1 || typeof body.target_currency !== "string") return invalid("Invalid currency preview.");
    const target = body.target_currency;
    try { currencyPrecision(target); }
    catch (err) { return invalid(err.message); }
    if (target === main) return invalid("Target currency is already active.");
    const job = { id: randomUUID(), status: "preparing", target_currency: target, etag: newTag,
      stale: false, rows: currencyRows(local.records, target, workspace.observations), created_at: now, updated_at: now };
    return saveCurrencyJob(workspace, { ...job, ...currencySummary(job, local) }, main, context, key, fingerprint, 201);
  }

  if (current.etag !== tag) return stale("Currency preview changed. Reload and retry.");
  if (current.status !== "preparing") return conflict("Currency preview is no longer editable.");
  if (action !== "cancel" && main !== stored.main) return conflict("The main currency has changed. Create a new preview.");
  if (action === "cancel") {
    if (bytes.length) return invalid("Cancel does not accept a request body.");
    return saveCurrencyJob(workspace, { ...current, status: "cancelled", stale: false, etag: newTag, updated_at: now },
      main, context, key, fingerprint, 200);
  }
  if (action === "refresh") {
    if (bytes.length) return invalid("Refresh does not accept a request body.");
    const job = { ...current, stale: false, etag: newTag, updated_at: now,
      rows: currencyRows(local.records, current.target_currency, workspace.observations, current.rows) };
    return saveCurrencyJob(workspace, { ...job, ...currencySummary(job, local) }, main, context, key, fingerprint, 200);
  }
  if (action === "resolve") {
    const recordID = Number(match[3]);
    if (!isID(recordID) || !isObject(body) || !Object.keys(body).length
      || Object.keys(body).some((field) => field !== "manual_rate" && field !== "approved")
      || Object.hasOwn(body, "manual_rate") && typeof body.manual_rate !== "string"
      || Object.hasOwn(body, "approved") && typeof body.approved !== "boolean") return invalid("A valid rate or approval is required.");
    if (current.stale) return conflict("History changed. Refresh the preview.");
    const row = current.rows.find(({ record_id }) => record_id === recordID);
    if (!row) return missing("The transaction was not found in the preview.");
    let updated = row;
    if (body.manual_rate !== undefined) {
      try {
        updated = { ...row, proposal: proposedConversion(row.record, current.target_currency, body.manual_rate),
          manual_approval_required: true, approved: false };
      } catch (err) { return invalid(err.message); }
    }
    if (body.approved === true && !updated.proposal) return invalid("Resolve the rate before approval.");
    if (body.approved !== undefined) updated = { ...updated, approved: body.approved };
    const job = { ...current, etag: newTag, updated_at: now, rows: current.rows.map((item) => item === row ? updated : item) };
    return saveCurrencyJob(workspace, { ...job, ...currencySummary(job, local) }, main, context, key, fingerprint, 200);
  }
  const allowMissing = isObject(body) && Object.keys(body).length === 1 && body.allow_missing === true;
  if (bytes.length && !allowMissing) return invalid("Invalid currency confirmation.");
  if (current.stale) return conflict("History changed. Refresh the preview.");
  if (current.approval_count || current.missing_count && !allowMissing) return invalid("Resolve rates and approvals before applying.");
  const target = current.target_currency;
  const rows = current.rows.map((row) => {
    const record = local.records.get(row.record_id);
    return { id: record.id, etag: record.etag, conversion: row.proposal ?? proposedConversion(record, target) };
  });
  const mutation = { kind: "currency", target: workspace.account.id, local: { main_currency: target },
    effect: { sourceCurrency: main, targetCurrency: target, rows } };
  const applied = { ...current, status: "applied", stale: false, etag: newTag, updated_at: now };
  return saveCurrencyJob(workspace, applied, main, context, key, fingerprint, 200, mutation);
}

function applyCurrency(local, entry) {
  if (entry.kind !== "currency") return false;
  if (!entry.conflict) for (const { id, conversion } of entry.effect.rows) {
    const record = local.records.get(id);
    if (record) local.records.set(id, { ...record, conversion });
  }
  return true;
}

module.exports = {
  applyCurrency, applyStructure, categoryDeletionState, comparePosition, currencyRequest, deletionPreview, editStructure,
};
