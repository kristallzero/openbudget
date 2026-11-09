import assert from "node:assert/strict";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:8088";
const email = process.env.E2E_EMAIL ?? `e2e-${Date.now()}@example.com`;
const password = "integration-password-1";

async function request(path, { token, cookie, expected = 200, ...init } = {}) {
  const response = await fetch(`${baseURL}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...init.headers,
    },
  });
  const text = await response.text();
  assert.equal(response.status, expected, `${init.method ?? "GET"} ${path}: ${response.status} ${text}`);
  return { response, body: text ? JSON.parse(text) : undefined };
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

const account = await request("/api/v1/account", { token: firstToken });
assert.equal(account.body.email, email);

const emptyCategories = await request("/api/v1/categories?record_type=expense", { token: firstToken });
assert.deepEqual(emptyCategories.body, []);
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
  body: JSON.stringify({ category_id: childCategory.body.id, occurred_on: "2026-09-09", amount: 10.5, description: "Lunch" }),
});
assert.equal(createdRecord.body.occurred_on, "2026-09-09");
assert.equal(createdRecord.body.amount, 10.5);
const zeroMinimumFilter = await request("/api/v1/records?record_type=expense&amount_min=0", { token: firstToken });
assert.equal(zeroMinimumFilter.body.items.length, 1);

const breakdown = await request("/api/v1/analytics/category-breakdown?record_type=expense", { token: firstToken });
assert.equal(breakdown.body.total, 10.5);
assert.equal(breakdown.body.items.length, 1);
const series = await request("/api/v1/analytics/timeseries?interval=month", { token: firstToken });
assert.equal(series.body.items[0].balance, -10.5);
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
  body: JSON.stringify({ category_id: temporaryChild.body.id, occurred_on: "2026-09-10", amount: 2, description: "Temporary record" }),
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
  body: JSON.stringify({ category_id: categoryID, occurred_on: "2026-09-10", amount: 2, description: "Snack" }),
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
assert.deepEqual((await request("/api/v1/categories?record_type=expense", { token: firstToken })).body, []);
assert.deepEqual((await request("/api/v1/records?record_type=expense", { token: firstToken })).body.items, []);

const refresh = await request("/api/v1/auth/refresh", { method: "POST", cookie: firstCookie });
const secondCookie = refresh.response.headers.get("set-cookie")?.split(";", 1)[0];
assert.ok(secondCookie);
assert.notEqual(secondCookie, firstCookie);
await request("/api/v1/auth/refresh", { method: "POST", cookie: firstCookie, expected: 401 });
await request("/api/v1/auth/logout", { method: "POST", cookie: secondCookie, expected: 204 });
await request("/api/v1/auth/refresh", { method: "POST", cookie: secondCookie, expected: 401 });

console.log(`OpenBudget end-to-end API test passed for ${email}`);
