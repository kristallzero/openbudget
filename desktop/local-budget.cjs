"use strict";

const threePlaces = new Set("BHD IQD JOD KWD LYD OMR TND".split(" "));
const noPlaces = new Set("BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" "));
const twoPlaces = new Set("AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CNY COP CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HUF IDR ILS INR IRR JMD KES KGS KHR KPW KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD UYU UZS VED VES WST YER ZAR ZMW ZWG".split(" "));
const intervals = new Set(["day", "week", "fortnight", "month", "quarter", "year"]);
const daySize = 86_400_000;
const fortnightAnchor = Date.UTC(1970, 0, 5);

function currencyPrecision(currency) {
  if (noPlaces.has(currency)) return 0;
  if (threePlaces.has(currency)) return 3;
  if (twoPlaces.has(currency)) return 2;
  throw new Error("Unsupported currency.");
}

function units(amount, scale, positive = false) {
  if (typeof amount !== "string" || !/^\d+(?:\.\d+)?$/.test(amount)) throw new Error("Invalid amount.");
  const [whole, fraction = ""] = amount.split(".");
  if (/[^0]/.test(fraction.slice(scale))) throw new Error("Invalid amount precision.");
  const digits = (whole + fraction.slice(0, scale).padEnd(scale, "0")).replace(/^0+(?=\d)/, "");
  if (digits.length > 38 || (positive && digits === "0")) throw new Error("Invalid amount range.");
  return BigInt(digits);
}

function money(amount, scale) {
  const sign = amount < 0n ? "-" : "";
  const digits = (amount < 0n ? -amount : amount).toString().padStart(scale + 1, "0");
  return sign + (scale ? digits.slice(0, -scale) + "." + digits.slice(-scale) : digits);
}

function normalizedRate(raw) {
  if (typeof raw !== "string" || raw.length > 140) throw new Error("Invalid exchange rate.");
  const value = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(raw);
  if (!value) throw new Error("Invalid exchange rate.");
  const [, whole, fraction = "", exponent = "0"] = value;
  const shift = Number(exponent);
  if (Math.abs(shift) > 100) throw new Error("Invalid exchange rate exponent.");
  const digits = whole + fraction;
  const point = whole.length + shift;
  const expanded = point <= 0 ? "0." + "0".repeat(-point) + digits
    : point >= digits.length ? digits + "0".repeat(point - digits.length)
      : digits.slice(0, point) + "." + digits.slice(point);
  const [integer, decimal = ""] = expanded.split(".");
  const trimmed = decimal.replace(/0+$/, "");
  if (trimmed.length > 18) throw new Error("Use an exchange rate with up to 18 decimal places.");
  const rate = integer.replace(/^0+(?=\d)/, "") + (trimmed ? "." + trimmed : "");
  units(rate, trimmed.length, true);
  return rate;
}

function convert(sourceUnits, sourcePrecision, targetPrecision, rate) {
  rate = normalizedRate(rate);
  const ratePrecision = rate.split(".")[1]?.length ?? 0;
  const numerator = sourceUnits * units(rate, ratePrecision, true) * 10n ** BigInt(targetPrecision);
  const divisor = 10n ** BigInt(sourcePrecision + ratePrecision);
  let result = numerator / divisor;
  const remainder = 2n * (numerator % divisor);
  if (remainder > divisor || (remainder === divisor && result % 2n !== 0n)) result++;
  if (result.toString().length > 38) throw new Error("Converted amount exceeds the supported range.");
  return money(result, targetPrecision);
}

function day(value) {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Invalid date.");
  const date = new Date(value + "T00:00:00.000Z");
  if (Number.isNaN(date.getTime()) || isoDay(date) !== value) throw new Error("Invalid date.");
  return date;
}

function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

function nearestObservation(observations, base, quote, requested) {
  const requestedTime = day(requested).getTime();
  let best;
  let distance = Infinity;
  for (const observation of observations) {
    if (observation.base !== base || observation.quote !== quote) continue;
    const difference = Math.abs(day(observation.date).getTime() - requestedTime);
    if (difference < distance || (difference === distance && observation.date < best.date)) {
      best = observation;
      distance = difference;
    }
  }
  return best;
}

function resolveConversion({ current, amount, currency, date, main, manualRate, observations = [] }) {
  day(date);
  const sourcePrecision = currencyPrecision(currency);
  const targetPrecision = currencyPrecision(main);
  const sourceUnits = units(amount, sourcePrecision, true);
  const source = { source_currency: currency, source_amount: money(sourceUnits, sourcePrecision), source_precision: sourcePrecision, target_currency: main };
  const make = (rate, effectiveDate, kind, status) => ({
    ...source, rate, requested_date: date, effective_date: effectiveDate, source: kind,
    converted_amount: rate ? convert(sourceUnits, sourcePrecision, targetPrecision, rate) : money(0n, targetPrecision),
    ...(status ? { status } : {}),
  });
  if (manualRate !== undefined) {
    if (!/^\d+(?:\.\d{1,18})?$/.test(manualRate)) throw new Error("Invalid manual exchange rate.");
    const rate = normalizedRate(manualRate);
    if (currency === main && rate !== "1") throw new Error("Same-currency rate must be 1.");
    return make(rate, date, "manual");
  }
  const prior = current?.conversion;
  if (current?.occurred_on === date && current.currency === currency && prior?.target_currency === main && prior.rate && prior.status !== "missing") {
    return { ...prior, ...source, converted_amount: convert(sourceUnits, sourcePrecision, targetPrecision, prior.rate) };
  }
  if (currency === main) return make("1", date, "identity");
  const observation = nearestObservation(observations, currency, main, date);
  if (!observation) return make("", "", "unavailable", "missing");
  return observation.date === date
    ? make(observation.rate, observation.date, "frankfurter")
    : make(observation.rate, observation.date, "cached", "provisional");
}

function rememberObservations(existing = [], records, main) {
  const items = [...(records instanceof Map ? records.values() : records)];
  const used = new Set(items.map(({ currency }) => currency).filter((currency) => currency !== main));
  const result = new Map();
  const remember = ({ base, quote, date, rate }) => {
    if (quote !== main || !used.has(base)) return;
    const key = base + ":" + quote + ":" + date;
    try {
      day(date);
      currencyPrecision(base);
      if (!result.has(key)) result.set(key, { base, quote, date, rate: normalizedRate(rate) });
    } catch { /* Ignore invalid observations from older caches and imported records. */ }
  };
  for (const observation of existing) remember(observation);
  for (const { conversion } of items) {
    if (conversion?.source === "frankfurter" && !conversion.status) {
      remember({ base: conversion.source_currency, quote: conversion.target_currency, date: conversion.effective_date, rate: conversion.rate });
    }
  }
  return [...result.values()];
}

async function fetchObservation(base, quote, date, request = fetch) {
  try {
    currencyPrecision(base);
    currencyPrecision(quote);
    if (base === quote) return undefined;
    if (date !== undefined) day(date);
    const url = new URL("/v2/rate/" + base + "/" + quote, "https://api.frankfurter.dev");
    if (date) url.searchParams.set("date", date);
    const response = await request(url, { redirect: "error", signal: AbortSignal.timeout(4500) });
    if (!response.ok) return undefined;
    const body = await response.text();
    if (body.length > 16_384) return undefined;
    const observation = JSON.parse(body, (key, value, context) => (
      key === "rate" && typeof value === "number" ? context?.source : value
    ));
    if (observation?.base !== base || observation.quote !== quote || (date && observation.date > date)) return undefined;
    day(observation.date);
    return { base, quote, date: observation.date, rate: normalizedRate(observation.rate) };
  } catch {
    return undefined;
  }
}

function utcDate(year, month, date) {
  const result = new Date(0);
  result.setUTCFullYear(year, month, date);
  return result;
}

function reportBounds(date, interval) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  if (interval === "day") return [date, date];
  if (interval === "week" || interval === "fortnight") {
    const size = interval === "week" ? 7 : 14;
    const fromAnchor = (date.getTime() - fortnightAnchor) / daySize;
    const start = fortnightAnchor + Math.floor(fromAnchor / size) * size * daySize;
    return [new Date(start), new Date(start + (size - 1) * daySize)];
  }
  const width = interval === "month" ? 1 : interval === "quarter" ? 3 : 12;
  const startMonth = Math.floor(month / width) * width;
  return [utcDate(year, startMonth, 1), utcDate(year, startMonth + width, 0)];
}

