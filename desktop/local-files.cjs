"use strict";

const { parse } = require("csv-parse/sync");
const { Workbook } = require("exceljs");
const { fromBuffer } = require("yauzl");
const { currencyPrecision, resolveConversion } = require("./local-budget.cjs");

const portableVersion = "openbudget/1";
const headers = ["schema_version", "text_encoding", "source", "source_account", "source_id", "record_type", "category_path", "amount", "currency", "occurred_on", "description", "conversion"];
const formats = {
  csv: "text/csv; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const typeOfRecord = new Set(["income", "expense"]);
const requiredFields = ["record_type", "category_path", "amount", "currency", "occurred_on"];
const importFields = new Set([...requiredFields, "description", "source", "source_account", "source_id", "conversion"]);
const validDate = (value) => /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value).toJSON?.()?.slice(0, 10) === value;
const identityKey = ({ source, source_account, source_id }) => JSON.stringify([source, source_account, source_id]);
const folded = (name) => name.toLowerCase();
const recordValues = (records) => records instanceof Map ? records.values() : records;

function getFormat(format) {
  if (!Object.hasOwn(formats, format)) throw new Error("Choose CSV, TSV or XLSX.");
  return formats[format];
}

function spreadsheetEscape(value) {
  const escaped = value.replace(/\\/g, "\\\\").replace(/\r/g, "\\r");
  return /^(?:'|[\s\p{Cc}\uFEFF]*[=+\-@])/u.test(escaped) ? "'" + escaped : escaped;
}

function spreadsheetUnescape(value) {
  return value.replace(/^'/, "").replace(/\\([\\r])/g, (_, character) => character === "r" ? "\r" : "\\");
}

function categoryPath(categories, id) {
  const names = [];
  while (id != null) {
    const category = categories.get(id);
    if (!category || names.length >= 5) throw new Error("Invalid category path.");
    names.push(category.name);
    id = category.parent_id;
  }
  return names.reverse();
}

function recordIdentity(record, source, sourceAccount, identities) {
  return identities?.[record.id] ?? record.portable_identity ?? {
    source: String(source), source_account: String(sourceAccount), source_id: String(record.id),
  };
}

function portableRows(records, categories, source, sourceAccount, identities, delimited) {
  return [...recordValues(records)].map((record) => {
    const { source: namespace, source_account, source_id } = recordIdentity(record, source, sourceAccount, identities);
    const row = [namespace, source_account, source_id, record.record_type, JSON.stringify(categoryPath(categories, record.category.id)),
      record.amount, record.currency, record.occurred_on, record.description ?? "", JSON.stringify(record.conversion ?? null)];
    // XLSX uses string cells. Use the portable escape encoding when XML newline normalization would lose a carriage return.
    const escape = delimited || row.some((value) => value.includes("\r"));
    const encoding = escape ? "spreadsheet-safe-v1" : "plain";
    return [portableVersion, encoding, ...row.map((value) => escape ? spreadsheetEscape(value) : value)];
  });
}

async function exportFile({ format, records, categories, source, sourceAccount, identities }) {
  const contentType = getFormat(format);
  const filename = "openbudget-transactions." + format;
  const rows = [headers, ...portableRows(records, categories, source, sourceAccount, identities, format !== "xlsx")];
  if (format === "xlsx") {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet("Sheet1");
    for (const row of rows) {
      if (row.some((value) => [...value].length > 32767)) throw new Error("Spreadsheet cell exceeds Excel text limit.");
      sheet.addRow(row);
    }
    return { body: Buffer.from(await workbook.xlsx.writeBuffer()), contentType, filename };
  }
  const delimiter = format === "tsv" ? "\t" : ",";
  const body = Buffer.from(rows.map((row) => row.map((value) => '"' + value.replaceAll('"', '""') + '"').join(delimiter)).join("\r\n") + "\r\n");
  return { body, contentType, filename };
}

function checkedWorkbook(bytes) {
  return new Promise((resolve, reject) => {
    fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err) { reject(err); return; }
      let bytesRead = 0;
      const maxExpandedBytes = 64 * 1024 * 1024;
      const fail = (error) => { zip.close(); reject(error); };
      zip.on("error", fail);
      zip.on("end", resolve);
      zip.on("entry", (entry) => {
        if (entry.uncompressedSize > maxExpandedBytes - bytesRead) {
          fail(new Error("Expanded workbook exceeds the size limit."));
          return;
        }
        if (entry.fileName.endsWith("/")) { zip.readEntry(); return; }
        zip.openReadStream(entry, (readError, stream) => {
          if (readError) { fail(readError); return; }
          stream.on("data", (chunk) => {
            bytesRead += chunk.length;
            if (bytesRead > maxExpandedBytes) {
              stream.destroy(new Error("Expanded workbook exceeds the size limit."));
            }
          });
          stream.once("error", fail);
          stream.once("end", () => zip.readEntry());
        });
      });
      if (zip.entryCount > 256) { fail(new Error("Workbook contains too many archive entries.")); return; }
      zip.readEntry();
    });
  });
}

