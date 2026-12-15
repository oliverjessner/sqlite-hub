const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { assertReadOnlySql } = require("../server/services/databaseCommandService");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-readers-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  t.after(async () => {
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { connectionManager, exportService, sqlExecutor, databaseCommandService } = runtime.services;
  const { id } = connectionManager.createConnection({ filePath: path.join(root, "notes.db") });
  const db = connectionManager.getActiveDatabase();
  db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO notes VALUES (1, 'kept')");
  const read = sql => sqlExecutor.execute(sql, { requireReader: true, persistHistory: false });
  return { db, id, exportService, sqlExecutor, databaseCommandService, read };
}

test("exports and reader-only SQL reject writes with RETURNING before any changes", async t => {
  const { db, exportService, read } = fixture(t);
  for (const sql of [
    "INSERT INTO notes VALUES (2, 'added') RETURNING id",
    "UPDATE notes SET title = 'changed' RETURNING *",
    "DELETE FROM notes RETURNING title",
    "WITH ids AS (SELECT id FROM notes) DELETE FROM notes WHERE id IN ids RETURNING id",
  ]) {
    await assert.rejects(exportService.exportQuery(sql, { format: "csv" }), /read-only/);
    await assert.rejects(read(`SELECT 1; ${sql}`), {
      code: "VALIDATION_ERROR", statementIndex: 2, statementCount: 2,
    });
    assert.deepEqual(db.prepare("SELECT * FROM notes").all(), [{ id: 1, title: "kept" }]);
  }
});

test("exports cannot commit, roll back or modify an editor's pending changes", async t => {
  const { db, sqlExecutor, exportService, read } = fixture(t);
  await sqlExecutor.execute("BEGIN; UPDATE notes SET title = 'pending'");
  for (const sql of ["COMMIT", "ROLLBACK", "DELETE FROM notes RETURNING id"]) {
    await assert.rejects(exportService.exportQuery(sql), /read-only/);
    assert.equal((await read("SELECT title FROM notes")).rows[0].title, "pending");
    assert.equal(db.prepare("SELECT title FROM notes").pluck().get(), "kept");
  }
  await sqlExecutor.execute("COMMIT");
  assert.equal(db.prepare("SELECT title FROM notes").pluck().get(), "pending");
});

test("read-only queries cannot change the editor connection, including during preparation", async t => {
  const { read, sqlExecutor } = fixture(t);
  const current = async sql => (await sqlExecutor.execute(sql)).rows;
  const settings = ["PRAGMA busy_timeout", "PRAGMA query_only", "PRAGMA journal_mode"];
  const before = await Promise.all(settings.map(current));
  for (const sql of [
    "PRAGMA busy_timeout(1)",
    'PRAGMA main."journal_mode" /* change */ = MEMORY',
    "PRAGMA query_only = ON",
    "EXPLAIN /* check */ QUERY PLAN PRAGMA query_only(ON)",
    "PRAGMA optimize",
    "PRAGMA wal_checkpoint",
  ]) {
    await assert.rejects(read(sql), /read-only/, sql);
  }
  assert.deepEqual(await Promise.all(settings.map(current)), before);
});

test("MCP validates PRAGMAs before preparation and still accepts metadata queries", t => {
  const { db, id, databaseCommandService } = fixture(t);
  const blocked = { code: "MCP_READONLY_SQL_REQUIRED" };
  assert.throws(() => assertReadOnlySql(db, "PRAGMA query_only = ON"), blocked);
  assert.equal(db.pragma("query_only", { simple: true }), 0);
  assert.throws(() => databaseCommandService.executeReadOnlyQuery(id, "PRAGMA busy_timeout = 1"), blocked);
  const query = databaseCommandService.executeReadOnlyQuery(id, "PRAGMA journal_mode; PRAGMA table_info(notes)");
  assert.equal(query.statementsValidated, 2);
  assert.deepEqual(query.result.rows.map(row => row.name), ["id", "title"]);
});

test("read-only queries preserve plans, metadata and CTEs while editor RETURNING still writes", async t => {
  const { db, read, sqlExecutor } = fixture(t);
  for (const sql of [
    "EXPLAIN UPDATE notes SET title = 'planned'",
    "EXPLAIN QUERY PLAN DELETE FROM notes WHERE id = 1",
    "PRAGMA /* metadata */ main.[journal_mode];",
    "PRAGMA table_info('notes')",
    "PRAGMA quick_check(1)",
    "WITH titles AS (SELECT title FROM notes) SELECT * FROM titles",
  ]) {
    assert.ok((await read(sql)).rows.length > 0, sql);
  }
  assert.equal(db.prepare("SELECT title FROM notes").pluck().get(), "kept");
  const result = await sqlExecutor.execute("UPDATE notes SET title = 'edited' RETURNING title");
  assert.equal(result.rows[0].title, "edited");
  assert.equal(db.prepare("SELECT title FROM notes").pluck().get(), "edited");
});
