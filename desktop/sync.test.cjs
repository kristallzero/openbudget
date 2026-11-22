"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createSync } = require("./sync.cjs");

const origin = "https://budget.example.test";
const passed = (status, body, headers = []) => ({ status, headers, body: body === undefined ? null : Buffer.from(JSON.stringify(body)) });
const read = (result) => result.body === null ? undefined : JSON.parse(Buffer.from(result.body));
const record = (fields) => ({
  id: 1, category: { id: 11, name: "Groceries" }, record_type: "expense", occurred_on: "2026-11-18",
  amount: "10.25", currency: "USD", description: null, created_at: "2026-11-18T10:02:05Z", updated_at: "2026-11-18T10:02:05Z",
  conversion: { source_amount: "10.25", source_precision: 2, source_currency: "USD", target_currency: "USD",
    rate: "1", requested_date: "2026-11-18", effective_date: "2026-11-18", source: "identity", converted_amount: "10.25" },
  etag: '"record-1-v1"', ...fields,
});
const category = (fields) => ({
  id: 11, name: "Groceries", record_type: "expense", parent_id: null, children: [],
  created_at: "2026-11-18T10:00:00Z", updated_at: "2026-11-18T10:00:00Z", etag: '"category-11-v1"', ...fields,
});

function harness() {
  let stored;
  let transport = "online";
  let cookieAccount = 1;
  let injectedLoss = false;
  let id = 20;
  let mutationVersion = 100;
  const records = new Map([[1, record()], [2, record({ id: 2, amount: "4.00", etag: '"record-2-v1"',
    conversion: { ...record().conversion, source_amount: "4.00", converted_amount: "4.00" } })]]);
  const categories = new Map([[11, category()]]);
  const receipts = new Map();
  const transmitted = [];
  const status = [];
  const clearedSessions = [];

  function categoryTree(parent = null) {
    return [...categories.values()].filter((item) => item.parent_id === parent)
      .map((item) => ({ ...item, children: categoryTree(item.id) }));
  }
  function make() {
    return createSync({
      load: async () => structuredClone(stored),
      save: async (value) => { stored = JSON.parse(JSON.stringify(value)); },
      publish: (result) => status.push(result),
      clearSession: async (server) => { clearedSessions.push(server); },
      send: async (req) => {
        const url = new URL(req.url);
        const headers = Object.fromEntries(req.headers);
        const path = url.pathname.replace("/api/v1", "");
        if (transport === "down") throw new Error("Network down");
        if (transport === "gateway") return passed(502, { error: { message: "upstream down" } });
        if (path === "/auth/refresh") return passed(200, { access_token: "account-" + cookieAccount });
        if (path === "/auth/login") {
          cookieAccount = Number(read(req).email);
          return passed(200, { access_token: "account-" + cookieAccount });
        }
        if (path === "/auth/logout") return passed(204);
        assert.match(headers.authorization, /^Bearer account-[12]$/);
        const account = Number(headers.authorization.slice(-1));
        if (path === "/account" && req.method === "PATCH" && read(req).email) {
          return passed(200, { id: account, email: read(req).email, preferences: { main_currency: "USD" } },
            [["etag", '"account-next"'], ["x-session-revoked", "true"]]);
        }
        if (path === "/account") {
          return passed(200, { id: account, preferences: { main_currency: "USD" } }, [["etag", '"account-' + account + '"']]);
        }
        if (req.method === "GET") {
          if (path === "/records") {
            return passed(200, { items: account === 1 ? [...records.values()] : [], next_cursor: null, order_revision: '"record-order-1"' });
          }
          if (path === "/categories") {
            return passed(200, { items: account === 1 && url.searchParams.get("record_type") === "expense" ? categoryTree() : [], order_revision: '"category-order-1"' });
          }
          if (path === "/analytics/overview") return passed(200, { income: "0.00", expense: "14.25" });
          const [_, kind, target] = path.split("/");
          const item = (kind === "records" ? records : categories).get(Number(target));
          return item ? passed(200, item) : passed(404, { error: { code: "NOT_FOUND" } });
        }
        assert.equal(account, 1, "queued writes must only target the original account");
        const requestKey = headers["idempotency-key"];
        const fingerprint = [req.method, path, headers["if-match"], decode(req.body)];
        transmitted.push({ requestKey, fingerprint });
        if (receipts.has(requestKey)) {
          const prior = receipts.get(requestKey);
          assert.deepEqual(fingerprint, prior.fingerprint, "ambiguous requests must replay identical bytes and ETag");
          return prior.response;
        }
        const [_, kind, target] = path.split("/");
        const collection = kind === "records" ? records : categories;
        const current = collection.get(Number(target));
        if (target && !current) return passed(404, { error: { code: "NOT_FOUND" } });
        if (target && current.etag !== headers["if-match"]) return passed(412, { error: { code: "PRECONDITION_FAILED" } });
        const resultId = target ? Number(target) : id++;
        let result;
        if (req.method === "DELETE") {
          collection.delete(resultId);
          result = passed(204);
        } else {
          const body = read(req);
          const etag = '"version-' + mutationVersion++ + '"';
          let item;
          if (kind === "records") {
            const parent = categories.get(body.category_id ?? current?.category.id);
            assert.ok(parent, "server only sees server-issued category IDs");
            const { category_id, ...fields } = body;
            item = record({ ...current, ...fields, id: resultId, category: { id: parent.id, name: parent.name }, etag });
            item.conversion = { ...item.conversion, source_amount: item.amount, converted_amount: item.amount };
          } else {
            item = category({ ...current, ...body, id: resultId, etag });
          }
          collection.set(resultId, item);
          result = passed(req.method === "POST" ? 201 : 200, item, [["etag", etag]]);
        }
        receipts.set(requestKey, { fingerprint, response: result });
        if (injectedLoss) { injectedLoss = false; throw new Error("Connection lost after server commit"); }
        return result;
      },
    });
  }
  const setTransport = (status) => { transport = status; };
  const loseNextResponse = () => { injectedLoss = true; };
  const setCookieAccount = (account) => { cookieAccount = account; };
  return { make, records, categories, transmitted, status, clearedSessions, setTransport, loseNextResponse, setCookieAccount };
}
const decode = (body) => body === null ? undefined : Buffer.from(body).toString("utf8");
const request = (sync, method, path, body, key, tag) => sync.request({
  url: origin + "/api/v1" + path, method,
  headers: [["Authorization", "Bearer renderer-must-not-control-this"],
    ...(key ? [["Idempotency-Key", key]] : []), ...(tag ? [["If-Match", tag]] : [])],
  body: body === undefined ? null : Buffer.from(JSON.stringify(body)),
});
const login = async (sync, email = "1") => {
  const response = await request(sync, "POST", "/auth/login", { email });
  assert.equal(read(response).access_token, "desktop-session");
  await sync.sync();
  assert.equal(sync.status().ready, true);
};