function addRow(table, number, values) {
  if (values.length > 256) throw new Error(`Too many columns at row ${number}.`);
  if (values.every((value) => !value.trim())) return;
  if (!table.columns.length) { table.columns = values; return; }
  if (table.rows.length >= 10_000) throw new Error("The file contains more than 10,000 data rows.");
  table.rows.push({ number, values });
}

function workbookValue(value) {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "boolean") return String(value);
  if (typeof value === "number" && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))) return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (Array.isArray(value.richText)) return value.richText.map(({ text }) => text).join("");
  if (value.formula || value.sharedFormula) throw new Error("Remove formulas before importing a workbook.");
  if (typeof value.text === "string" && value.hyperlink) return value.text;
  throw new Error("Use text for complex or high-precision spreadsheet cells.");
}

function decodePortable(table) {
  if (!table.columns.includes("schema_version")) return table;
  const indices = new Map(table.columns.map((name, index) => [name, index]));
  if (new Set(table.columns).size !== table.columns.length || headers.some((name) => !indices.has(name)) || indices.has("__openbudget_portable_error")) {
    throw new Error("Invalid portable file header.");
  }
  table.columns.push("__openbudget_portable_error");
  for (const row of table.rows) {
    const source = (key) => row.values[indices.get(key)] ?? "";
    const version = source("schema_version");
    const encoding = source("text_encoding");
    row.values.length = indices.size + 1;
    try {
      if (version !== portableVersion) throw new Error("Unsupported portable schema version.");
      if (encoding !== "plain" && encoding !== "spreadsheet-safe-v1") throw new Error("Unsupported portable text encoding.");
      if (encoding === "spreadsheet-safe-v1") {
        for (const field of headers.slice(2)) row.values[indices.get(field)] = spreadsheetUnescape(source(field));
      }
      const path = JSON.parse(source("category_path"));
      if (!Array.isArray(path) || !path.every((value) => typeof value === "string")) throw new Error("Invalid portable category path.");
      if (source("conversion")) JSON.parse(source("conversion"));
    } catch (error) {
      row.values[indices.size] = error.message;
    }
    row.values = Array.from(row.values, (value) => value ?? "");
  }
  return table;
}

async function readImportFile(format, body, sheetName = "") {
  getFormat(format);
  const bytes = Buffer.from(body ?? []);
  if (bytes.length > 10 * 1024 * 1024) throw Object.assign(new Error("The file exceeds 10 MiB."), { status: 413 });
  const table = { columns: [], rows: [] };
  if (format === "xlsx") {
    await checkedWorkbook(bytes);
    const workbook = new Workbook();
    await workbook.xlsx.load(bytes);
    const sheets = workbook.worksheets.map(({ name }) => name);
    if (sheets.length > 1 && !sheetName) {
      throw Object.assign(new Error("Select a worksheet before importing."), { sheets });
    }
    const sheet = workbook.getWorksheet(sheetName || sheets[0]);
    if (!sheet) throw new Error("Worksheet not found.");
    table.sheets = sheets;
    sheet.eachRow((row, number) => {
      if (row.cellCount > 256) throw new Error(`Too many columns at row ${number}.`);
      const values = Array.from({ length: row.cellCount }, (_, index) => workbookValue(row.getCell(index + 1).value));
      addRow(table, number, values);
    });
  } else {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    let number = 1;
    const parsed = parse(text, { delimiter: format === "tsv" ? "\t" : ",", raw: true, relax_column_count: true });
    for (const { record, raw } of parsed) {
      addRow(table, number, record);
      number += (raw.match(/\r\n|\r|\n/g) ?? []).length;
    }
  }
  if (!table.columns.length) throw new Error("The file has no header.");
  if (new Set(table.columns).size !== table.columns.length) throw new Error("The file contains duplicate column names.");
  return decodePortable(table);
}

function categoryForRow(categories, configuration, row) {
  const mapping = configuration.categories.filter((item) => item.record_type === row.record_type && item.source_path === row.category_path);
  if (mapping.length !== 1) throw new Error("Map the full category path.");
  const { target_id: target, create_path: path } = mapping[0];
  if (target != null) {
    if (categories.get(target)?.record_type !== row.record_type) throw new Error("Mapped category is unavailable or has a different type.");
    return { target_category_id: target };
  }
  if (!Array.isArray(path) || path.length < 1 || path.length > 5 || path.some((name) => typeof name !== "string" || !name || name !== name.trim() || [...name].length > 128)) {
    throw new Error("Select or create a valid category path.");
  }
  if (new Set(path.map(folded)).size !== path.length) throw new Error("Category names in a path must be unique.");
  let parent = null;
  for (const name of path) {
    const existing = [...categories.values()].find((item) => item.record_type === row.record_type && folded(item.name) === folded(name));
    if (existing && (parent === undefined || existing.parent_id !== parent)) throw new Error("This category name already exists in a different path.");
    parent = existing?.id;
  }
  return parent === undefined ? { create_path: path } : { target_category_id: parent };
}

