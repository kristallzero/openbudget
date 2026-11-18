"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { exportFile, previewImport, readImportFile } = require("./local-files.cjs");

const jobID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const formats = new Set(["csv", "tsv", "xlsx"]);
const counters = { valid_count: 0, invalid_count: 0, candidate_count: 0, known_count: 0 };
const header = (req, key) => req.headers.find(([name]) => name.toLowerCase() === key)?.[1];
const own = (object, key) => object && Object.hasOwn(object, key) ? object[key] : undefined;
const validKey = (key) => key && Buffer.byteLength(key) <= 128 && key.trim() === key;
const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);
const isStringMap = (value) => isObject(value) && Object.values(value).every((item) => typeof item === "string");
const nextTag = () => '"local-import-' + randomUUID() + '"';

function error(status, code, message, extra) {
  return { status, value: { error: { code, message }, ...extra } };
}

const invalid = (message) => error(400, "VALIDATION_ERROR", message);
const notFound = () => error(404, "NOT_FOUND", "The local import was not found.");

function reply(status, value, workspace) {
  return { status, value, headers: [["etag", value.etag]], ...(workspace ? { workspace } : {}) };
}

function revision(workspace) {
  return JSON.stringify([workspace.snapshotKey, workspace.localRevision, workspace.account.preferences.main_currency]);
}

function getJob(stored, workspace) {
  return { ...stored.job, stale: stored.job.status === "draft" && stored.revision !== revision(workspace) };
}

function finishMutation(workspace, job, status, key, fingerprint, update) {
  const { table, ...snapshot } = job;
  const next = { ...workspace, ...update,
    importJobs: { ...workspace.importJobs, [job.id]: { job, revision: revision(workspace) } },
    importReceipts: { ...workspace.importReceipts, [key]: { fingerprint, snapshot, status } },
  };
  return reply(status, job, next);
}

function readConfig(input) {
  if (!isObject(input) || Object.keys(input).length !== 5 || !isStringMap(input.columns)
      || !isStringMap(input.currencies) || !isStringMap(input.decisions) || !isStringMap(input.manual_rates)
      || !Array.isArray(input.categories) || input.categories.some((item) => !isObject(item)
        || !["income", "expense"].includes(item.record_type) || typeof item.source_path !== "string"
        || item.target_id !== null && (!Number.isSafeInteger(item.target_id) || item.target_id === 0)
        || !Array.isArray(item.create_path) || !item.create_path.every((name) => typeof name === "string")
        || item.target_id !== null && item.create_path.length !== 0)) return undefined;
  return input;
}

function mutationBody(bytes) {
  try { return JSON.parse(bytes.toString("utf8")); } catch { return undefined; }
}

async function download(url, local, scope, selectRecords) {
  const format = url.searchParams.get("format") ?? "csv";
  if (!formats.has(format)) return invalid("Choose CSV, TSV or XLSX.");
  const filter = url.searchParams.get("scope") ?? "filtered";
  if (!["all", "filtered"].includes(filter)) return invalid("Export scope must be filtered or all.");
  const params = new URLSearchParams(url.searchParams);
  params.delete("cursor");
  params.delete("limit");
  if (filter === "all") for (const key of [...params.keys()]) {
    if (key !== "sort" && key !== "direction") params.delete(key);
  }
  try {
    const records = selectRecords(params, local);
    const { body, contentType, filename } = await exportFile({ ...local, ...scope, format, records });
    return { status: 200, body, headers: [["content-type", contentType], ["content-disposition", `attachment; filename="${filename}"`]] };
  } catch (err) {
    return invalid(err.message);
  }
}

async function upload(url, bytes) {
  const source_format = url.searchParams.get("format");
  if (!formats.has(source_format)) return invalid("Choose CSV, TSV or XLSX.");
  try {
    const table = await readImportFile(source_format, bytes, url.searchParams.get("sheet") ?? "");
    const now = new Date().toISOString();
    return { id: randomUUID(), status: "draft", etag: nextTag(), stale: false, source_format, table,
      configuration: null, rows: [], ...counters, result: null, created_at: now, updated_at: now };
  } catch (err) {
    if (err.sheets) return error(400, "SHEET_SELECTION_REQUIRED", err.message, { sheets: err.sheets });
    return err.status === 413 ? error(413, "REQUEST_TOO_LARGE", err.message) : invalid(err.message);
  }
}

function configure(bytes, job, local, scope, workspace) {
  if (bytes.length > 1024 * 1024) return error(413, "REQUEST_TOO_LARGE", "Import mapping exceeds 1 MiB.");
  const configuration = readConfig(mutationBody(bytes));
  if (!configuration) return invalid("Invalid import mapping.");
  if (Object.values(configuration.columns).some((column) => column === "__openbudget_portable_error")) {
    return invalid("The internal validation column cannot be mapped.");
  }
  // Optional columns can be cleared in the renderer.
  configuration.columns = Object.fromEntries(Object.entries(configuration.columns).filter(([, name]) => name));
  try {
    const preview = previewImport(job.table, configuration, { ...local, ...scope,
      main: workspace.account.preferences.main_currency, observations: workspace.observations });
    return { ...job, configuration, ...preview, stale: false };
  } catch (err) {
    return invalid(err.message);
  }
}

