const assert = require("node:assert/strict");
const test = require("node:test");
const Database = require("better-sqlite3");
const { DataBrowserService, getTableData } = require("../server/services/sqlite/dataBrowserService");

function fixture(t, schema, setup) {
  const db = new Database(":memory:");
  t.after(() => db.close());
  setup?.(db);
  db.exec(schema);
  db.pragma("query_only = ON");
  return db;
}

test("Sheets rejects a colliding default even when the table specifies ON CONFLICT REPLACE", t => {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE notes (id INTEGER PRIMARY KEY, code TEXT DEFAULT 'x' UNIQUE ON CONFLICT REPLACE, body TEXT);
    INSERT INTO notes (body) VALUES ('Keep this');
  `);
  const service = new DataBrowserService({
    connectionManager: { getActiveDatabase: () => db, assertWritable() {} },
  });
  assert.throws(() => service.insertTableRow("notes"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
  assert.deepEqual(db.prepare("SELECT * FROM notes").all(), [{ id: 1, code: "x", body: "Keep this" }]);
});

test("Sheets reports required columns on normal and streaming pages without evaluating defaults", async t => {
  const marker = t.mock.fn(() => "marker");
  const db = fixture(t, `
    CREATE TABLE incomplete (
      id INTEGER PRIMARY KEY,
      "first name" TEXT NOT NULL,
      code TEXT NOT NULL DEFAULT NULL,
      score INTEGER NOT NULL DEFAULT ((null)),
      memo TEXT DEFAULT NULL
    );
    CREATE TABLE ready (
      label TEXT NOT NULL DEFAULT '',
      literal TEXT NOT NULL DEFAULT 'NULL',
      score INTEGER NOT NULL DEFAULT 0,
      stamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      marker TEXT NOT NULL DEFAULT (make_marker()),
      computed TEXT AS (upper(label)) STORED NOT NULL
    );
  `, database => database.function("make_marker", marker));
  const reason = getTableData(db, "incomplete").defaultInsertBlockedReason;
  assert.match(reason, /"first name"/);
  assert.match(reason, /"code"/);
  assert.match(reason, /"score"/);
  assert.doesNotMatch(reason, /"memo"|"id"/);
  let streamed;
  await getTableData(db, "incomplete", {}, page => { streamed = page.defaultInsertBlockedReason; });
  assert.equal(streamed, reason);
  assert.equal(getTableData(db, "ready").defaultInsertBlockedReason, null);
  assert.equal(marker.mock.callCount(), 0);
});

test("only real rowid aliases can omit their primary key without a default", t => {
  const db = fixture(t, `
    CREATE TABLE plain (id INTEGER PRIMARY KEY NOT NULL, label TEXT UNIQUE);
    CREATE TABLE strict_id (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT) STRICT;
    CREATE TABLE table_desc (id INTEGER NOT NULL, PRIMARY KEY (id DESC));
    CREATE TABLE inline_desc (id INTEGER PRIMARY KEY DESC);
    CREATE TABLE int_id (id INT PRIMARY KEY) STRICT;
    CREATE TABLE no_rowid (id INTEGER PRIMARY KEY) WITHOUT ROWID;
    CREATE TABLE nullable (id TEXT PRIMARY KEY DEFAULT NULL);
    CREATE TABLE composite (region TEXT DEFAULT 'EU', id INTEGER, PRIMARY KEY (region, id));
    CREATE TABLE supplied (id TEXT PRIMARY KEY DEFAULT (hex(randomblob(8)))) WITHOUT ROWID;
  `);
  for (const name of ["plain", "strict_id", "table_desc", "supplied"]) {
    assert.equal(getTableData(db, name).defaultInsertBlockedReason, null, name);
  }
  for (const name of ["inline_desc", "int_id", "no_rowid", "nullable", "composite"]) {
    const reason = getTableData(db, name).defaultInsertBlockedReason;
    assert.match(reason, /"id"/, name);
    assert.doesNotMatch(reason, /"region"/);
  }
});

test("Sheets requires an unambiguous returned identity and excludes virtual and shadow tables", t => {
  const db = fixture(t, `
    CREATE TABLE masked (RoWiD TEXT DEFAULT 'label');
    CREATE TABLE collision (__rowid__ TEXT);
    CREATE TABLE other_alias (_rowid_ TEXT, oid TEXT);
    CREATE TABLE explicit_key (rowid TEXT, id INTEGER PRIMARY KEY);
    CREATE VIRTUAL TABLE docs USING fts5(body);
  `);
  assert.match(getTableData(db, "masked").defaultInsertBlockedReason, /RoWiD/);
  assert.match(getTableData(db, "collision").defaultInsertBlockedReason, /__rowid__/);
  assert.equal(getTableData(db, "other_alias").defaultInsertBlockedReason, null);
  assert.equal(getTableData(db, "explicit_key").defaultInsertBlockedReason, null);
  assert.match(getTableData(db, "docs").defaultInsertBlockedReason, /virtual/i);
  assert.match(getTableData(db, "docs_data").defaultInsertBlockedReason, /shadow/i);
});
