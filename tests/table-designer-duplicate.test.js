const assert = require("node:assert/strict");
const test = require("node:test");
const Database = require("better-sqlite3");
const { TableDesignerService } = require("../server/services/sqlite/tableDesignerService");

function fixture(t) {
  const db = new Database(":memory:");
  t.after(() => db.close());
  const designer = new TableDesignerService({
    connectionManager: { assertWritable() {}, getActiveDatabase: () => db },
  });
  const save = (importRows, overrides = {}) => designer.saveDraft({
    draft: {
      mode: "create",
      tableName: "copy",
      columns: [{ name: "value", type: "BLOB", importedValueIndex: 0 }],
      importFormat: "duplicate",
      fillImportedRows: true,
      importSourceRowCount: importRows.length,
      importSourceColumnCount: 1,
      importRows,
      ...overrides,
    },
  });
  const assertNoCopy = () => {
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'copy'").get(), undefined);
  };
  return { db, save, assertNoCopy };
}

function blob(buffer) {
  return { __type: "blob", encoding: "base64", sizeBytes: buffer.length, data: buffer.toString("base64") };
}

test("duplicate keeps mixed SQLite storage classes, int64 boundaries, complete BLOBs and exact text", t => {
  const { db, save } = fixture(t);
  const bytes = Buffer.from(Array.from({ length: 65537 }, (_, i) => i % 256));
  const text = "  O'Brien,\t01\r\nnext line  ";
  const result = save([
    [null], [""], ["  "], ["NULL"], ["001"], [text],
    [42], [1.25], [{ __type: "real", value: 42 }],
    [{ __type: "integer", value: "-9223372036854775808" }],
    [{ __type: "integer", value: "9223372036854775807" }],
    [blob(bytes)], [blob(Buffer.alloc(0))],
  ]);
  assert.equal(result.savedTableName, "copy");
  assert.deepEqual(db.prepare("SELECT typeof(value), value FROM copy ORDER BY rowid").raw().safeIntegers().all(), [
    ["null", null], ["text", ""], ["text", "  "], ["text", "NULL"], ["text", "001"], ["text", text],
    ["integer", 42n], ["real", 1.25], ["real", 42],
    ["integer", -9223372036854775808n], ["integer", 9223372036854775807n],
    ["blob", bytes], ["blob", Buffer.alloc(0)],
  ]);
});

test("duplicate maps renamed and reordered columns by source position, allowing gaps and new defaults", t => {
  const { db, save } = fixture(t);
  const label = '  renamed "label"  ';
  save([[12, "removed", "  kept ", 1.25, "deleted"], [15, "removed", "", { __type: "real", value: 2 }, null]], {
    importSourceColumnCount: 5,
    columns: [
      { name: label, type: "TEXT", importedValueIndex: 2 },
      { name: "gone", type: "TEXT", deleted: true, importedValueIndex: 4 },
      { name: "key", type: "INTEGER", primaryKey: true, importedValueIndex: 0 },
      { name: "ratio", type: "REAL", importedValueIndex: 3 },
      { name: "added", type: "TEXT", isNew: true, defaultValue: "'new'" },
    ],
  });
  assert.deepEqual(db.prepare("SELECT * FROM copy ORDER BY key").all(), [
    { [label]: "  kept ", key: 12, ratio: 1.25, added: "new" },
    { [label]: "", key: 15, ratio: 2, added: "new" },
  ]);
  assert.deepEqual(db.prepare("SELECT typeof(ratio) FROM copy").pluck().all(), ["real", "real"]);
});

test("duplicate inserts and counts accept quotes and punctuation in table and column names", t => {
  const { db, save } = fixture(t);
  const tableName = 'review "notes".2026';
  const name = 'line "number"';
  save([["001"], [null]], {
    tableName,
    columns: [{ name, type: "TEXT", importedValueIndex: 0 }],
  });
  assert.deepEqual(db.prepare('SELECT * FROM main."review ""notes"".2026" ORDER BY rowid').all(),
    [{ [name]: "001" }, { [name]: null }]);
});

