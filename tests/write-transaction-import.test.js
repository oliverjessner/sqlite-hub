const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const Database = require("better-sqlite3");
const { createRuntime } = require("../server/bootstrap/createRuntime");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-import-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  t.after(async () => {
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { connectionManager, appStateStore, importService } = runtime.services;
  const connection = connectionManager.createConnection({ filePath: path.join(root, "first.db") });
  const db = connectionManager.getActiveDatabase();
  db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT)");
  const sqlFilePath = path.join(root, "import.sql");
  const load = (sql, options = {}) => {
    fs.writeFileSync(sqlFilePath, sql);
    return importService.importSql({ sqlFilePath, ...options });
  };
  return { root, connection, connectionManager, appStateStore, db, load };
}

test("a whole SQL dump rolls back across transaction blocks, triggers, comments and late row errors", (t) => {
  const { db, load } = fixture(t);
  for (const sql of [
    "-- BEGIN TRANSACTION;\n INSERT INTO items VALUES(1, 'COMMIT'); INSERT INTO missing VALUES(2)",
    "BEGIN; INSERT INTO items(id) VALUES(1); COMMIT; BEGIN; INSERT INTO items(id) VALUES(1); END;",
    "CREATE TRIGGER tr AFTER INSERT ON items BEGIN SELECT 1; END; INSERT INTO items(id) VALUES(1),(1)",
    "INSERT INTO items(id) VALUES(1); SELECT 1 UNION ALL SELECT abs(-9223372036854775808)",
    "BEGIN; INSERT INTO items(id) VALUES(1); /* comment */",
    "INSERT INTO items(id) VALUES(1); /* leading */ COMMIT",
    "INSERT INTO items(id) VALUES(1); SAVEPOINT s; INSERT OR ROLLBACK INTO items(id) VALUES(1)",
    "PRAGMA foreign_keys=OFF; BEGIN; INSERT INTO items(id) VALUES(1); INVALID; END;",
  ]) {
    assert.throws(() => load(sql), /no such table|UNIQUE|overflow|Unclosed|Unmatched|syntax error/);
    assert.equal(db.inTransaction, false);
    assert.equal(db.prepare("SELECT count(*) FROM items").pluck().get(), 0);
    assert.equal(db.prepare("SELECT count(*) FROM sqlite_schema WHERE name='tr'").pluck().get(), 0);
    assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
  }
  db.exec("BEGIN; INSERT INTO items(id) VALUES(9)");
  assert.throws(() => load("INSERT INTO items(id) VALUES(2); SELECT * FROM absent"), /no such table/);
  assert.equal(db.inTransaction, true);
  assert.deepEqual(db.prepare("SELECT id FROM items").pluck().all(), [9]);
  db.exec("ROLLBACK");
});

test("dumps preserve SQLite rollback and savepoint intent and restore connection settings", (t) => {
  const { db, load } = fixture(t);
  const result = load(`PRAGMA foreign_keys=OFF;
    BEGIN TRANSACTION;
    CREATE TABLE child (pid REFERENCES parent(id));
    INSERT INTO child VALUES(1);
    CREATE TABLE parent(id INTEGER PRIMARY KEY);
    INSERT INTO parent VALUES(1);
    COMMIT;
    BEGIN; INSERT INTO items(id) VALUES(1);
    SAVEPOINT sqlite_hub_import_block; INSERT INTO items(id) VALUES(2);
    ROLLBACK;
    BEGIN; INSERT INTO items(id) VALUES(3);
    SAVEPOINT s; INSERT INTO items(id) VALUES(4); ROLLBACK /* test */ TO s; RELEASE s;
    END;`);
  assert.equal(result.statementCount, 19);
  assert.deepEqual(db.prepare("SELECT id FROM items").pluck().all(), [3]);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
  assert.equal(db.inTransaction, false);
});