test("credential changes lock the linked budget and clear the server cookie", async () => {
  const app = harness();
  const sync = app.make();
  await login(sync);
  const result = await request(sync, "PATCH", "/account", { email: "next@example.com", current_password: "oldpassword1" }, "credentials", '"account-1"');
  assert.equal(result.status, 200);
  assert.equal(read(result).email, "next@example.com");
  assert.deepEqual(app.clearedSessions, [origin]);
  assert.equal(sync.status().state, "signin");
  assert.equal(read(await request(sync, "GET", "/account")).id, -1);
  const reopened = app.make();
  assert.equal(read(await request(reopened, "POST", "/auth/refresh")).access_token, "desktop-local");
  assert.equal(read(await request(reopened, "GET", "/account")).id, -1);
});

test("gateway failure restores the account and durable category and record edits after relaunch", async () => {
  const app = harness();
  let sync = app.make();
  await login(sync);
  await request(sync, "GET", "/analytics/overview?period=month");
  app.setTransport("gateway");
  await sync.sync();
  assert.equal(sync.status().state, "offline");
  assert.equal(read(await request(sync, "GET", "/analytics/overview?period=all")).summary.expense, "14.25");
  assert.equal((await request(sync, "GET", "/analytics/overview?period=year")).status, 200);

  const newCategory = read(await request(sync, "POST", "/categories", {
    name: "Offline food", record_type: "expense", parent_id: 11,
  }, "new-category"));
  assert.ok(newCategory.id < 0);
  await request(sync, "PATCH", "/categories/" + newCategory.id, { name: "Updated offline food" }, "rename-category", newCategory.etag);
  const newRecord = read(await request(sync, "POST", "/records", { category_id: newCategory.id,
    amount: "3000000000000000000.23", occurred_on: "2026-11-20", currency: "USD" }, "new-record"));
  const updated = read(await request(sync, "PATCH", "/records/" + newRecord.id, { description: "First edit" }, "edit-record", newRecord.etag));
  await request(sync, "PATCH", "/records/" + newRecord.id, { description: "Second edit" }, "edit-record-2", updated.etag);
  assert.equal(sync.status().pending, 5);
  const filtered = read(await request(sync, "GET", "/records?description=Second&category_id=11&subtree=true&amount_min=3000000000000000000.21"));
  assert.equal(filtered.items[0].description, "Second edit");
  assert.equal(filtered.items[0].amount, "3000000000000000000.23");

  sync = app.make();
  assert.equal((await request(sync, "POST", "/auth/refresh")).status, 200);
  assert.equal(read(await request(sync, "GET", "/account")).id, 1);
  assert.equal(sync.status().pending, 5);
  app.setTransport("online");
  await sync.sync();
  assert.equal(sync.status().pending, 0);
  assert.equal(sync.status().state, "online");
  const category = [...app.categories.values()].find((item) => item.name === "Updated offline food");
  const saved = [...app.records.values()].find((item) => item.description === "Second edit");
  assert.equal(saved.category.id, category.id);
  assert.equal(saved.amount, "3000000000000000000.23");
});