async function commit(bytes, job, workspace, makeEntries) {
  const confirmation = mutationBody(bytes);
  if (!isObject(confirmation) || Object.keys(confirmation).length !== 1 || typeof confirmation.confirm_partial !== "boolean") {
    return invalid("Invalid import confirmation.");
  }
  if (!job.configuration) return invalid("Configure the import first.");
  if (job.stale) return error(409, "CONFLICT", "History, categories or main currency changed. Review the preview again.");
  if (job.invalid_count && !confirmation.confirm_partial) return invalid("Confirm partial import or correct the invalid rows.");
  if (!job.valid_count && job.invalid_count) return invalid("No valid rows are available to import.");
  const decision = (row) => own(job.configuration.decisions, row.number);
  if (job.rows.some((row) => row.status === "candidate" && !decision(row))) {
    return invalid("Choose skip or add for every possible duplicate.");
  }
  const rows = job.rows.filter((row) => row.status === "valid" || row.status === "candidate" && decision(row) === "add");
  const result = { added: rows.length, rejected: job.invalid_count, skipped: job.rows.length - rows.length - job.invalid_count };
  const updated = { ...job, status: "committed", result };
  if (!rows.length) return { job: updated };
  const { entries, nextId } = await makeEntries(rows, job.id);
  const targets = entries.filter((entry) => entry.kind === "records").map((entry) => entry.target);
  if (targets.length !== rows.length || new Set(targets).size !== rows.length
      || targets.some((target) => !Number.isSafeInteger(target) || target >= 0) || !Number.isSafeInteger(nextId) || nextId >= 0) {
    throw new Error("Invalid local import entries.");
  }
  const portableIdentities = { ...workspace.portableIdentities };
  rows.forEach(({ source, source_account, source_id }, index) => {
    if (source_id) portableIdentities[targets[index]] = { source, source_account, source_id };
  });
  return { job: updated, update: { queue: [...workspace.queue, ...entries], nextId,
    localRevision: workspace.localRevision + 1, portableIdentities } };
}

async function fileRequest({ req, url, path, workspace, local, source, sourceAccount, makeEntries, selectRecords }) {
  const scope = { source, sourceAccount: sourceAccount ?? workspace.workspaceID ?? workspace.account.id,
    identities: workspace.portableIdentities };
  if (req.method === "GET" && path === "/exports") return download(url, local, scope, selectRecords);
  if (path === "/imports/status" && req.method === "GET") {
    const key = url.searchParams.get("key");
    if (!validKey(key)) return invalid("Import idempotency key is required.");
    const receipt = own(workspace.importReceipts, key);
    const stored = receipt?.status === 201 && own(workspace.importJobs, receipt.snapshot.id);
    return stored ? reply(200, getJob(stored, workspace)) : notFound();
  }
  const match = /^\/imports\/([^/]+)(?:\/(commit|cancel))?$/.exec(path);
  const isUpload = path === "/imports" && req.method === "POST";
  const method = match?.[2] ? "POST" : "PATCH";
  if (!isUpload && (!match || req.method !== method && !(req.method === "GET" && !match[2]))) return undefined;
  const id = match?.[1];
  if (id && !jobID.test(id)) return invalid("Invalid import ID.");
  const stored = id && own(workspace.importJobs, id);
  if (req.method === "GET") return stored ? reply(200, getJob(stored, workspace)) : notFound();

  const tag = header(req, "if-match");
  if (!isUpload && !tag) return error(428, "PRECONDITION_REQUIRED", "If-Match is required.");
  const key = header(req, "idempotency-key");
  if (!validKey(key)) return invalid("Idempotency-Key must contain 1 to 128 characters.");
  const bytes = Buffer.from(req.body ?? []);
  const fingerprint = createHash("sha256").update(JSON.stringify([req.method, path + url.search, tag])).update(bytes).digest("hex");
  const prior = own(workspace.importReceipts, key);
  if (prior && prior.fingerprint !== fingerprint || workspace.queue.some((entry) => entry.key === key)) {
    return error(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used for a different local change.");
  }
  if (prior) return reply(prior.status, { ...prior.snapshot, table: workspace.importJobs[prior.snapshot.id].job.table });
  if (isUpload) {
    const job = await upload(url, bytes);
    return typeof job.status === "number" ? job : finishMutation(workspace, job, 201, key, fingerprint);
  }
  if (!stored) return notFound();
  const job = getJob(stored, workspace);
  if (job.etag !== tag) return error(412, "PRECONDITION_FAILED", "Import preview changed. Reload and retry.");
  if (job.status !== "draft") return error(409, "CONFLICT", "Import is no longer editable.");
  let next;
  if (req.method === "PATCH") next = { job: configure(bytes, job, local, scope, workspace) };
  else if (match[2] === "commit") next = await commit(bytes, job, workspace, makeEntries);
  else if (bytes.length) return invalid("Cancel import does not accept a request body.");
  else next = { job: { ...job, status: "cancelled", stale: false } };
  if (typeof next.status === "number") return next;
  if (typeof next.job.status === "number") return next.job;
  return finishMutation(workspace, { ...next.job, etag: nextTag(), updated_at: new Date().toISOString() }, 200, key, fingerprint, next.update);
}

module.exports = { fileRequest };