function conversionForRow(row, metadata, main, manualRate, observations) {
  const input = { amount: row.amount, currency: row.currency, date: row.occurred_on, main, manualRate, observations };
  const conversion = resolveConversion(input);
  if (!metadata || manualRate) return conversion;
  const stored = JSON.parse(metadata);
  if (stored?.source_currency !== row.currency || stored.target_currency !== main || !stored.rate || !validDate(stored.effective_date)
      || !validDate(stored.requested_date) || (stored.status && stored.status !== "provisional")) return conversion;
  if (stored.source_amount !== conversion.source_amount || (main === row.currency && stored.rate !== "1")) return conversion;
  const recalculated = resolveConversion({ ...input, manualRate: stored.rate });
  if (recalculated.converted_amount !== stored.converted_amount) throw new Error("Conversion metadata does not match the original amount.");
  return { ...recalculated, requested_date: stored.requested_date, effective_date: stored.effective_date,
    ...(stored.status === "provisional" ? { source: "cached", status: "provisional" } : { source: "imported" }) };
}

function candidateKey(row, categoryKey) {
  return JSON.stringify([row.record_type, categoryKey, row.occurred_on, row.amount, row.currency, row.description?.trim() ?? ""]);
}

function previewImport(table, configuration, { records, categories, source, sourceAccount, identities, main, observations = [] }) {
  if (!configuration?.columns || !configuration.currencies || !Array.isArray(configuration.categories) || !configuration.decisions || !configuration.manual_rates
      || !requiredFields.every((field) => table.columns.includes(configuration.columns[field]))
      || Object.entries(configuration.columns).some(([field, column]) => !importFields.has(field) || !table.columns.includes(column))
      || new Set(Object.values(configuration.columns)).size !== Object.values(configuration.columns).length) {
    throw new Error("Map each required field to a different file column.");
  }
  if (Object.values(configuration.decisions).some((decision) => !["skip", "add"].includes(decision))) throw new Error("Invalid duplicate decision.");
  const indices = new Map(table.columns.map((name, index) => [name, index]));
  const known = new Set();
  const candidates = new Set();
  for (const record of recordValues(records)) {
    known.add(identityKey(recordIdentity(record, source, sourceAccount, identities)));
    known.add(identityKey({ source: String(source), source_account: String(sourceAccount), source_id: String(record.id) }));
    candidates.add(candidateKey(record, record.category.id));
  }
  const totals = { valid_count: 0, invalid_count: 0, candidate_count: 0, known_count: 0 };
  const planned = new Map();
  const rows = table.rows.map(({ number, values }) => {
    const column = (key) => values[indices.get(key)] ?? "";
    const value = (field) => column(configuration.columns[field]);
    const row = { number, status: "valid", record_type: value("record_type"), amount: value("amount"), occurred_on: value("occurred_on"),
      category_path: value("category_path"), currency: configuration.currencies[value("currency")] ?? "", description: value("description"),
      source: value("source"), source_account: value("source_account"), source_id: value("source_id") };
    try {
      if (column("__openbudget_portable_error")) throw new Error(column("__openbudget_portable_error"));
      if (!typeOfRecord.has(row.record_type)) throw new Error("Map a valid record type.");
      currencyPrecision(row.currency);
      if (!validDate(row.occurred_on)) throw new Error("Occurrence date must use YYYY-MM-DD.");
      if ([...row.description].length > 128) throw new Error("Description exceeds 128 characters.");
      if (!row.source_id) row.source = row.source_account = "";
      else if (!row.source || !row.source_account || [row.source, row.source_account, row.source_id].some((part) => part.length > 256)) {
        throw new Error("Source identifiers must all be present and at most 256 characters.");
      }
      Object.assign(row, categoryForRow(categories, configuration, row));
      row.conversion = conversionForRow(row, value("conversion"), main, configuration.manual_rates[number] || undefined, observations);
      row.amount = row.conversion.source_amount;
      const identity = row.source_id ? identityKey(row) : undefined;
      const categoryKey = row.target_category_id ?? JSON.stringify(row.create_path.map(folded));
      const candidate = candidateKey(row, categoryKey);
      if (identity && known.has(identity)) {
        row.status = "known";
        row.message = "Known source identifier; this row will be skipped.";
      } else if (candidates.has(candidate)) {
        row.status = "candidate";
        row.message = "Choose whether to skip or add this possible duplicate.";
      }
      if (row.status !== "known" && configuration.decisions[number] !== "skip" && row.create_path) {
        const path = row.create_path.map(folded);
        const prefixes = path.map((name, index) => [JSON.stringify([row.record_type, name]), JSON.stringify(path.slice(0, index))]);
        if (prefixes.some(([key, parent]) => planned.has(key) && planned.get(key) !== parent)) throw new Error("Category name is proposed in two different paths.");
        for (const [key, parent] of prefixes) planned.set(key, parent);
      }
      if (row.status !== "known" && configuration.decisions[number] !== "skip") {
        if (identity) known.add(identity);
        candidates.add(candidate);
      }
    } catch (error) {
      row.status = "invalid";
      row.message = error.message;
    }
    totals[row.status + "_count"]++;
    if (row.status === "candidate") totals.valid_count++;
    return row;
  });
  return { rows, ...totals };
}

module.exports = { exportFile, previewImport, readImportFile };