test("a lost response after commit replays one durable request without duplicate records", async () => {
  const app = harness();
  const sync = app.make();
  await login(sync);
  app.loseNextResponse();
  const created = read(await request(sync, "POST", "/records", {
    amount: "17.15", currency: "USD", occurred_on: "2026-11-20", category_id: 11,
  }, "test-ambiguous"));
  assert.ok(created.id < 0);
  assert.equal(sync.status().pending, 1);
  await sync.sync();
  assert.equal(app.transmitted.filter((request) => request.requestKey === "test-ambiguous").length, 2);
  assert.equal([...app.records.values()].filter((record) => record.amount === "17.15").length, 1);
  assert.equal(sync.status().pending, 0);
});

test("remote edits retain the local conflict and replay independent changes", async () => {
  const app = harness();
  const sync = app.make();
  await login(sync);
  app.setTransport("down");
  await sync.sync();
  const first = read(await request(sync, "PATCH", "/records/1", { description: "Local" }, "edit-local", '"record-1-v1"'));
  await request(sync, "PATCH", "/records/1", { description: "Dependent" }, "edit-dependent", first.etag);
  await request(sync, "DELETE", "/records/2", undefined, "delete-independent", '"record-2-v1"');
  app.records.set(1, record({ description: "Remote", etag: '"record-1-v2"' }));
  app.setTransport("online");
  await sync.sync();
  assert.equal(sync.status().state, "conflict");
  const [conflict] = sync.status().conflicts;
  assert.equal(conflict.reason, "PRECONDITION_FAILED");
  assert.equal(conflict.local.description, "Local");
  assert.equal(conflict.server.description, "Remote");
  assert.equal(conflict.blocked, 1);
  assert.equal(app.records.has(2), false);
  const exported = await request(sync, "GET", "/exports");
  assert.equal(exported.status, 200);
  assert.match(Buffer.from(exported.body).toString(), /Dependent/);
  await sync.resolve(conflict.id, "discard");
  assert.equal(sync.status().pending, 0);
  assert.equal(read(await request(sync, "GET", "/records/1")).description, "Remote");
});