test("failed imports preserve the active handle and registry and clean up only a new target", (t) => {
  const { root, connection, connectionManager, appStateStore, db, load } = fixture(t);
  const targetPath = path.join(root, "new.db");
  const sql = "CREATE TABLE partial(x); INSERT INTO missing VALUES(1)";
  assert.throws(() => load(sql, { createNew: true, targetPath }), /no such table/);
  assert.equal(fs.existsSync(targetPath), false);
  assert.deepEqual(appStateStore.getRecentConnections().map(item => item.id), [connection.id]);

  const other = connectionManager.createConnection({ filePath: targetPath, makeActive: false });
  assert.throws(() => load(sql, { targetConnectionId: other.id }), /no such table/);
  assert.throws(() => load(sql, { targetPath, createNew: true }), /already exists/);
  assert.equal(connectionManager.getActiveDatabase(), db);
  assert.equal(appStateStore.getActiveConnectionId(), connection.id);
  const check = new Database(targetPath, { readonly: true });
  try {
    assert.equal(check.prepare("SELECT count(*) FROM sqlite_schema WHERE name='partial'").pluck().get(), 0);
  } finally {
    check.close();
  }
  connectionManager.updateRecentConnection(other.id, { filePath: targetPath, readOnly: true });
  assert.throws(() => load("CREATE TABLE denied(x)", { targetPath }), { code: "SQLITE_READONLY" });
  assert.equal(connectionManager.getActiveDatabase(), db);

  const created = load("CREATE TABLE ready(x); INSERT INTO ready VALUES(42)", {
    createNew: true, targetPath: path.join(root, "ready.sqlite"),
  });
  assert.equal(created.importedInto.id, appStateStore.getActiveConnectionId());
  assert.equal(connectionManager.getActiveDatabase().prepare("SELECT x FROM ready").pluck().get(), 42);
});

test("a rejected connection registration removes the newly imported file and preserves the original handle", (t) => {
  const { root, connectionManager, appStateStore, db, load } = fixture(t);
  const targetPath = path.join(root, "unregistered.db");
  const existing = connectionManager.createConnection({ filePath: path.join(root, "existing.db"), makeActive: false });
  appStateStore.db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON recent_connections
    BEGIN SELECT RAISE(FAIL, 'refuse connection'); END`);
  assert.throws(() => load("CREATE TABLE example(id)", { createNew: true, targetPath }), /refuse connection/);
  assert.equal(fs.existsSync(targetPath), false);
  assert.equal(connectionManager.getActiveDatabase(), db);

  const result = load("CREATE TABLE example(id)", { targetConnectionId: existing.id });
  assert.equal(result.importedInto.isActive, false);
  assert.equal(result.importedInto.id, existing.id);
  assert.match(result.warnings[0], /Do not repeat/);
  assert.equal(connectionManager.getActiveDatabase(), db);
  const check = new Database(existing.path, { readonly: true });
  try {
    assert.equal(check.prepare("SELECT count(*) FROM sqlite_schema WHERE name='example'").pluck().get(), 1);
  } finally {
    check.close();
  }
});

test("a rejected tag assignment keeps the live connection and its open transaction", (t) => {
  const { connection, connectionManager, appStateStore, db } = fixture(t);
  appStateStore.db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON connection_tags
    BEGIN SELECT RAISE(FAIL, 'refuse tag'); END`);
  db.exec("BEGIN; INSERT INTO items(id) VALUES(1)");
  assert.throws(() => connectionManager.updateRecentConnection(connection.id, {
    filePath: connection.path, label: "Renamed", tags: ["new"],
  }), /refuse tag/);
  assert.equal(db.inTransaction, true);
  assert.equal(connectionManager.getActiveDatabase(), db);
  assert.equal(connectionManager.getActiveConnection().label, connection.label);
  assert.equal(appStateStore.getRecentConnection(connection.id).label, connection.label);
  db.exec("ROLLBACK");
});

test("a second reader blocking COMMIT leaves no imported rows or dangling writer lock", (t) => {
  const { connection, db, load } = fixture(t);
  db.pragma("journal_mode = DELETE");
  db.pragma("busy_timeout = 0");
  const reader = new Database(connection.path, { fileMustExist: true, timeout: 0 });
  try {
    reader.exec("BEGIN; SELECT * FROM items");
    const sql = "INSERT INTO items(id) VALUES(1); INSERT INTO items(id) VALUES(2)";
    assert.throws(() => load(sql), { code: "SQLITE_BUSY", statusCode: 423 });
    assert.equal(db.inTransaction, false);
    reader.exec("ROLLBACK; BEGIN IMMEDIATE; ROLLBACK");
    assert.equal(reader.prepare("SELECT count(*) FROM items").pluck().get(), 0);
    load(sql);
    assert.equal(reader.prepare("SELECT count(*) FROM items").pluck().get(), 2);
  } finally {
    reader.close();
  }
});
