"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { resolveConversion } = require("./local-budget.cjs");
const {
  applyCurrency, applyStructure, categoryDeletionState, comparePosition, currencyRequest, editStructure,
} = require("./local-operations.cjs");

const date = "2026-11-18";
const tag = (id) => '"version-' + id + '"';
const orderRevision = '"revision-1"';
const category = (id, parent_id, position, record_type = "expense") =>
  ({ id, parent_id, position: String(position), record_type, name: "Category " + id, etag: tag(id) });
const record = (id, categoryID, position, currency = "USD", occurred_on = date, amount = "10.00") =>
  ({ id, category: { id: categoryID, name: "Category " + categoryID }, position: String(position), record_type: "expense",
    occurred_on, currency, amount, etag: tag(id), updated_at: date + "T00:00:00.000Z",
    conversion: resolveConversion({ amount, currency, date: occurred_on, main: "USD" }) });
function localBudget() {
  const categories = [category(1, null, 1), category(2, 1, 1), category(3, null, 2), category(4, null, 1, "income")];
  const records = [record(10, 2, 1), record(11, 3, 2), record(12, 3, 1, "EUR", "2026-11-19")];
  return { categories: new Map(categories.map((item) => [item.id, item])), records: new Map(records.map((item) => [item.id, item])) };
}

function request(method, URI, body, etag, key) {
  const url = new URL("openbudget://app" + URI);
  const headers = [];
  if (etag) headers.push(["if-match", etag]);
  if (key) headers.push(["idempotency-key", key]);
  return { url, path: url.pathname, req: { method, headers, body: body ? Buffer.from(JSON.stringify(body)) : null } };
}

function structure(local, method, URI, body, etag) {
  return editStructure({ local, orderRevision, ...request(method, URI, body, etag) });
}

test("category deletion previews use server-compatible IDs and conflict leaves the live tree intact", () => {
  const local = localBudget();
  const result = structure(local, "GET", "/categories/1/deletion-preview");
  const hash = createHash("sha256").update("category:1\ncategory:2\nrecord:10\n").digest("hex");
  assert.deepEqual(result, { status: 200, value: { category_count: 2, record_count: 1, snapshot: hash } });
  const path = "/categories/1?expected_category_count=2&expected_record_count=1&expected_snapshot=" + hash;
  assert.equal(structure(local, "DELETE", path).status, 428);
  assert.equal(structure(local, "DELETE", path, null, tag(2)).status, 412);
  const deleted = structure(local, "DELETE", path, null, tag(1));
  assert.equal(deleted.status, 204);
  assert.ok(local.categories.has(2));
  local.records.set(-1, record(-1, 2, 2));
  assert.equal(structure(local, "DELETE", path, null, tag(1)).status, 409);
  assert.equal(applyStructure(local, deleted.mutation), true);
  assert.ok(local.records.has(-1));
  assert.ok(local.categories.has(1));
  assert.equal(applyStructure(local, { ...deleted.mutation, conflict: { reason: "CONFLICT" } }), true);
  assert.ok(local.records.has(-1));
  const reviewed = categoryDeletionState(local, 1);
  assert.equal(reviewed.preview.record_count, 2);
  const refreshed = structure(local, "DELETE", path.replace(hash, reviewed.preview.snapshot).replace("count=1", "count=2"), null, tag(1));
  assert.equal(refreshed.status, 204);
  applyStructure(local, refreshed.mutation);
  assert.deepEqual([...local.categories.keys()], [3, 4]);
  assert.deepEqual([...local.records.keys()], [11, 12]);
});

test("reparenting validates the destination, the full subtree, the anchor, and both revisions", () => {
  const local = localBudget();
  local.categories.set(-1, category(-1, 3, 1));
  local.categories.set(-2, category(-2, -1, 1));
  local.categories.set(-3, category(-3, -2, 1));
  const path = "/categories/1/move";
  const move = (parent_id, extras = {}, etag = tag(1)) =>
    structure(local, "POST", path, { parent_id, order_revision: orderRevision, ...extras }, etag);
  assert.equal(move(2).status, 400);
  assert.equal(move(-3).status, 400);
  assert.equal(move(4).status, 400);
  assert.equal(move(3, { before_id: 2 }).status, 400);
  assert.equal(move(3, { before_id: -1, after_id: -1 }).status, 400);
  assert.equal(move(3, { order_revision: "stale" }).status, 412);
  assert.equal(move(3, {}, tag(2)).status, 412);
  const result = move(3, { before_id: -1 });
  assert.equal(result.status, 200);
  assert.deepEqual(result.mutation.relatedIDs, [-1, 3]);
  applyStructure(local, result.mutation);
  const children = [...local.categories.values()].filter(({ parent_id }) => parent_id === 3).sort(comparePosition);
  assert.deepEqual(children.map(({ id }) => id), [1, -1]);
  assert.equal(local.categories.get(2).parent_id, 1);
});