test("choosing local changes checks the reviewed server revision again", async () => {
  const app = harness();
  const sync = app.make();
  await login(sync);
  app.setTransport("down");
  await sync.sync();
  await request(sync, "PATCH", "/records/1", { description: "Local" }, "edit-local", '"record-1-v1"');
  app.records.set(1, record({ description: "Remote", etag: '"record-1-v2"' }));
  app.setTransport("online");
  await sync.sync();
  const [first] = sync.status().conflicts;
  assert.equal(first.canKeepLocal, true);
  app.records.set(1, record({ description: "Newer", etag: '"record-1-v3"' }));
  await sync.resolve(first.id, "keep-local");
  await sync.sync();
  const [next] = sync.status().conflicts;
  assert.equal(next.server.description, "Newer");
  await sync.resolve(next.id, "keep-local");
  await sync.sync();
  assert.equal(sync.status().pending, 0);
  assert.equal(app.records.get(1).description, "Local");
});

test("offline date changes append the transaction to the destination day's manual order", async () => {
  const app = harness();
  const sync = app.make();
  app.records.set(1, record({ occurred_on: "2026-11-19" }));
  await login(sync);
  app.setTransport("down");
  await sync.sync();
  const moved = await request(sync, "PATCH", "/records/1", { occurred_on: "2026-11-18" }, "move-date", '"record-1-v1"');
  assert.equal(moved.status, 200);
  const journal = read(await request(sync, "GET", "/records?date_from=2026-11-18&date_to=2026-11-18"));
  assert.deepEqual(journal.items.map(({ id }) => id), [2, 1]);
});

test("a foreign date edit retains the applied snapshot and never requests a new rate on replay", async () => {
  const app = harness();
  const sync = app.make();
  const fixedRate = {
    ...record().conversion, source_currency: "EUR", rate: "1.25",
    requested_date: "2026-11-18", effective_date: "2026-11-17",
    source: "frankfurter", converted_amount: "12.81",
  };
  app.records.set(1, record({ currency: "EUR", conversion: fixedRate }));
  await login(sync);
  app.setTransport("down");
  await sync.sync();
  const response = await request(sync, "PATCH", "/records/1", { occurred_on: "2026-11-20" }, "retain-rate", '"record-1-v1"');
  assert.equal(response.status, 200);
  assert.deepEqual(read(response).conversion, fixedRate);
  app.setTransport("online");
  await sync.sync();
  const replay = app.transmitted.find((entry) => entry.requestKey === "retain-rate");
  assert.deepEqual(JSON.parse(replay.fingerprint[3]), { occurred_on: "2026-11-20" });
  assert.equal(sync.status().pending, 0);
});

test("different authenticated accounts cannot see or replay another account's offline queue", async () => {
  const app = harness();
  let sync = app.make();
  await login(sync);
  app.setTransport("down");
  await sync.sync();
  await request(sync, "PATCH", "/records/1", { description: "Old account draft" }, "first-account", '"record-1-v1"');
  assert.equal(sync.status().pending, 1);

  sync = app.make();
  app.setTransport("online");
  app.setCookieAccount(2);
  assert.equal((await request(sync, "POST", "/auth/refresh")).status, 401);
  assert.deepEqual(read(await request(sync, "GET", "/records")).items, []);
  await login(sync, "2");
  assert.equal(sync.status().pending, 0);
  assert.equal(app.transmitted.length, 0);

  await login(sync, "1");
  assert.equal(sync.status().pending, 0);
  assert.equal(app.records.get(1).description, "Old account draft");
});

test("the guest journal starts without a server and reports local edits after restart", async () => {
  const app = harness();
  let sync = app.make();
  app.setTransport("down");
  assert.equal(read(await request(sync, "POST", "/auth/refresh")).access_token, "desktop-local");
  assert.equal(read(await request(sync, "GET", "/account")).id, -1);
  const category = read(await request(sync, "POST", "/categories", { name: "Local", record_type: "expense" }, "local-category"));
  await request(sync, "POST", "/records", { amount: "20", currency: "USD", occurred_on: "2026-01-05", category_id: category.id }, "local-usd");
  const record = read(await request(sync, "POST", "/records", { amount: "8", currency: "EUR", occurred_on: "2026-01-05", category_id: category.id }, "local-eur"));
  assert.equal(record.conversion.status, "missing");
  assert.equal((await request(sync, "PATCH", "/records/" + record.id, { amount: "10" }, "local-edit", record.etag)).status, 200);
  sync = app.make();
  await request(sync, "POST", "/auth/refresh");
  const report = read(await request(sync, "GET", "/analytics/overview?period=all"));
  assert.equal(report.summary.expense, "20.00");
  assert.equal(report.missing_count, 1);
  assert.equal(report.originals.find(({ currency }) => currency === "EUR").expense, "10.00");
  assert.deepEqual(app.transmitted, []);
});

