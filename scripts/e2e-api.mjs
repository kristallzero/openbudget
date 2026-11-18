import assert from "node:assert/strict";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:8088";
const email = process.env.E2E_EMAIL ?? `e2e-${Date.now()}@example.com`;
let password = "integration-password-1";

let categoryRequestCounter = 0;
const categoryTags = new Map();
const recordTags = new Map();
let recordRequestCounter = 0;

async function request(path, { token, cookie, expected = 200, ...init } = {}) {
  const method = init.method ?? "GET";
  const categoryMatch = path.match(/^\/api\/v1\/categories(?:\/(\d+))?(?:\?|$)/);
  const categoryHeaders = {};
  if (categoryMatch && ["POST", "PATCH", "DELETE"].includes(method)) {
    categoryHeaders["Idempotency-Key"] = `category-e2e-${++categoryRequestCounter}`;
    if (method !== "POST") categoryHeaders["If-Match"] = categoryTags.get(categoryMatch[1]);
  }
  const recordMatch = path.match(/^\/api\/v1\/records(?:\/(\d+))?(?:\?|$)/);
  if (recordMatch && ["POST", "PATCH", "DELETE"].includes(method)) {
    categoryHeaders["Idempotency-Key"] = `record-e2e-${++recordRequestCounter}`;
    if (method !== "POST") categoryHeaders["If-Match"] = recordTags.get(recordMatch[1]);
  }
  const response = await fetch(`${baseURL}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...categoryHeaders,
      ...init.headers,
    },
  });
  const text = await response.text();
  assert.equal(response.status, expected, `${init.method ?? "GET"} ${path}: ${response.status} ${text}`);
  const body = text ? JSON.parse(text) : undefined;
  if (categoryMatch && response.ok && body?.id && response.headers.get("etag")) categoryTags.set(String(body.id), response.headers.get("etag"));
  if (recordMatch && response.ok && body?.id && response.headers.get("etag")) recordTags.set(String(body.id), response.headers.get("etag"));
  return { response, body };
}

function assertPreview(preview, categoryCount, recordCount) {
  assert.equal(preview.category_count, categoryCount);
  assert.equal(preview.record_count, recordCount);
  assert.match(preview.snapshot, /^[0-9a-f]{64}$/);
}

function deletionPath(categoryID, preview) {
  const query = new URLSearchParams({
    expected_category_count: String(preview.category_count),
    expected_record_count: String(preview.record_count),
    expected_snapshot: preview.snapshot,
  });
  return `/api/v1/categories/${categoryID}?${query}`;
}

await request("/health/live");
await request("/health/ready");

const registration = await request("/api/v1/auth/register", {
  method: "POST",
  expected: 201,
  body: JSON.stringify({ email, password }),
});
const firstToken = registration.body.access_token;
const firstCookie = registration.response.headers.get("set-cookie")?.split(";", 1)[0];
assert.ok(firstToken);
assert.ok(firstCookie);

const secondLogin = await request("/api/v1/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
const loginCookie = secondLogin.response.headers.get("set-cookie")?.split(";", 1)[0];
assert.ok(loginCookie);
assert.notEqual(loginCookie, firstCookie);
const restoredSession = await request("/api/v1/auth/refresh", { method: "POST", cookie: loginCookie });
const secondClientToken = restoredSession.body.access_token;
const rotatedLoginCookie = restoredSession.response.headers.get("set-cookie")?.split(";", 1)[0];
assert.ok(rotatedLoginCookie);
assert.notEqual(rotatedLoginCookie, loginCookie);
await request("/api/v1/auth/refresh", { method: "POST", cookie: loginCookie, expected: 401 });

const account = await request("/api/v1/account", { token: firstToken });
assert.equal(account.body.email, email);
assert.equal(account.body.preferences.theme, "system");
assert.equal(account.body.preferences.main_currency, "USD");
const accountTag = account.response.headers.get("etag");
assert.ok(accountTag);
const secondAccount = await request("/api/v1/account", { token: secondClientToken });
assert.equal(secondAccount.body.id, account.body.id);
assert.equal(secondAccount.response.headers.get("etag"), accountTag);
const accountPatch = { method: "PATCH", token: firstToken, headers: { "If-Match": accountTag, "Idempotency-Key": "account-preferences-1" }, body: JSON.stringify({ preferences: { theme: "dark" } }) };
const changedAccount = await request("/api/v1/account", accountPatch);
assert.equal(changedAccount.body.preferences.theme, "dark");
assert.notEqual(changedAccount.response.headers.get("etag"), accountTag);
await request("/api/v1/account", {
  ...accountPatch,
  token: secondClientToken,
  headers: { "If-Match": accountTag, "Idempotency-Key": "second-client-stale-write" },
  body: JSON.stringify({ preferences: { theme: "light" } }),
  expected: 412,
});
const currentSecondAccount = await request("/api/v1/account", { token: secondClientToken });
assert.equal(currentSecondAccount.body.preferences.theme, "dark");
assert.equal(currentSecondAccount.response.headers.get("etag"), changedAccount.response.headers.get("etag"));
await request("/api/v1/auth/logout", { method: "POST", cookie: rotatedLoginCookie, expected: 204 });
await request("/api/v1/auth/refresh", { method: "POST", cookie: rotatedLoginCookie, expected: 401 });
const replayedAccount = await request("/api/v1/account", accountPatch);
assert.deepEqual(replayedAccount.body, changedAccount.body);
assert.equal(replayedAccount.response.headers.get("etag"), changedAccount.response.headers.get("etag"));
await request("/api/v1/account", { ...accountPatch, headers: { ...accountPatch.headers, "Idempotency-Key": "account-preferences-2" }, expected: 412 });
await request("/api/v1/account", { ...accountPatch, body: JSON.stringify({ preferences: { theme: "light" } }), expected: 409 });
await request("/api/v1/account", { ...accountPatch, headers: { "Idempotency-Key": "account-preferences-3" }, expected: 428 });
const changedTag = changedAccount.response.headers.get("etag");
const noop = await request("/api/v1/account", { ...accountPatch, headers: { "If-Match": changedTag, "Idempotency-Key": "account-preferences-noop" } });
assert.equal(noop.response.headers.get("etag"), changedTag);
assert.equal(noop.body.updated_at, changedAccount.body.updated_at);
await request("/api/v1/account", { ...accountPatch, headers: { "If-Match": changedTag, "Idempotency-Key": "account-bad-zone" }, body: JSON.stringify({ preferences: { timezone: "" } }), expected: 400 });
await request("/api/v1/account", { ...accountPatch, headers: { "If-Match": changedTag, "Idempotency-Key": "account-null" }, body: JSON.stringify({ preferences: { theme: null } }), expected: 400 });
await request("/api/v1/account", { ...accountPatch, headers: { "If-Match": changedTag, "Idempotency-Key": "account-local" }, body: JSON.stringify({ preferences: { timezone: "Local" } }), expected: 400 });
await request("/api/v1/account", { ...accountPatch, headers: { "If-Match": changedTag, "Idempotency-Key": "account-case" }, body: JSON.stringify({ Preferences: { Theme: null } }), expected: 400 });
await request("/api/v1/account", { ...accountPatch, headers: { "If-Match": changedTag, "Idempotency-Key": "account-nested-case" }, body: JSON.stringify({ preferences: { Theme: null } }), expected: 400 });
await request("/api/v1/auth/register", { method: "POST", body: JSON.stringify({ email: `case-${Date.now()}@example.com`, password, Timezone: null }), expected: 400 });
await request("/api/v1/auth/register", { method: "POST", body: JSON.stringify({ email: `null-${Date.now()}@example.com`, password, timezone: null }), expected: 400 });
const passwordPatch = { method: "PATCH", token: firstToken, headers: { "If-Match": changedTag, "Idempotency-Key": "account-password-1" }, body: JSON.stringify({ current_password: password, new_password: "integration-password-2" }) };
const changedPassword = await request("/api/v1/account", passwordPatch);
const repeatedPassword = await request("/api/v1/account", passwordPatch);
assert.deepEqual(repeatedPassword.body, changedPassword.body);
assert.equal(repeatedPassword.response.headers.get("etag"), changedPassword.response.headers.get("etag"));
password = "integration-password-2";

const emptyCategories = await request("/api/v1/categories?record_type=expense", { token: firstToken });
assert.deepEqual(emptyCategories.body.items, []);
const emptyRecords = await request("/api/v1/records?record_type=expense", { token: firstToken });
assert.deepEqual(emptyRecords.body.items, []);
assert.equal(emptyRecords.body.next_cursor, null);

const createdCategory = await request("/api/v1/categories", {
  method: "POST",
  expected: 201,
  token: firstToken,
  body: JSON.stringify({ name: "Food", record_type: "expense" }),
});
const categoryID = createdCategory.body.id;
const childCategory = await request("/api/v1/categories", {
  method: "POST",
  expected: 201,
  token: firstToken,
  body: JSON.stringify({ name: "Groceries", record_type: "expense", parent_id: categoryID }),
});
const unusedChild = await request("/api/v1/categories", {
  method: "POST",
  expected: 201,
  token: firstToken,
  body: JSON.stringify({ name: "Unused", record_type: "expense", parent_id: categoryID }),
});
const categoryList = await request("/api/v1/categories?record_type=expense&sort=manual&direction=asc", { token: firstToken });
const movePath = `/api/v1/categories/${unusedChild.body.id}/move`;
const moveBody = JSON.stringify({ parent_id: categoryID, before_id: childCategory.body.id, order_revision: categoryList.body.order_revision });
const moveOptions = { method: "POST", token: firstToken, headers: { "If-Match": unusedChild.body.etag, "Idempotency-Key": "category-move-retry" }, body: moveBody };
const movedCategory = await request(movePath, moveOptions);
assert.equal(movedCategory.body.category.etag, unusedChild.body.etag);
assert.equal(movedCategory.body.category.updated_at, unusedChild.body.updated_at);
assert.notEqual(movedCategory.body.order_revision, categoryList.body.order_revision);
const replayedMove = await request(movePath, moveOptions);
assert.deepEqual(replayedMove.body, movedCategory.body);
await request(movePath, { ...moveOptions, headers: { ...moveOptions.headers, "Idempotency-Key": "category-move-stale" }, expected: 412 });
const sortedCategories = await request("/api/v1/categories?record_type=expense&sort=manual&direction=asc", { token: firstToken });
assert.equal(sortedCategories.body.items[0].children[0].id, unusedChild.body.id);
const unusedPreview = (await request(`/api/v1/categories/${unusedChild.body.id}/deletion-preview`, { token: firstToken })).body;
assertPreview(unusedPreview, 1, 0);
await request(deletionPath(unusedChild.body.id, unusedPreview), {
  method: "DELETE",
  expected: 204,
  token: firstToken,
});

const createdRecord = await request("/api/v1/records", {
  method: "POST",
  expected: 201,
  token: firstToken,
  body: JSON.stringify({ category_id: childCategory.body.id, occurred_on: "2026-09-09", amount: "10.50", currency: "USD", description: "Lunch" }),
});
assert.equal(createdRecord.body.occurred_on, "2026-09-09");
assert.equal(createdRecord.body.amount, "10.50");
const manualBody = JSON.stringify({ category_id: childCategory.body.id, occurred_on: "2026-09-09", amount: "0.01", currency: "EUR", manual_rate: "0.5", description: "Manual" });
const manualOptions = { method: "POST", token: firstToken, headers: { "Idempotency-Key": "record-manual-replay" }, body: manualBody };
const [manualRecord, concurrentManual] = await Promise.all([request("/api/v1/records", { ...manualOptions, expected: 201 }), request("/api/v1/records", { ...manualOptions, expected: 201 })]);
assert.equal(manualRecord.body.id, concurrentManual.body.id);
assert.equal(manualRecord.body.conversion.converted_amount, "0.00");
assert.equal(manualRecord.body.conversion.source, "manual");
const repeatedRecord = await request("/api/v1/records", { ...manualOptions, expected: 201 });
assert.equal(repeatedRecord.body.id, manualRecord.body.id);
await request("/api/v1/records", { ...manualOptions, body: JSON.stringify({ category_id: childCategory.body.id, occurred_on: "2026-09-09", amount: "0.02", currency: "EUR", manual_rate: "0.5" }), expected: 409 });
const mixedTotal = await request("/api/v1/analytics/category-breakdown?record_type=expense", { token: firstToken });
assert.equal(mixedTotal.body.total, "10.50");
const subtreeRows = await request(`/api/v1/records?record_type=all&category_id=${categoryID}&subtree=true`, { token: firstToken });
assert.equal(subtreeRows.body.items.length, 2);
const journal = await request("/api/v1/records?record_type=all", { token: firstToken });
const manualMove = { method: "POST", token: firstToken, headers: { "If-Match": manualRecord.body.etag, "Idempotency-Key": "record-move" }, body: JSON.stringify({ occurred_on: "2026-09-10", order_revision: journal.body.order_revision }) };
const movedRecord = await request(`/api/v1/records/${manualRecord.body.id}/move`, manualMove);
assert.equal(movedRecord.body.record.conversion.rate, "0.5");
assert.equal(movedRecord.body.record.conversion.requested_date, "2026-09-09");
assert.notEqual(movedRecord.body.record.etag, manualRecord.body.etag);
assert.deepEqual((await request(`/api/v1/records/${manualRecord.body.id}/move`, manualMove)).body, movedRecord.body);
const patchOptions = { method: "PATCH", token: firstToken, headers: { "If-Match": movedRecord.body.record.etag, "Idempotency-Key": "record-amount-change" }, body: JSON.stringify({ amount: "0.03" }) };
const changedAmount = await request(`/api/v1/records/${manualRecord.body.id}`, patchOptions);
assert.equal(changedAmount.body.conversion.converted_amount, "0.02");
assert.equal(changedAmount.body.conversion.requested_date, "2026-09-09");
assert.deepEqual((await request(`/api/v1/records/${manualRecord.body.id}`, patchOptions)).body, changedAmount.body);
const noOpRecord = await request(`/api/v1/records/${manualRecord.body.id}`, { method: "PATCH", token: firstToken, headers: { "If-Match": changedAmount.body.etag, "Idempotency-Key": "record-no-op" }, body: JSON.stringify({ amount: "0.030" }) });
assert.equal(noOpRecord.body.etag, changedAmount.body.etag);
const unchangedRecord = await request(`/api/v1/records/${manualRecord.body.id}`, { method: "PATCH", token: firstToken, headers: { "If-Match": changedAmount.body.etag, "Idempotency-Key": "record-same" }, body: JSON.stringify({ amount: "0.03" }) });
assert.equal(unchangedRecord.body.etag, changedAmount.body.etag);
assert.equal(unchangedRecord.body.updated_at, changedAmount.body.updated_at);
await request(`/api/v1/records/${manualRecord.body.id}`, { method: "PATCH", token: firstToken, headers: { "If-Match": manualRecord.body.etag, "Idempotency-Key": "record-stale" }, body: JSON.stringify({ amount: "0.05" }), expected: 412 });
await request(`/api/v1/records/${manualRecord.body.id}`, { method: "DELETE", token: firstToken, headers: { "If-Match": changedAmount.body.etag }, expected: 204 });
const zeroMinimumFilter = await request("/api/v1/records?record_type=expense&amount_min=0", { token: firstToken });
assert.equal(zeroMinimumFilter.body.items.length, 1);

const breakdown = await request("/api/v1/analytics/category-breakdown?record_type=expense", { token: firstToken });
assert.equal(breakdown.body.total, "10.50");
assert.equal(breakdown.body.items.length, 1);
const series = await request("/api/v1/analytics/timeseries?interval=month", { token: firstToken });
assert.equal(series.body.items[0].balance, "-10.50");
await request("/api/v1/analytics/timeseries?date_from=2026-09-10&date_to=2026-09-09", { token: firstToken, expected: 400 });

await request("/api/v1/categories", {
  method: "POST",
  expected: 400,
  token: firstToken,
  body: JSON.stringify({ name: "Unknown", record_type: "expense", unsupported: true }),
});

const temporaryChild = await request("/api/v1/categories", {
  method: "POST",
  expected: 201,
  token: firstToken,
  body: JSON.stringify({ name: "Temporary", record_type: "expense", parent_id: categoryID }),
});
await request("/api/v1/records", {
  method: "POST",
  expected: 201,
  token: firstToken,
  body: JSON.stringify({ category_id: temporaryChild.body.id, occurred_on: "2026-09-10", amount: "2.00", currency: "USD", description: "Temporary record" }),
});
const temporaryPreview = (await request(`/api/v1/categories/${temporaryChild.body.id}/deletion-preview`, { token: firstToken })).body;
assertPreview(temporaryPreview, 1, 1);
await request(deletionPath(temporaryChild.body.id, temporaryPreview), {
  method: "DELETE",
  expected: 204,
  token: firstToken,
});
assert.equal((await request(`/api/v1/categories/${categoryID}`, { token: firstToken })).body.id, categoryID);

const deletionPreview = await request(`/api/v1/categories/${categoryID}/deletion-preview`, { token: firstToken });
assertPreview(deletionPreview.body, 2, 1);
const secondRecord = await request("/api/v1/records", {
  method: "POST",
  expected: 201,
  token: firstToken,
  body: JSON.stringify({ category_id: categoryID, occurred_on: "2026-09-10", amount: "2.00", currency: "USD", description: "Snack" }),
});
const staleDeletion = await request(deletionPath(categoryID, deletionPreview.body), {
  method: "DELETE",
  expected: 409,
  token: firstToken,
});
assert.equal(staleDeletion.body.error.code, "CONFLICT");
const recordsPath = "/api/v1/records?record_type=expense&limit=1";
const firstPage = (await request(recordsPath, { token: firstToken })).body;
assert.deepEqual(firstPage.items.map(({ id }) => id), [secondRecord.body.id]);
assert.ok(firstPage.next_cursor);
const nextCursor = encodeURIComponent(firstPage.next_cursor);
const secondPage = (await request(`${recordsPath}&cursor=${nextCursor}`, { token: firstToken })).body;
assert.deepEqual(secondPage.items.map(({ id }) => id), [createdRecord.body.id]);
assert.equal(secondPage.next_cursor, null);

const updatedPreview = await request(`/api/v1/categories/${categoryID}/deletion-preview`, { token: firstToken });
assertPreview(updatedPreview.body, 2, 2);
await request(deletionPath(categoryID, updatedPreview.body), {
  method: "DELETE",
  expected: 204,
  token: firstToken,
});
assert.deepEqual((await request("/api/v1/categories?record_type=expense", { token: firstToken })).body.items, []);
assert.deepEqual((await request("/api/v1/records?record_type=expense", { token: firstToken })).body.items, []);

const journalExpense = await request("/api/v1/categories", { method: "POST", expected: 201, token: firstToken, body: JSON.stringify({ name: "Mixed expense", record_type: "expense" }) });
const journalIncome = await request("/api/v1/categories", { method: "POST", expected: 201, token: firstToken, body: JSON.stringify({ name: "Mixed income", record_type: "income" }) });
const mixedIds = [];
for (const [category, date] of [[journalExpense, "2026-09-11"], [journalIncome, "2026-09-11"], [journalExpense, "2026-09-12"], [journalIncome, "2026-09-10"]]) {
 const item = await request("/api/v1/records", { method: "POST", expected: 201, token: firstToken, body: JSON.stringify({ category_id: category.body.id, occurred_on: date, amount: "1.00", currency: "USD" }) });
 mixedIds.push(item.body.id);
}
for (const sort of ["occurred_on", "created_at", "updated_at"]) for (const direction of ["asc", "desc"]) {
 const path = `/api/v1/records?record_type=all&limit=1&sort=${sort}&direction=${direction}`;
 const seen = []; let cursor = null;
 do { const page = (await request(path + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""), { token: firstToken })).body; seen.push(...page.items.map((item) => item.id)); cursor = page.next_cursor; } while (cursor);
 assert.equal(seen.length, 4); assert.deepEqual([...seen].sort((a,b) => a-b), [...mixedIds].sort((a,b) => a-b));
 if (sort === "occurred_on") assert.deepEqual(seen, direction === "desc" ? [mixedIds[2],mixedIds[0],mixedIds[1],mixedIds[3]] : [mixedIds[3],mixedIds[0],mixedIds[1],mixedIds[2]]);
}
const cursorPage = (await request("/api/v1/records?record_type=all&limit=1", { token: firstToken })).body;
await request(`/api/v1/records?record_type=expense&limit=1&cursor=${encodeURIComponent(cursorPage.next_cursor)}`, { token: firstToken, expected: 400 });

const fileContents = "type,path,amount,currency,date\nexpense,food,7.00,USD,2026-05-01\nexpense,food,bad,USD,2026-05-02\n";
const uploadKey = "import-upload-e2e";
const importDraft = await request("/api/v1/imports?format=csv", { method: "POST", token: firstToken, expected: 201, headers: { "Content-Type": "text/csv", "Idempotency-Key": uploadKey }, body: fileContents });
const importConfig = { columns: { record_type: "type", category_path: "path", amount: "amount", currency: "currency", occurred_on: "date" }, currencies: { USD: "USD" }, categories: [{ record_type: "expense", source_path: "food", target_id: journalExpense.body.id, create_path: [] }], decisions: {}, manual_rates: {} };
const configuredImport = await request(`/api/v1/imports/${importDraft.body.id}`, { method: "PATCH", token: firstToken, headers: { "If-Match": importDraft.body.etag, "Idempotency-Key": "import-config-e2e" }, body: JSON.stringify(importConfig) });
assert.equal(configuredImport.body.valid_count, 1); assert.equal(configuredImport.body.invalid_count, 1);
await request(`/api/v1/imports/${importDraft.body.id}/commit`, { method: "POST", token: firstToken, headers: { "If-Match": configuredImport.body.etag, "Idempotency-Key": "import-no-partial" }, body: JSON.stringify({ confirm_partial: false }), expected: 400 });
const importCommitOptions = { method: "POST", token: firstToken, headers: { "If-Match": configuredImport.body.etag, "Idempotency-Key": "import-commit-e2e" }, body: JSON.stringify({ confirm_partial: true }) };
const committedImport = await request(`/api/v1/imports/${importDraft.body.id}/commit`, importCommitOptions);
assert.deepEqual(committedImport.body.result, { added: 1, skipped: 0, rejected: 1 });
assert.deepEqual((await request(`/api/v1/imports/${importDraft.body.id}/commit`, importCommitOptions)).body.result, committedImport.body.result);
assert.equal((await request(`/api/v1/imports/status?key=${uploadKey}`, { token: firstToken })).body.status, "committed");

const secondRegistration = await request("/api/v1/auth/register", { method: "POST", expected: 201, body: JSON.stringify({ email: `currency-job-${Date.now()}@example.com`, password }) });
const jobToken = secondRegistration.body.access_token;
const currencyDraft = await request("/api/v1/currency-jobs", { method: "POST", expected: 201, token: jobToken, headers: { "Idempotency-Key": "currency-job-create" }, body: JSON.stringify({ target_currency: "JPY" }) });
assert.equal(currencyDraft.body.missing_count, 0); assert.equal(currencyDraft.body.approval_count, 0);
const applyCurrencyOptions = { method: "POST", token: jobToken, headers: { "If-Match": currencyDraft.body.etag, "Idempotency-Key": "currency-job-apply" } };
const currencyApplied = await request(`/api/v1/currency-jobs/${currencyDraft.body.id}/apply`, applyCurrencyOptions);
assert.equal(currencyApplied.body.status, "applied");
assert.equal((await request(`/api/v1/currency-jobs/${currencyDraft.body.id}/apply`, applyCurrencyOptions)).body.status, "applied");
assert.equal((await request("/api/v1/currency-jobs/status?key=currency-job-create", { token: jobToken })).body.status, "applied");
assert.equal((await request("/api/v1/account", { token: jobToken })).body.preferences.main_currency, "JPY");

const refresh = await request("/api/v1/auth/refresh", { method: "POST", cookie: firstCookie });
const secondCookie = refresh.response.headers.get("set-cookie")?.split(";", 1)[0];
assert.ok(secondCookie);
assert.notEqual(secondCookie, firstCookie);
await request("/api/v1/auth/refresh", { method: "POST", cookie: firstCookie, expected: 401 });
await request("/api/v1/auth/logout", { method: "POST", cookie: secondCookie, expected: 204 });
await request("/api/v1/auth/refresh", { method: "POST", cookie: secondCookie, expected: 401 });

console.log(`OpenBudget end-to-end API test passed for ${email}`);
