"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { fileRequest } = require("./local-file-jobs.cjs");
const { readImportFile } = require("./local-files.cjs");
const { resolveConversion } = require("./local-budget.cjs");

const category = { id: -1, name: "Food", parent_id: null, record_type: "expense" };
const record = {
  id: 27, record_type: "expense", occurred_on: "2026-11-01", amount: "2.50", currency: "USD", description: "Berries",
  category: { id: category.id, name: category.name },
  conversion: resolveConversion({ amount: "2.50", currency: "USD", date: "2026-11-01", main: "USD" }),
};
const local = { records: new Map([[record.id, record]]), categories: new Map([[category.id, category]]) };
const initial = () => ({ account: { id: -1, preferences: { main_currency: "USD" } }, workspaceID: "local-profile",
  snapshotKey: "local", localRevision: 1, queue: [], nextId: -2 });
const source = "desktop-installation";

function invoke(workspace, method, path, { key, tag, body, makeEntries, selectRecords } = {}) {
  const url = new URL("https://openbudget.example/api/v1" + path);
  const headers = [];
  if (key !== undefined) headers.push(["Idempotency-Key", key]);
  if (tag !== undefined) headers.push(["If-Match", tag]);
  const req = { method, headers, body: body == null ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body)) };
  return fileRequest({ req, url, path: url.pathname.slice("/api/v1".length), workspace, local, source, makeEntries, selectRecords });
}

const file = "type,category,amount,currency,date,description,source,account,id\n"
  + "expense,Food,2.5,USD,2026-11-01,Berries,,,\n"
  + "expense,Food,2.50,USD,2026-11-02,Pears,other-installation,other-account,external-9\n"
  + "expense,Food,2.50,USD,2026-11-31,Banana,,,\n";
const config = {
  columns: { record_type: "type", category_path: "category", amount: "amount", currency: "currency", occurred_on: "date", description: "description",
    source: "source", source_account: "account", source_id: "id", conversion: "" },
  currencies: { USD: "USD" }, categories: [{ record_type: "expense", source_path: "Food", target_id: -1, create_path: [] }], decisions: {}, manual_rates: {},
};

const create = (workspace = initial()) => invoke(workspace, "POST", "/imports?format=csv", { key: "upload", body: file });
const configure = (previous, body = config) => invoke(previous.workspace, "PATCH", "/imports/" + previous.value.id,
  { tag: previous.value.etag, key: "config-" + previous.value.etag, body });

test("imports require explicit approval and save the queue, result, and source mapping together", async () => {
  const created = await create();
  assert.equal(created.status, 201);
  assert.equal(created.value.table.rows.length, 3);
  assert.deepEqual(created.value.rows, []);
  const preview = await configure(created);
  assert.equal(preview.status, 200);
  assert.equal(preview.value.candidate_count, 1);
  assert.equal(preview.value.valid_count, 2);
  assert.equal(preview.value.invalid_count, 1);
  assert.equal(preview.value.rows[0].target_category_id, -1);
  const path = `/imports/${created.value.id}/commit`;
  const confirm = (previous, confirm_partial, makeEntries) => invoke(previous.workspace, "POST", path,
    { tag: previous.value.etag, key: "commit", body: { confirm_partial }, makeEntries });
  assert.match((await confirm(preview, false)).value.error.message, /partial/);
  assert.match((await confirm(preview, true)).value.error.message, /possible duplicate/);
  const decided = await configure(preview, { ...config, decisions: { 2: "skip" } });
  const entry = { kind: "records", target: -2, key: "converter-generated-key" };
  const done = await confirm(decided, true, (rows, jobID) => {
    assert.equal(jobID, created.value.id);
    assert.deepEqual(rows.map((row) => row.description), ["Pears"]);
    return { entries: [entry], nextId: -3 };
  });
  assert.equal(done.status, 200);
  assert.equal(done.value.status, "committed");
  assert.deepEqual(done.value.result, { added: 1, rejected: 1, skipped: 1 });
  assert.equal(done.workspace.nextId, -3);
  assert.equal(done.workspace.localRevision, initial().localRevision + 1);
  assert.deepEqual(done.workspace.queue, [entry]);
  assert.deepEqual(done.workspace.portableIdentities[-2], { source: "other-installation", source_account: "other-account", source_id: "external-9" });
  assert.deepEqual(decided.workspace.queue, []);
  const receipt = await confirm({ value: decided.value, workspace: JSON.parse(JSON.stringify(done.workspace)) }, true,
    () => assert.fail("idempotent replay called the converter"));
  assert.deepEqual(receipt.value, done.value);
  assert.equal(receipt.workspace, undefined);
  const status = await invoke(done.workspace, "GET", "/imports/status?key=upload");
  assert.deepEqual(status.value, done.value);
});