test("merge preview compares six fields and skips a candidate only after a choice", async () => {
  const app = harness();
  const sync = app.make();
  await request(sync, "POST", "/auth/refresh");
  const category = read(await request(sync, "POST", "/categories", { name: "Groceries", record_type: "expense" }, "local-cat"));
  const same = read(await request(sync, "POST", "/records", { category_id: category.id, amount: "10.25", currency: "USD", occurred_on: "2026-11-18" }, "same-record"));
  await request(sync, "POST", "/records", { category_id: category.id, amount: "10.25", currency: "USD", occurred_on: "2026-11-18", description: "Independent" }, "other-record");
  await login(sync);
  const preview = await sync.mergePreview();
  assert.equal(preview.count, 2);
  assert.deepEqual(preview.duplicates.map(({ local }) => local.id), [same.id]);
  assert.deepEqual(app.transmitted, []);
  await sync.merge({ mode: "merge", token: preview.token, oneRecord: [same.id] });
  await sync.sync();
  assert.equal(app.records.size, 3);
  assert.equal(sync.status().mergeRequired, false);
});

test("offline import commits records under pending and new categories in the same workspace", async () => {
  const app = harness();
  let sync = app.make();
  await login(sync);
  app.setTransport("down");
  await sync.sync();
  const parent = read(await request(sync, "POST", "/categories",
    { name: "Pending parent", record_type: "expense" }, "import-parent"));
  const upload = await sync.request({
    url: origin + "/api/v1/imports?format=csv", method: "POST", headers: [["Idempotency-Key", "offline-upload"]],
    body: Buffer.from("type,path,value,iso,date,note\nexpense,Child,7.20,USD,2026-11-18,Offline file\n"),
  });
  assert.equal(upload.status, 201);
  const job = read(upload);
  const path = "/imports/" + job.id;
  const configured = read(await request(sync, "PATCH", path, {
    columns: { record_type: "type", category_path: "path", amount: "value", currency: "iso", occurred_on: "date", description: "note" },
    currencies: { USD: "USD" },
    categories: [{ record_type: "expense", source_path: "Child", target_id: null, create_path: [parent.name, "Child"] }],
    manual_rates: {}, decisions: {},
  }, "offline-preview", job.etag));
  assert.equal(configured.valid_count, 1);
  const committed = await request(sync, "POST", path + "/commit", { confirm_partial: false }, "offline-commit", configured.etag);
  assert.equal(read(committed).result.added, 1);
  assert.match(Buffer.from((await request(sync, "GET", "/exports?description=Offline")).body).toString(), /Offline file/);
  sync = app.make();
  await request(sync, "POST", "/auth/refresh");
  assert.equal(read(await request(sync, "GET", path)).status, "committed");
  app.setTransport("online");
  await sync.sync();
  const imported = [...app.records.values()].find(({ description }) => description === "Offline file");
  assert.equal(imported.category.name, "Child");
  assert.equal(app.categories.get(app.categories.get(imported.category.id).parent_id).name, "Pending parent");
  assert.equal(sync.status().pending, 0);
});

test("offline cursors are scoped to a filter and invalidated by a local write", async () => {
  const app = harness();
  const sync = app.make();
  app.records.set(1, record({ description: "A food expense" }));
  app.records.set(2, record({ id: 2, description: "Food expense!", etag: '"record-2-v1"' }));
  await login(sync);
  app.setTransport("down");
  await sync.sync();
  const query = "/records?limit=1&description=%25food%20expens_";
  const first = read(await request(sync, "GET", query));
  assert.equal(first.items[0].id, 1);
  assert.ok(first.next_cursor);
  const next = query + "&cursor=" + first.next_cursor;
  assert.equal(read(await request(sync, "GET", next)).items[0].id, 2);
  assert.equal((await request(sync, "GET", "/records?limit=1&cursor=" + first.next_cursor)).status, 400);

  const noOp = read(await request(sync, "PATCH", "/records/1", { amount: "10.2500" }, "same-amount", '"record-1-v1"'));
  assert.equal(noOp.updated_at, "2026-11-18T10:02:05Z");
  assert.equal(read(await request(sync, "GET", next)).error.code, "DESKTOP_CURSOR_CHANGED");
});

