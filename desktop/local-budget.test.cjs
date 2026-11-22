"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { calculateOverview, fetchObservation, rememberObservations, resolveConversion } = require("./local-budget.cjs");

const observation = (date, rate) => ({ base: "EUR", quote: "USD", date, rate });

function localRecord(fields = {}) {
  const record = { id: 1, category: { id: 1 }, currency: "USD", occurred_on: "2024-02-29", amount: "1.00", record_type: "expense", ...fields };
  return { ...record, conversion: resolveConversion({ amount: record.amount, currency: record.currency, date: record.occurred_on, main: "USD", ...record }) };
}

function report(search, items, categoryRows = [{ id: 1, name: "Food", parent_id: null }]) {
  const records = new Map(items.map((item) => [item.id, item]));
  const categories = new Map(categoryRows.map((item) => [item.id, item]));
  const account = { preferences: { main_currency: "USD", timezone: "Europe/Istanbul" } };
  return calculateOverview({ account }, new URL("https://budget.example.test/api/v1/analytics/overview?" + search), { records, categories });
}

test("changing a foreign amount retains the original rate and rounds exact ties to even", () => {
  const current = localRecord({ currency: "EUR", manualRate: "1.005" });
  const result = resolveConversion({
    current, amount: "3.00", currency: "EUR", date: "2024-02-29", main: "USD",
    observations: [observation("2024-02-29", "1.25")],
  });
  assert.equal(result.source_amount, "3.00");
  assert.equal(result.rate, "1.005");
  assert.equal(result.source, "manual");
  assert.equal(result.converted_amount, "3.02");
  assert.equal(current.conversion.converted_amount, "1.00");
  const large = resolveConversion({ amount: "123456789012345678901234567890.123", currency: "KWD", date: "2026-01-01", main: "JPY", manualRate: "1" });
  assert.equal(large.converted_amount, "123456789012345678901234567890");
});

test("changing dates preserves a stored manual rate despite available cached rates", () => {
  const current = localRecord({ currency: "EUR", manualRate: "0.75" });
  const result = resolveConversion({
    current, amount: "10.00", currency: "EUR", date: "2024-03-02", main: "USD",
    observations: [observation("2024-03-02", "1.20")],
  });
  assert.equal(result.effective_date, "2024-02-29");
  assert.equal(result.requested_date, "2024-02-29");
  assert.equal(result.source, "manual");
  assert.equal(result.converted_amount, "7.50");
});

test("new transactions prefer a matching cache entry, then the nearest observation with earlier ties", () => {
  const observations = [observation("2024-03-03", "1.20"), observation("2024-03-01", "1.10")];
  const input = { amount: "10.00", currency: "EUR", date: "2024-03-02", main: "USD", observations };
  const provisional = resolveConversion(input);
  assert.equal(provisional.requested_date, "2024-03-02");
  assert.equal(provisional.effective_date, "2024-03-01");
  assert.equal(provisional.source, "cached");
  assert.equal(provisional.status, "provisional");
  assert.equal(provisional.converted_amount, "11.00");
  const confirmed = resolveConversion({ ...input, date: "2024-03-03" });
  assert.equal(confirmed.converted_amount, "12.00");
  assert.equal(confirmed.status, undefined);
  const missing = resolveConversion({ ...input, main: "JPY" });
  assert.equal(missing.status, "missing");
  assert.equal(missing.rate, "");
  assert.equal(missing.effective_date, "");
  assert.equal(missing.converted_amount, "0");
});

test("only confirmed observations seed the current main currency cache", () => {
  const records = [
    localRecord({ currency: "EUR", occurred_on: "2024-03-03", observations: [observation("2024-03-03", "1.20")] }),
    localRecord({ currency: "EUR", occurred_on: "2024-03-04", observations: [observation("2024-03-03", "1.20")] }),
    localRecord({ currency: "RUB", manualRate: "0.012" }),
    localRecord({ currency: "THB" }),
    localRecord(),
  ];
  const observations = rememberObservations([observation("2024-03-01", "1.15"), { base: "JPY", quote: "USD", date: "2024-03-01", rate: "0.01" }], records, "USD");
  assert.deepEqual(observations, [observation("2024-03-01", "1.15"), observation("2024-03-03", "1.2")]);
});

