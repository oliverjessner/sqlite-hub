const assert = require("node:assert/strict");
const test = require("node:test");
const Database = require("better-sqlite3");
const { withWriteTransaction } = require("../server/services/sqlite/writeTransaction");
const { SqlExecutor } = require("../server/services/sqlite/sqlExecutor");

function fixture(t) {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT UNIQUE)");
  const runs = [];
  const executor = new SqlExecutor({
    connectionManager: {
      getActiveDatabase: () => db,
      getActiveConnection: () => ({ id: "sample" }),
    },
    appStateStore: { recordQueryExecution: (entry) => runs.push(entry) },
  });
  const ids = () => db.prepare("SELECT id FROM items ORDER BY id").pluck().all();
  return { db, ids, runs, execute: (sql) => executor.execute(sql) };
}

test("write transactions reject async work and release only their own savepoint on failure", (t) => {
  const { db, ids } = fixture(t);
  assert.throws(() => withWriteTransaction(db, async () => db.exec("INSERT INTO items(id) VALUES(5)")), /synchronous/);
  const marker = new Error("validation failed");
  const result = withWriteTransaction(db, () => {
    db.exec("INSERT INTO items(id) VALUES(1)");
    assert.throws(() => withWriteTransaction(db, () => {
      db.exec("INSERT INTO items(id) VALUES(2)");
      throw marker;
    }), error => error === marker);
    assert.ok(db.inTransaction);
    return 42;
  });
  assert.equal(result, 42);
  assert.equal(db.inTransaction, false);
  assert.deepEqual(ids(), [1]);
});

test("SQL batches roll back DDL, RETURNING and trigger changes and record one failure", (t) => {
  const { db, ids, runs, execute } = fixture(t);
  const sql = `/* BEGIN */ CREATE TABLE audit(id);
    CREATE/**/TRIGGER log_item AFTER INSERT ON items BEGIN
      INSERT INTO audit VALUES(CASE WHEN NEW.id > 0 THEN NEW.id ELSE NULL END);
      INSERT INTO audit VALUES(0);
    END;
    INSERT INTO items VALUES(1, 'COMMIT; --') RETURNING id;
    -- ROLLBACK
    /* error */ INSERT INTO items VALUES(1, 'another');`;
  assert.throws(() => execute(sql), { sqliteCode: "SQLITE_CONSTRAINT_PRIMARYKEY" });
  assert.equal(db.inTransaction, false);
  assert.deepEqual(ids(), []);
  assert.equal(db.prepare("SELECT count(*) FROM sqlite_schema WHERE name IN ('audit','log_item')").pluck().get(), 0);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "error");
  assert.ok(!runs[0].affectedRows);
  assert.throws(() => execute("INSERT INTO items(id) VALUES(1); 123 invalid;"), { sqliteCode: "SQLITE_ERROR" });
  assert.throws(() => execute("INSERT INTO items(id) VALUES(1); BEGIN WRONG;"), /syntax error/);
  assert.throws(() => execute("INSERT INTO items(id) VALUES(1); COMMIT;"), /Unmatched/);
  assert.deepEqual(ids(), []);
});

test("SQL preserves explicit transaction ownership across requests and cleans up failed new blocks", (t) => {
  const { db, ids, execute } = fixture(t);
  execute("BEGIN IMMEDIATE; INSERT INTO items(id) VALUES(1)");
  assert.throws(() => execute("INSERT INTO items(id) VALUES(2); INSERT INTO items(id) VALUES(1)"), /UNIQUE/);
  assert.equal(db.inTransaction, true);
  assert.deepEqual(ids(), [1]);
  execute("COMMIT");
  assert.throws(() => execute("/* start */ BEGIN; INSERT INTO items(id) VALUES(2); SELECT * FROM absent; END"), /no such table/);
  assert.equal(db.inTransaction, false);
  assert.deepEqual(ids(), [1]);
  assert.throws(() => execute("SAVEPOINT manual; INSERT INTO items(id) VALUES(3); SELECT * FROM absent"), /no such table/);
  assert.equal(db.inTransaction, false);
  assert.deepEqual(ids(), [1]);
  execute("BEGIN; INSERT INTO items(id) VALUES(4); ROLLBACK");
  execute("VACUUM");
  assert.deepEqual(ids(), [1]);
});

test("a failed boundary rolls back the current editor request and preserves earlier pending work", t => {
  const { db, ids, execute } = fixture(t);
  execute("BEGIN; INSERT INTO items(id) VALUES(1)");
  for (const boundary of ["RELEASE missing", "ROLLBACK TO missing", "BEGIN", "COMMIT nonsense !"]) {
    assert.throws(() => execute(`INSERT INTO items(id) VALUES(2); ${boundary}`), {
      statementIndex: 2, statementCount: 2,
    });
    assert.equal(db.inTransaction, true);
    assert.deepEqual(ids(), [1]);
  }
  assert.throws(() => execute(`INSERT INTO items(id) VALUES(2); SAVEPOINT "A;B";
    INSERT INTO items(id) VALUES(3); RELEASE [a;b]; INSERT INTO items(id) VALUES(1)`), /UNIQUE/);
  assert.deepEqual(ids(), [1]);
  execute("COMMIT");
  assert.equal(db.inTransaction, false);
  assert.deepEqual(ids(), [1]);
});

