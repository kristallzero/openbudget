"use strict";

const { createHash, randomUUID } = require("node:crypto");

function categoryPath(categories, id) {
  const names = [];
  while (id !== null) {
    const category = categories.get(id);
    if (!category || names.length === 5) throw new Error("Invalid category tree.");
    names.unshift(category.name.trim().toLowerCase());
    id = category.parent_id;
  }
  return names;
}

function fingerprint(record, categories) {
  const amount = record.amount.replace(/^0+(?=\d)/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return JSON.stringify([record.record_type, record.occurred_on, amount, record.currency,
    categoryPath(categories, record.category.id), record.description?.trim() ?? ""]);
}

function previewMerge(local, remote) {
  const indexed = new Map();
  for (const record of remote.records.values()) {
    const key = fingerprint(record, remote.categories);
    const rows = indexed.get(key) ?? [];
    rows.push(record);
    indexed.set(key, rows);
  }
  const rows = [...local.records.values()];
  return {
    count: rows.length,
    categoryCount: local.categories.size,
    duplicates: rows.flatMap((record) => {
      const matches = indexed.get(fingerprint(record, local.categories));
      return matches ? [{ local: record, matches }] : [];
    }),
  };
}

function mergeQueue(local, remote, workspace, guestID, oneRecord, conversionPayload) {
  let nextId = workspace.nextId;
  const entries = [];
  const categoryMap = new Map();
  const serverCategories = new Map([...remote.categories.values()].map((category) => [
    JSON.stringify([category.record_type, categoryPath(remote.categories, category.id)]), category,
  ]));
  const reserved = new Set([...remote.categories.values()].map((category) => JSON.stringify([category.record_type, category.name.trim().toLowerCase()])));
  function append(kind, source, body, dependsOn) {
    const id = randomUUID();
    const path = "/" + kind;
    const target = nextId--;
    const key = createHash("sha256").update(JSON.stringify([guestID, kind, source.id])).digest("hex");
    const payload = JSON.stringify(body);
    entries.push({ id, key, kind, target, path, search: "", method: "POST", payload, initialBody: payload, initialPath: path,
      dependsOn, local: { ...source, id: target, etag: '"local-' + id + '"' } });
    return entries.at(-1);
  }
  const localCategories = [...local.categories.values()].sort((a, b) =>
    categoryPath(local.categories, a.id).length - categoryPath(local.categories, b.id).length);
  for (const category of localCategories) {
    const key = JSON.stringify([category.record_type, categoryPath(local.categories, category.id)]);
    const parent = categoryMap.get(category.parent_id);
    const match = serverCategories.get(key);
    if (match) {
      const pending = match.id < 0 && workspace.queue.find((entry) => entry.kind === "categories" && entry.method === "POST" && entry.target === match.id);
      categoryMap.set(category.id, { target: match.id, name: match.name, id: pending?.id });
      continue;
    }
    const nameKey = JSON.stringify([category.record_type, category.name.trim().toLowerCase()]);
    if (reserved.has(nameKey)) throw new Error("A same-name category has a different parent on the server. Rename or move it before merging.");
    reserved.add(nameKey);
    const parent_id = parent?.target ?? null;
    const entry = append("categories", { ...category, parent_id }, {
      name: category.name, record_type: category.record_type, parent_id,
    }, parent?.id ? [parent.id] : []);
    categoryMap.set(category.id, { target: entry.target, id: entry.id, name: category.name });
  }
  for (const record of local.records.values()) {
    if (oneRecord.has(record.id)) continue;
    const category = categoryMap.get(record.category.id);
    const conversion = conversionPayload(record);
    append("records", { ...record, conversion: conversion.snapshot, category: { id: category.target, name: category.name } }, {
      category_id: category.target, amount: record.amount, currency: record.currency,
      description: record.description, occurred_on: record.occurred_on, ...conversion.payload,
    }, category.id ? [category.id] : []);
  }
  return { entries, nextId };
}

module.exports = { previewMerge, mergeQueue };