test("a zero-row result or explicit Fill off creates only the requested schema", t => {
  const { db, save } = fixture(t);
  save([]);
  save([[1], [2]], { tableName: "empty", fillImportedRows: false, columns: [{ name: "new", type: "TEXT" }] });
  save([], { tableName: "omitted", fillImportedRows: false, importSourceRowCount: 2 });
  for (const table of ["copy", "empty", "omitted"]) {
    assert.equal(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), 0);
  }
});

test("duplicate rejects inconsistent counts, incomplete rows and invalid source mappings", t => {
  const { save, assertNoCopy } = fixture(t);
  for (const overrides of [
    ...[undefined, -1, "1", 1.5, 0, 2].map(importSourceRowCount => ({ importSourceRowCount })),
    ...[undefined, -1, "1", 1.5, 0, 2].map(importSourceColumnCount => ({ importSourceColumnCount })),
    { fillImportedRows: undefined }, { importRows: undefined, importedCsvRows: [[1]] },
    { columns: [null] },
    { importRows: [{}] }, { importRows: [[]] }, { importRows: [[1, 2]] },
    { importRows: [[1, 2], [3]], importSourceColumnCount: 2, importSourceRowCount: 2 },
    ...[undefined, null, false, "0", -1, 1, 0.5].map(importedValueIndex => ({
      columns: [{ name: "a", type: "BLOB", importedValueIndex }],
    })),
    { columns: [{ name: "a", importedValueIndex: 0 }, { name: "b", importedValueIndex: 0 }] },
    { columns: [{ name: "a", isNew: true }] },
  ]) {
    assert.throws(() => save([[1]], overrides), { code: "VALIDATION_ERROR" });
    assertNoCopy();
  }
});

test("duplicate rejects malformed typed values and incomplete or non-canonical BLOBs", t => {
  const { save, assertNoCopy } = fixture(t);
  const encoded = blob(Buffer.from([0, 1, 255]));
  for (const invalid of [
    undefined, false, NaN, Infinity, [], {}, { __type: "real", value: "1" },
    { __type: "real", value: Infinity }, { __type: "integer", value: 42 },
    ...["1.5", "1e2", " 5", "-9223372036854775809", "9223372036854775808"]
      .map(value => ({ __type: "integer", value })),
    { __type: "blob", sizeBytes: 123, hexPreview: "01" },
    { ...encoded, encoding: "hex" }, { ...encoded, sizeBytes: 2 }, { ...encoded, data: "AAE=" },
    { ...encoded, sizeBytes: 1, data: "AB==" }, { ...encoded, data: "!!!!" },
  ]) {
    assert.throws(() => save([[1], [invalid]]), /row 2, column 1/i);
    assertNoCopy();
  }
});

test("affinity conversions and late constraint failures roll back every row and the new table", t => {
  const { db, save, assertNoCopy } = fixture(t);
  db.exec("BEGIN; CREATE TABLE existing (id INTEGER); INSERT INTO existing VALUES (1)");
  for (const [type, second, error] of [
    ["INTEGER", "001", /value.*row 2/i],
    ["INTEGER", { __type: "real", value: 2 }, /value.*row 2/i],
    ["INTEGER UNIQUE ON CONFLICT IGNORE", 1, /UNIQUE/i],
    ["INTEGER UNIQUE ON CONFLICT REPLACE", 1, /UNIQUE/i],
  ]) {
    assert.throws(() => save([[1], [second]], {
      columns: [{ name: "value", type, importedValueIndex: 0 }],
    }), error);
    assertNoCopy();
    assert.equal(db.inTransaction, true);
    assert.deepEqual(db.prepare("SELECT * FROM existing").all(), [{ id: 1 }]);
  }
  db.exec("COMMIT");
});