function integerParam(params, key, fallback, min, max) {
  const raw = params.get(key);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) throw new Error("Invalid " + key + ".");
  return value;
}

function period(params, timezone) {
  const mode = params.get("period") || "month";
  const from = params.get("date_from");
  const to = params.get("date_to");
  if (mode === "all" && !from && !to) return [null, null];
  if (mode === "custom") {
    if (day(from) > day(to)) throw new Error("The report start date is after its end date.");
    return [from, to];
  }
  if (mode !== "month" && mode !== "year") throw new Error("Invalid report period.");
  const calendar = new Intl.DateTimeFormat("en-US", { timeZone: timezone || "UTC", year: "numeric", month: "numeric" });
  const today = Object.fromEntries(calendar.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  const year = integerParam(params, "year", Number(today.year), 1, 9999);
  const month = mode === "year" ? 1 : integerParam(params, "month", Number(today.month), 1, 12);
  return [isoDay(utcDate(year, month - 1, 1)), isoDay(utcDate(year, mode === "year" ? 12 : month, 0))];
}

function categoryLineage(categories, categoryID) {
  const ids = [];
  const seen = new Set();
  for (let id = categoryID; id != null; id = categories.get(id).parent_id) {
    if (!categories.has(id) || seen.has(id)) throw new Error("Invalid category tree.");
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function tally(map, key, type, amount) {
  const value = map.get(key) ?? { income: 0n, expense: 0n };
  value[type] += amount;
  map.set(key, value);
  return value;
}

function summary({ income, expense }, scale) {
  return { income: money(income, scale), expense: money(expense, scale), net: money(income - expense, scale) };
}

function calculateOverview(workspace, url, { records, categories }) {
  const { main_currency: currency, timezone } = workspace.account.preferences;
  const scale = currencyPrecision(currency);
  const params = url.searchParams;
  const interval = params.get("interval") || "month";
  if (!intervals.has(interval)) throw new Error("Invalid report interval.");
  const [date_from, date_to] = period(params, timezone);
  const level = integerParam(params, "level", 1, 1, 5);
  const root = integerParam(params, "category_id", null, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  if (root !== null && !categories.has(root)) throw new Error("Category not found.");
  const subtreeValue = params.get("subtree");
  if (subtreeValue && !/^(?:1|0|t|T|true|TRUE|True|f|F|false|FALSE|False)$/.test(subtreeValue)) throw new Error("Invalid subtree filter.");
  const subtree = /^(?:1|t|T|true|TRUE|True)$/.test(subtreeValue ?? "");
  const originalCurrency = params.get("currency");
  if (originalCurrency) currencyPrecision(originalCurrency);
  const totals = new Map([[currency, { income: 0n, expense: 0n }]]);
  const originals = new Map();
  const buckets = new Map();
  const breakdowns = { income: new Map(), expense: new Map() };
  const parents = new Set([...categories.values()].map(({ parent_id }) => parent_id));
  let missing_count = 0;
  let provisional_count = 0;

  for (const record of records.values()) {
    const date = record.occurred_on;
    if ((date_from && date < date_from) || (date_to && date > date_to)
        || (originalCurrency && record.currency !== originalCurrency)) continue;
    const lineage = categoryLineage(categories, record.category.id);
    const rootIndex = root === null ? -1 : lineage.indexOf(root);
    if (root !== null && (subtree ? rootIndex < 0 : record.category.id !== root)) continue;
    const type = record.record_type;
    if (type !== "income" && type !== "expense") throw new Error("Invalid transaction type.");
    tally(originals, record.currency, type, units(record.amount, currencyPrecision(record.currency)));
    const conversion = record.conversion;
    if (!conversion || conversion.target_currency !== currency || conversion.status === "missing") {
      missing_count++;
      continue;
    }
    if (conversion.status === "provisional") provisional_count++;
    const amount = units(conversion.converted_amount, scale);
    const [start, end] = reportBounds(day(date), interval);
    tally(totals, currency, type, amount);
    tally(buckets, isoDay(start), type, amount).end = isoDay(end);
    const depth = root === null ? lineage.length - level : rootIndex - level;
    const id = lineage[Math.max(0, depth)];
    const unassigned = ((root === null && depth < 0) || rootIndex === 0) && parents.has(id);
    const key = id + ":" + unassigned;
    const breakdown = breakdowns[type];
    breakdown.set(key, { id, unassigned, amount: (breakdown.get(key)?.amount ?? 0n) + amount });
  }

  const currentTotals = totals.get(currency);
  const breakdown = (type) => {
    const total = currentTotals[type];
    const entries = [...breakdowns[type].values()].filter(({ amount }) => amount > 0n);
    entries.sort((a, b) => a.amount === b.amount ? a.id - b.id : a.amount > b.amount ? -1 : 1);
    return { total: money(total, scale), items: entries.map(({ id, amount, unassigned }) => ({
      category: { id, name: categories.get(id).name },
      amount: money(amount, scale),
      percentage: Number(amount * 1_000_000_000n / total) / 10_000_000,
      ...(unassigned ? { kind: "unassigned" } : {}),
    })) };
  };
  return {
    currency, date_from, date_to, summary: summary(currentTotals, scale), missing_count, provisional_count,
    buckets: [...buckets.keys()].sort().map((start) => ({ start, end: buckets.get(start).end, ...summary(buckets.get(start), scale) })),
    originals: [...originals.keys()].sort().map((code) => ({ currency: code, ...summary(originals.get(code), currencyPrecision(code)) })),
    income_categories: breakdown("income"),
    expense_categories: breakdown("expense"),
  };
}

module.exports = { calculateOverview, currencyPrecision, fetchObservation, rememberObservations, resolveConversion };