test("stale reviews refuse appends until updated and use If-Match for other mutations", async () => {
  const draft = await configure(await create());
  const changed = { ...draft.workspace, snapshotKey: "remote-changes" };
  const base = `/imports/${draft.value.id}`;
  assert.equal((await invoke(changed, "GET", base)).value.stale, true);
  const body = { confirm_partial: true };
  const refused = await invoke(changed, "POST", base + "/commit", { key: "late-commit", tag: draft.value.etag, body });
  assert.equal(refused.status, 409);
  const updated = await invoke(changed, "PATCH", base, { key: "refresh", tag: draft.value.etag, body: config });
  assert.equal(updated.value.stale, false);
  assert.notEqual(updated.value.etag, draft.value.etag);
  const missingTag = await invoke(updated.workspace, "POST", base + "/cancel", { key: "cancel" });
  assert.equal(missingTag.status, 428);
  const staleCancellation = await invoke(updated.workspace, "POST", base + "/cancel", { key: "cancel", tag: draft.value.etag });
  assert.equal(staleCancellation.status, 412);
  const cancelled = await invoke(updated.workspace, "POST", base + "/cancel", { key: "cancel", tag: updated.value.etag });
  assert.equal(cancelled.value.status, "cancelled");
  assert.equal(cancelled.workspace.snapshotKey, changed.snapshotKey);
  assert.equal((await invoke(cancelled.workspace, "GET", "/imports/status?key=cancel")).status, 404);
});

test("upload replay is body-sensitive and stable through persisted state", async () => {
  const created = await create();
  const configured = await configure(created);
  const workspace = JSON.parse(JSON.stringify(configured.workspace));
  const retry = await create(workspace);
  assert.equal(retry.status, 201);
  assert.equal(retry.value.id, created.value.id);
  assert.equal(retry.value.configuration, null);
  const reused = await invoke(workspace, "POST", "/imports?format=csv", { key: "upload", body: "different" });
  assert.equal(reused.status, 409);
  assert.equal(reused.value.error.code, "IDEMPOTENCY_CONFLICT");
  const collision = await create({ ...initial(), queue: [{ key: "upload" }] });
  assert.equal(collision.value.error.code, "IDEMPOTENCY_CONFLICT");
});

test("export delegates all matching rows to journal selection and writes portable identities", async () => {
  const workspace = { ...initial(), portableIdentities: { [record.id]: { source: "original", source_account: "me", source_id: "17" } } };
  const output = await invoke(workspace, "GET", "/exports?format=csv&scope=filtered&record_type=expense&cursor=old&limit=1", {
    selectRecords(params, projection) {
      assert.equal(params.get("record_type"), "expense");
      assert.equal(params.has("cursor") || params.has("limit"), false);
      return [...projection.records.values()];
    },
  });
  assert.equal(output.status, 200);
  assert.match(output.headers[0][1], /text\/csv/);
  const rows = await readImportFile("csv", output.body);
  const value = (name) => rows.rows[0].values[rows.columns.indexOf(name)];
  assert.equal(value("source_id"), "17");
  assert.equal(value("source_account"), "me");
  assert.equal(value("source"), "original");
  await invoke(workspace, "GET", "/exports?format=csv&scope=all&record_type=expense&direction=asc", {
    selectRecords(params) {
      assert.deepEqual([...params.entries()], [["direction", "asc"]]);
      return [];
    },
  });
  assert.equal(await invoke(workspace, "GET", "/account"), undefined);
});
