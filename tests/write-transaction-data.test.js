const assert = require("node:assert/strict");
const test = require("node:test");
const Database = require("better-sqlite3");
const { DataBrowserService } = require("../server/services/sqlite/dataBrowserService");
const { TableDesignerService } = require("../server/services/sqlite/tableDesignerService");

function createServices(t) {
  const db = new Database(":memory:");
  t.after(() => db.close());
  const connectionManager = { assertWritable() {}, getActiveDatabase: () => db };
  return {
    db,
    data: new DataBrowserService({ connectionManager }),
    designer: new TableDesignerService({ connectionManager }),
  };
}

test("row previews and writes distinguish SQL NULL, empty text and literal NULL", (t) => {
  const { db, data } = createServices(t);
  db.exec(`
    CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT, quantity INTEGER);
    INSERT INTO items VALUES (1, NULL, 42);
  `);
  const identity = data.getTableData("items").rows[0].__identity;
  const read = db.prepare("SELECT label, typeof(label) AS kind FROM items WHERE id = 1");

  let oldValue = null;
  for (const newValue of ["NULL", null, "", "NULL", "", null]) {
    // The form also submits unchanged numbers as text.
    const payload = { identity, values: { label: newValue, quantity: "42" } };
    const preview = data.previewTableRowUpdate("items", payload);
    assert.deepEqual(preview.changes, [{ column: "label", oldValue, newValue }]);
    assert.deepEqual(preview.params, [{ index: 1, value: newValue }, { index: 2, value: "1" }]);
    assert.equal(read.get().label, oldValue);

    const { row } = data.updateTableRow("items", payload);
    assert.equal(row.label, newValue);
    assert.deepEqual(read.get(), { label: newValue, kind: newValue === null ? "null" : "text" });
    assert.throws(() => data.previewTableRowUpdate("items", payload), /No row values changed/);
    oldValue = newValue;
  }
});

test("a failed row reload rolls back the update and its trigger effects", (t) => {
  const { db, data } = createServices(t);
  db.exec(`
    CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT);
    INSERT INTO items VALUES (1, 'original');
    CREATE TABLE audit (label TEXT);
    CREATE TRIGGER move_item AFTER UPDATE ON items BEGIN
      INSERT INTO audit VALUES (NEW.label);
      DELETE FROM items WHERE id = NEW.id;
    END;
  `);

  const identity = data.getTableData("items").rows[0].__identity;
  assert.throws(
    () => data.updateTableRow("items", { identity, values: { label: "changed" } }),
    { code: "NOT_FOUND" }
  );
  assert.equal(db.inTransaction, false);
  assert.deepEqual(db.prepare("SELECT * FROM items").all(), [{ id: 1, label: "original" }]);
  assert.deepEqual(db.prepare("SELECT * FROM audit").all(), []);
});

test("ignored row writes roll back trigger effects without closing the caller's transaction", (t) => {
  const { db, data } = createServices(t);
  db.exec(`
    CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT);
    INSERT INTO items VALUES (1, 'original');
    CREATE TABLE audit (event TEXT);
  `);
  for (const event of ["INSERT", "UPDATE", "DELETE"]) {
    db.exec(`
      CREATE TRIGGER ignore_${event} BEFORE ${event} ON items BEGIN
        INSERT INTO audit VALUES ('${event}');
        SELECT RAISE(IGNORE);
      END;
    `);
  }
  const identity = data.getTableData("items").rows[0].__identity;
  db.exec("BEGIN; INSERT INTO audit VALUES ('caller');");
  assert.throws(() => data.insertTableRow("items"), { code: "VALIDATION_ERROR" });
  assert.throws(
    () => data.updateTableRow("items", { identity, values: { label: "changed" } }),
    { code: "VALIDATION_ERROR" }
  );
  assert.throws(() => data.deleteTableRow("items", { identity }), { code: "NOT_FOUND" });
  assert.equal(db.inTransaction, true);
  db.exec("COMMIT");
  assert.deepEqual(db.prepare("SELECT * FROM audit").all(), [{ event: "caller" }]);
});

test("a nullable primary key cannot update or delete several rows with one identity", (t) => {
  const { db, data } = createServices(t);
  db.exec(`
    CREATE TABLE items (id TEXT PRIMARY KEY, label TEXT);
    INSERT INTO items VALUES (NULL, 'first'), (NULL, 'second');
  `);
  const identity = data.getTableData("items").rows[0].__identity;
  assert.throws(
    () => data.updateTableRow("items", { identity, values: { label: "changed" } }),
    /exactly one row/
  );
  assert.throws(() => data.deleteTableRow("items", { identity }), /exactly one row/);
  const labels = db.prepare("SELECT label FROM items ORDER BY rowid").pluck().all();
  assert.deepEqual(labels, ["first", "second"]);
});

test("synthetic batches roll back earlier rows when SQLite silently ignores a duplicate", (t) => {
  const { db, data } = createServices(t);
  db.exec("CREATE TABLE items (label TEXT DEFAULT 'fixed' UNIQUE ON CONFLICT IGNORE);");
  for (const generator of ["skip", "static"]) {
    const mappings = [{ columnName: "label", generator, options: { value: "same" } }];
    assert.throws(() => data.insertSyntheticRows("items", { rowCount: 2, mappings }), /row 2/i);
    assert.deepEqual(db.prepare("SELECT * FROM items").all(), []);
    assert.equal(db.inTransaction, false);
  }
});

test("table designer preserves quoted identifiers during creation, row import, rename and column addition", (t) => {
  const { db, designer } = createServices(t);
  const { draft } = designer.saveDraft({
    tableName: 'team "A"; notes',
    columns: [{ name: 'display "name"', type: "TEXT", importedValueIndex: 0 }],
    fillImportedRows: true,
    importRows: [["O'Brien"]],
  });
  designer.saveDraft({
    ...draft,
    tableName: 'team "B"; notes',
    columns: [...draft.columns, { name: 'extra "field"', type: "TEXT", isNew: true }],
  });
  assert.deepEqual(db.prepare('SELECT * FROM "team ""B""; notes"').get(), {
    'display "name"': "O'Brien",
    'extra "field"': null,
  });
});

test("table designer rolls back creation when a row is silently skipped during import", (t) => {
  const { db, designer } = createServices(t);
  const draft = {
    tableName: "items",
    columns: [{ name: "value", type: "TEXT UNIQUE ON CONFLICT IGNORE", importedValueIndex: 0 }],
    fillImportedRows: true,
    importRows: [["same"], ["same"]],
  };
  assert.throws(() => designer.saveDraft({ draft }), /row 2/i);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all(), []);
});

test("table designer rolls back schema creation if reloading the saved draft fails", (t) => {
  const { db, designer } = createServices(t);
  // This real table shadows the table-valued PRAGMA used by schema introspection.
  const draft = { tableName: "pragma_table_info", columns: [{ name: "value", type: "TEXT" }] };
  assert.throws(() => designer.saveDraft({ draft }), /pragma_table_info.*not a function/i);
  assert.equal(db.inTransaction, false);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all(), []);
});

test("CHECK previews validate columns without writing even to the temporary schema", (t) => {
  const { db, designer } = createServices(t);
  const draft = { tableName: "items", columns: [{ name: "price", type: "INTEGER" }] };
  db.pragma("query_only = ON");
  assert.equal(designer.validateCheckExpression({ draft, expression: "price > 0" }).valid, true);
  assert.throws(
    () => designer.validateCheckExpression({ draft, expression: "missing > 0" }),
    /no such column/i
  );
});