test("a delta batch and its cursor survive a torn connection atomically", async () => {
  const feed = "/sync/changes";
  const requests = [];
  let saved, phase = "bootstrap";
  const page = (cursor, changes = [], has_more = false) => passed(200, {
    cursor, changes, has_more, record_order_revision: '"record-order-1"', category_order_revision: '"category-order-1"',
  });
  const sync = createSync({
    load: async () => saved, save: async (value) => { saved = structuredClone(value); },
    send: async (input) => {
      const url = new URL(input.url);
      const path = url.pathname.replace("/api/v1", "");
      requests.push(path);
      if (path === "/auth/login") return passed(200, { access_token: "server-session" });
      if (path === "/account") return passed(200, { id: 1, preferences: { main_currency: "USD" } }, [["etag", '"account-1"']]);
      if (path === "/categories") return passed(200, { items: url.searchParams.get("record_type") === "expense" ? [category()] : [] });
      if (path === "/records") return passed(200, { items: [record()], next_cursor: null });
      assert.equal(path, feed);
      const cursor = url.searchParams.get("after");
      if (phase === "bootstrap" || cursor === "12") return page(phase === "bootstrap" ? "10" : "12");
      if (cursor === "10") return page("11", [{ kind: "records", id: 1, item: null }], true);
      assert.equal(cursor, "11");
      if (phase === "interrupted") throw new Error("Network lost before final page");
      return page("12", [{ kind: "records", id: 2, position: "1",
        item: record({ id: 2, description: "New server record" }) }]);
    },
  });
  await login(sync);
  assert.equal(read(await request(sync, "GET", "/records")).items[0].id, 1);
  requests.length = 0;
  phase = "interrupted";
  await sync.sync();
  assert.equal(read(await request(sync, "GET", "/records")).items[0].id, 1);
  assert.equal(saved.workspaces[origin + "|1"].syncCursor, "10");
  phase = "complete";
  await sync.sync();
  assert.deepEqual(read(await request(sync, "GET", "/records")).items.map(({ id }) => id), [2]);
  assert.equal(saved.workspaces[origin + "|1"].syncCursor, "12");
  assert.equal(requests.includes("/records") || requests.includes("/categories"), false);
});

test("a guest currency change picks up missing rates without an OpenBudget server", async () => {
  let saved;
  const sync = createSync({
    load: async () => saved, save: async (value) => { saved = structuredClone(value); },
    send: async () => assert.fail("Guest budget must not contact the OpenBudget server"),
    fetchRate: async (base, quote) => ({ base, quote, date: "2026-11-18", rate: "0.875" }),
  });
  await request(sync, "POST", "/auth/refresh");
  const category = read(await request(sync, "POST", "/categories", { name: "Guest", record_type: "expense" }, "guest-cat"));
  await request(sync, "POST", "/records", { category_id: category.id, amount: "10.00", currency: "USD", occurred_on: "2026-11-18" }, "guest-record");
  const preview = read(await request(sync, "POST", "/currency-jobs", { target_currency: "EUR" }, "guest-currency-create"));
  assert.equal(preview.missing_count, 1);
  await request(sync, "POST", "/currency-jobs/" + preview.id + "/apply", { allow_missing: true }, "guest-currency-apply", preview.etag);
  assert.equal(read(await request(sync, "GET", "/analytics/overview?period=all")).missing_count, 1);
  await sync.sync();
  const report = read(await request(sync, "GET", "/analytics/overview?period=all"));
  assert.equal(report.summary.expense, "8.75");
  assert.equal(report.missing_count ?? 0, 0);
});
