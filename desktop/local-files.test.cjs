"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Workbook } = require("exceljs");
const { exportFile, readImportFile, previewImport } = require("./local-files.cjs");
const { resolveConversion } = require("./local-budget.cjs");

const categories = new Map([
  [1, { id: 1, parent_id: null, name: "Еда / напитки", record_type: "expense" }],
  [2, { id: 2, parent_id: 1, name: "Кафе", record_type: "expense" }],
]);
const record = { id: 19, category: { id: 2 }, record_type: "expense", amount: "3000000000000000000.23", currency: "EUR",
  occurred_on: "2026-11-18", description: "\t=HYPERLINK(\"https://example.test\")\\test\r\nЕда" };
record.conversion = resolveConversion({ amount: record.amount, currency: record.currency, date: record.occurred_on, main: "USD", manualRate: "1.125" });
const source = "device-a";
const sourceAccount = "workspace-a";
const context = { records: [], categories, source, sourceAccount, main: "USD" };
const fields = ["record_type", "category_path", "occurred_on", "amount", "currency", "description", "source", "source_account", "source_id", "conversion"];
const importConfig = {
  columns: Object.fromEntries(fields.map((field) => [field, field])),
  currencies: { EUR: "EUR" }, decisions: {}, manual_rates: {},
  categories: [{ record_type: "expense", source_path: '["Еда / напитки","Кафе"]', target_id: 2, create_path: [] }],
};

test("portable CSV, TSV and XLSX preserve exact amounts, Unicode and formula-like text across offline round trips", async () => {
  for (const format of ["csv", "tsv", "xlsx"]) {
    const output = await exportFile({ format, records: new Map([[record.id, record]]), categories, source, sourceAccount });
    assert.equal(output.filename, "openbudget-transactions." + format);
    if (format === "xlsx") {
      const workbook = new Workbook();
      await workbook.xlsx.load(output.body);
      assert.equal(workbook.worksheets[0].getCell("K2").type, 3, "unsafe text must be stored as an Excel string");
    } else {
      assert.match(output.body.toString(), /"'\t=HYPERLINK/, "formula-like strings are escaped in delimited files");
    }
    const table = await readImportFile(format, output.body);
    const result = previewImport(table, importConfig, context);
    assert.equal(result.valid_count, 1, JSON.stringify(result.rows));
    const [row] = result.rows;
    assert.equal(row.number, 2);
    assert.equal(row.description, record.description);
    assert.equal(row.amount, "3000000000000000000.23");
    assert.equal(row.conversion.converted_amount, "3375000000000000000.26");
    assert.equal(row.target_category_id, 2);
    assert.equal(row.source_id, "19");
    assert.equal(previewImport(table, importConfig, { ...context, records: [record] }).rows[0].status, "known");
  }
});

test("repeated business fields with distinct source IDs require an explicit duplicate decision", async () => {
  const output = await exportFile({ format: "csv", records: [{ ...record, id: 20 }], categories, source, sourceAccount });
  const table = await readImportFile("csv", output.body);
  const result = previewImport(table, importConfig, { ...context, records: [record] });
  assert.equal(result.candidate_count, 1);
  assert.equal(result.valid_count, 1);
  assert.equal(result.rows[0].status, "candidate");
  assert.equal(result.rows[0].source_id, "20");
});

test("offline workbook parsing requests a sheet choice and rejects formulas", async () => {
  const workbook = new Workbook();
  workbook.addWorksheet("Expenses").addRow(["Description"]);
  const second = workbook.addWorksheet("Income");
  second.addRow(["Description"]);
  second.addRow([{ formula: "1+1", result: 2 }]);
  const bytes = await workbook.xlsx.writeBuffer();
  await assert.rejects(readImportFile("xlsx", bytes), ({ sheets }) => sheets.join(",") === "Expenses,Income");
  assert.deepEqual((await readImportFile("xlsx", bytes, "Expenses")).columns, ["Description"]);
  await assert.rejects(readImportFile("xlsx", bytes, "Income"), /Remove formulas/);
});

test("delimited import reports physical row numbers after quoted multiline rows and rejects too-large files", async () => {
  const table = await readImportFile("csv", Buffer.from('description,currency\r\n"line one\r\nline two",EUR\r\nthird,USD\r\n'));
  assert.deepEqual(table.rows.map(({ number }) => number), [2, 4]);
  await assert.rejects(readImportFile("csv", Buffer.alloc(10 * 1024 * 1024 + 1)), ({ status }) => status === 413);
});