test("a deferred constraint failure on a later COMMIT or RELEASE leaves a usable transaction", t => {
  const { db, ids, execute } = fixture(t);
  execute("PRAGMA foreign_keys=ON; CREATE TABLE child (parent REFERENCES items(id) DEFERRABLE INITIALLY DEFERRED)");
  for (const [open, close] of [["BEGIN", "COMMIT"], ["SAVEPOINT root", "RELEASE root"]]) {
    execute(`${open}; INSERT INTO items(id) VALUES(1)`);
    assert.throws(() => execute(`INSERT INTO child VALUES(2); ${close}`), {
      sqliteCode: "SQLITE_CONSTRAINT_FOREIGNKEY", statementIndex: 2,
    });
    assert.equal(db.inTransaction, true);
    assert.deepEqual(db.prepare("SELECT * FROM child").all(), []);
    assert.deepEqual(ids(), [1]);
    execute(close);
    assert.equal(db.inTransaction, false);
    execute("DELETE FROM items");
  }
});

test("named editor savepoints can span requests, rewind older work and continue after errors", t => {
  const { db, ids, execute } = fixture(t);
  execute("BEGIN; INSERT INTO items(id) VALUES(1)");
  execute("INSERT INTO items(id) VALUES(2); SAVEPOINT kept; INSERT INTO items(id) VALUES(3)");
  assert.throws(() => execute(`INSERT INTO items(id) VALUES(4); ROLLBACK TO kept;
    INSERT INTO items(id) VALUES(5); INSERT INTO items(id) VALUES(1)`), /UNIQUE/);
  assert.deepEqual(ids(), [1, 2]);
  execute("INSERT INTO items(id) VALUES(6); RELEASE kept; END");
  assert.deepEqual(ids(), [1, 2, 6]);
  assert.equal(db.inTransaction, false);
});

test("SQLite FAIL and automatic ROLLBACK both preserve the constraint error and leave no partial writes", (t) => {
  const { db, ids, execute } = fixture(t);
  for (const sql of [
    "INSERT OR FAIL INTO items(id) VALUES(1), (1)",
    "INSERT INTO items(id) VALUES(1); INSERT OR ROLLBACK INTO items(id) VALUES(1)",
    "BEGIN; INSERT OR ROLLBACK INTO items(id) VALUES(1), (1); COMMIT",
  ]) {
    assert.throws(() => execute(sql), { code: "SQLITE_CONSTRAINT_PRIMARYKEY" });
    assert.equal(db.inTransaction, false);
    assert.deepEqual(ids(), []);
  }
});

test("qualified and quoted connection pragmas work outside implicit transactions", (t) => {
  const { db, execute } = fixture(t);
  execute("PRAGMA main.foreign_keys=OFF");
  assert.equal(db.pragma("foreign_keys", { simple: true }), 0);
  execute('PRAGMA /*schema*/ [main] . /*name*/ "foreign_keys" = ON');
  assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
  assert.throws(() => execute("PRAGMA main.user_version=7; SELECT * FROM absent"), /no such table/);
  assert.equal(db.pragma("user_version", { simple: true }), 0);
});

test("a failed migration restores the schema version and foreign key enforcement", (t) => {
  const { db, ids, execute } = fixture(t);
  execute("SELECT 1; VACUUM; PRAGMA foreign_keys=ON");
  assert.throws(() => execute("PRAGMA foreign_keys=OFF; PRAGMA user_version=12; INSERT INTO missing VALUES(1)"), /no such table/);
  assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
  assert.equal(db.pragma("user_version", { simple: true }), 0);
  assert.throws(() => execute("INSERT INTO items(id) VALUES(1); SELECT 1\0bad"), /NUL/);
  assert.deepEqual(ids(), []);
});

test("deferred foreign key errors during COMMIT release all locks and roll back the batch", (t) => {
  const { db, ids, execute } = fixture(t);
  execute("PRAGMA foreign_keys=ON; CREATE TABLE child (parent REFERENCES items(id) DEFERRABLE INITIALLY DEFERRED)");
  for (const sql of [
    "INSERT INTO items(id) VALUES(1); INSERT INTO child VALUES(2)",
    "BEGIN; INSERT INTO items(id) VALUES(1); INSERT INTO child VALUES(2); COMMIT",
  ]) {
    assert.throws(() => execute(sql), { sqliteCode: "SQLITE_CONSTRAINT_FOREIGNKEY" });
    assert.deepEqual(ids(), []);
    assert.equal(db.inTransaction, false);
  }
  execute("INSERT INTO child VALUES(1); INSERT INTO items(id) VALUES(1)");
  assert.deepEqual(ids(), [1]);
});