test("transaction move preserves the conversion, supports temporary anchors, and orders sibling positions", () => {
  const local = localBudget();
  local.records.set(-1, record(-1, 3, 3));
  const from = local.records.get(12);
  const move = (occurred_on, anchor) => structure(local, "POST", "/records/12/move",
    { occurred_on, order_revision: orderRevision, before_id: anchor }, from.etag);
  assert.equal(move("2026-02-29", -1).status, 400);
  assert.equal(move(date, 12).status, 400);
  const result = move(date, -1);
  assert.equal(result.status, 200);
  assert.deepEqual(result.mutation.relatedIDs, [-1]);
  assert.equal(result.value.record.occurred_on, date);
  assert.notEqual(result.value.record.updated_at, from.updated_at);
  assert.deepEqual(result.value.record.conversion, from.conversion);
  applyStructure(local, result.mutation);
  assert.deepEqual([...local.records.values()].sort(comparePosition).map(({ id }) => id), [10, 11, 12, -1]);
  const sameDay = move(date, -1);
  assert.equal(sameDay.value.record.updated_at, result.value.record.updated_at);
  assert.deepEqual(sameDay.mutation.effect.positions, []);
});

function currencyFixture(local = localBudget()) {
  let workspace = { account: { id: -1, preferences: { main_currency: "USD" } }, observations: [
    { base: "USD", quote: "EUR", date: "2026-11-17", rate: "1.125" },
  ], queue: [] };
  const call = (method, URI, body, etag, key) => {
    const result = currencyRequest({ workspace, local, ...request(method, URI, body, etag, key) });
    if (result?.patch) workspace = { ...workspace, ...result.patch };
    return result;
  };
  return { local, call };
}

test("currency preview applies reviewed conversions exactly and retains original snapshots", () => {
  const { call, local } = currencyFixture();
  const start = call("POST", "/currency-jobs", { target_currency: "EUR" }, null, "start");
  assert.equal(start.status, 201);
  assert.equal(start.value.expense, "32.50");
  assert.equal(start.value.rows[0].proposal.status, "provisional");
  const path = "/currency-jobs/" + start.value.id;
  assert.equal(call("GET", "/currency-jobs/status?key=start").value.id, start.value.id);
  assert.equal(call("POST", "/currency-jobs", { target_currency: "CAD" }, null, "start").status, 409);
  const resolve = call("PATCH", path + "/records/10", { manual_rate: "1.500" }, start.value.etag, "rate");
  assert.equal(resolve.value.approval_count, 1);
  assert.equal(call("POST", path + "/apply", null, resolve.value.etag, "blocked").status, 400);
  const confirmed = call("PATCH", path + "/records/10", { approved: true }, resolve.value.etag, "approve");
  assert.equal(confirmed.value.expense, "36.25");
  const applied = call("POST", path + "/apply", null, confirmed.value.etag, "apply");
  assert.equal(applied.value.status, "applied");
  assert.equal(applied.mutation.effect.rows[0].conversion.rate, "1.5");
  assert.equal(applied.mutation.effect.rows[0].conversion.source, "manual");
  assert.equal(applied.value.rows[0].record.conversion.target_currency, "USD");
  assert.equal(applyCurrency(local, applied.mutation), true);
  assert.equal(local.records.get(10).conversion.target_currency, "EUR");
  assert.equal(local.records.get(10).amount, "10.00");
  const replay = call("POST", path + "/apply", null, confirmed.value.etag, "apply");
  assert.equal(replay.status, 200);
  assert.equal(replay.mutation, undefined);
});

test("a changed budget requires a refresh and missing rates require explicit confirmation", () => {
  const { call, local } = currencyFixture();
  const start = call("POST", "/currency-jobs", { target_currency: "JPY" }, null, "start").value;
  const path = "/currency-jobs/" + start.id;
  assert.equal(start.missing_count, 3);
  assert.equal(start.expense, "0");
  local.records.set(-1, record(-1, 3, 3, "JPY", date, "123"));
  assert.equal(call("GET", path).value.stale, true);
  assert.equal(call("POST", path + "/apply", { allow_missing: true }, start.etag, "stale").status, 409);
  const fresh = call("POST", path + "/refresh", null, start.etag, "refresh").value;
  assert.equal(fresh.stale, false);
  assert.equal(fresh.expense, "123");
  assert.equal(call("POST", path + "/apply", null, fresh.etag, "missing").status, 400);
  const applied = call("POST", path + "/apply", { allow_missing: true }, fresh.etag, "apply");
  assert.equal(applied.mutation.effect.rows[0].id, -1);
  assert.equal(applied.mutation.effect.rows[1].conversion.status, "missing");
  assert.equal(applied.mutation.effect.rows[0].conversion.source, "identity");
  assert.equal(call("GET", "/currency-jobs/00000000-0000-4000-8000-000000000001"), undefined);
});