test("direct provider request sends the currency pair and date and preserves the decimal rate lexeme", async () => {
  const value = await fetchObservation("EUR", "USD", "2024-03-01", async (url, options) => {
    assert.equal(url.href, "https://api.frankfurter.dev/v2/rate/EUR/USD?date=2024-03-01");
    assert.equal(options.redirect, "error");
    return new Response('{"base":"EUR","quote":"USD","date":"2024-03-01","rate":0.123456789012345678}');
  });
  assert.deepEqual(value, observation("2024-03-01", "0.123456789012345678"));
  assert.equal(await fetchObservation("EUR", "USD", undefined, async () => { throw new Error("offline"); }), undefined);
  assert.equal(await fetchObservation("EUR", "USD", "2024-03-01", async () => new Response('{"base":"EUR","quote":"JPY","date":"2024-03-01","rate":1}')), undefined);
});

test("local reports update summary, every chart interval, and original amounts without a server response", () => {
  const items = [
    localRecord({ id: 1, amount: "100.01", record_type: "income", occurred_on: "1970-01-04" }),
    localRecord({ id: 2, currency: "EUR", amount: "20.00", occurred_on: "1970-01-04", observations: [observation("1970-01-03", "1.25")] }),
    localRecord({ id: 3, currency: "RUB", amount: "400.00", occurred_on: "1970-01-04" }),
  ];
  const expected = {
    day: ["1970-01-04", "1970-01-04"], week: ["1969-12-29", "1970-01-04"],
    fortnight: ["1969-12-22", "1970-01-04"], month: ["1970-01-01", "1970-01-31"],
    quarter: ["1970-01-01", "1970-03-31"], year: ["1970-01-01", "1970-12-31"],
  };
  for (const [interval, [start, end]] of Object.entries(expected)) {
    const result = report("period=all&interval=" + interval, items);
    assert.deepEqual(result.summary, { income: "100.01", expense: "25.00", net: "75.01" }, interval);
    assert.deepEqual(result.buckets.map((bucket) => [bucket.start, bucket.end]), [[start, end]], interval);
    assert.equal(result.missing_count, 1);
    assert.equal(result.provisional_count, 1);
    assert.equal(result.originals.find(({ currency }) => currency === "RUB").expense, "400.00");
  }
  items[1] = localRecord({ id: 2, currency: "EUR", amount: "32.00", occurred_on: "1970-01-04", observations: [observation("1970-01-04", "1.25")] });
  const next = report("period=custom&date_from=1970-01-04&date_to=1970-01-04&currency=EUR", items);
  assert.deepEqual(next.summary, { income: "0.00", expense: "40.00", net: "-40.00" });
  assert.equal(next.provisional_count, 0);
});

test("month ends, all-time bounds, and nested category drilldowns match the report contract", () => {
  const categories = [{ id: -1, name: "Food", parent_id: null }, { id: -2, name: "Coffee", parent_id: -1 }, { id: 3, name: "Transport", parent_id: null }];
  const items = [
    localRecord({ id: 1, amount: "12.00", category: { id: -1 } }),
    localRecord({ id: 2, amount: "18.00", category: { id: -2 } }),
    localRecord({ id: 3, amount: "10.00", category: { id: 3 } }),
  ];
  const result = report("period=month&year=2024&month=2&category_id=-1&subtree=true&level=1", items, categories);
  assert.equal(result.date_from, "2024-02-01");
  assert.equal(result.date_to, "2024-02-29");
  assert.deepEqual(result.expense_categories.items, [
    { category: { id: -2, name: "Coffee" }, amount: "18.00", percentage: 60 },
    { category: { id: -1, name: "Food" }, kind: "unassigned", amount: "12.00", percentage: 40 },
  ]);
  assert.equal(report("period=year&year=2024&category_id=-1", items, categories).summary.expense, "12.00");
  assert.equal(report("period=all", items, categories).date_from, null);
  assert.throws(() => report("period=custom&date_from=2024-03-01&date_to=2024-02-29", items, categories));
});
