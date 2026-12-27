const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const Database = require("better-sqlite3");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-worker-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  const { connectionManager, appStateStore, queryWorker } = runtime.services;
  const connection = connectionManager.createConnection({ filePath: path.join(root, "first.db") });
  const db = connectionManager.getActiveDatabase();
  db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT)");
  t.after(async () => {
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, runtime, connectionManager, appStateStore, queryWorker, connection, db };
}

async function editorApi(t, runtime) {
  const { server, url } = await listen(runtime.app, 0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  return async (route, body, status = 200, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(url + "/api" + route, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    assert.equal(response.status, status, payload.message);
    return payload;
  };
}

test("the first editor request succeeds with Node watch dependency reporting enabled", async t => {
  const { runtime } = fixture(t);
  const api = await editorApi(t, runtime);
  // Use the same loader reports as node --watch without starting a persistent file watcher.
  const previous = process.env.WATCH_REPORT_DEPENDENCIES;
  process.env.WATCH_REPORT_DEPENDENCIES = "1";
  try {
    const response = await api("/sql/execute", { sql: "SELECT 42 AS answer" });
    assert.deepEqual(response.data.rows, [{ answer: 42 }]);
    assert.equal(response.metadata.transactionId, null);
  } finally {
    if (previous === undefined) delete process.env.WATCH_REPORT_DEPENDENCIES;
    else process.env.WATCH_REPORT_DEPENDENCIES = previous;
  }
});

test("watch messages and stale replies cannot consume queued SQL or change a transaction", async t => {
  const { queryWorker, connection, db } = fixture(t);
  const opening = queryWorker.execute("BEGIN");
  const { worker } = queryWorker;
  let priorReply;
  worker.on("message", message => {
    if (message?.transactionId) priorReply ??= message;
  });
  worker.emit("message", { "watch:require": [__filename] });
  await opening;
  const transactionId = queryWorker.transactionId;
  assert.equal(typeof transactionId, "string");
  assert.ok(priorReply);
  worker.emit("message", { "watch:import": ["file:///example.mjs"] });
  worker.emit("message", null);
  assert.equal(queryWorker.transactionId, transactionId);

  const write = queryWorker.execute("INSERT INTO items(label) VALUES ('only once'); SELECT changes() AS n");
  const read = queryWorker.execute("SELECT label FROM items");
  worker.emit("message", priorReply);
  worker.emit("message", { "watch:require": [__filename] });
  const [written, selected] = await Promise.all([write, read]);
  assert.deepEqual(written.rows, [{ n: 1 }]);
  assert.deepEqual(selected.rows, [{ label: "only once" }]);
  await queryWorker.finishTransaction({ action: "commit", connectionId: connection.id, transactionId });
  worker.emit("message", priorReply);
  assert.equal(queryWorker.transactionId, null);
  assert.equal(db.prepare("SELECT COUNT(*) FROM items").pluck().get(), 1);
});

test("editor controls target exactly one transaction, including replacement within one batch", async (t) => {
  const { runtime, connection, db } = fixture(t);
  const api = await editorApi(t, runtime);
  const active = async () => (await api("/connections/active")).metadata.transactionId;
  const execute = async sql => (await api("/sql/execute", { sql })).metadata.transactionId;
  assert.equal(await active(), null);
  const first = await execute("BEGIN; INSERT INTO items VALUES (1, 'one')");
  assert.equal(typeof first, "string");
  assert.equal(await active(), first);
  assert.equal(await execute("SAVEPOINT inner_step; RELEASE inner_step"), first);
  assert.equal(db.prepare("SELECT count(*) FROM items").pluck().get(), 0);

  const second = await execute("COMMIT; SAVEPOINT next_step; INSERT INTO items VALUES (2, 'two')");
  assert.equal(typeof second, "string");
  assert.notEqual(second, first);
  const target = { action: "commit", connectionId: connection.id, transactionId: second };
  await api("/sql/transaction", { ...target, action: "rollback; BEGIN" }, 400);
  for (const invalid of [{ transactionId: first }, { transactionId: null }, { connectionId: "other" }]) {
    const failure = await api("/sql/transaction", { ...target, ...invalid }, 409);
    assert.equal(failure.error.code, "TRANSACTION_CHANGED");
  }
  assert.equal(await active(), second);
  assert.equal((await api("/sql/transaction", { ...target, action: "rollback" })).metadata.transactionId, null);
  assert.equal(await active(), null);
  assert.equal((await api("/sql/transaction", target, 409)).error.code, "TRANSACTION_CHANGED");
  assert.deepEqual(db.prepare("SELECT id FROM items").pluck().all(), [1]);
});

test("transaction state follows SQLite after failed commits, recovery and automatic rollback", async (t) => {
  const { runtime, connection, db } = fixture(t);
  db.exec("CREATE TABLE child (parent_id INTEGER REFERENCES items(id) DEFERRABLE INITIALLY DEFERRED)");
  const api = await editorApi(t, runtime);
  const active = async () => (await api("/connections/active")).metadata.transactionId;
  const opened = await api("/sql/execute", { sql: "BEGIN; INSERT INTO child VALUES (7)" });
  const target = { action: "commit", connectionId: connection.id, transactionId: opened.metadata.transactionId };
  const failed = await api("/sql/transaction", target, 400);
  assert.equal(failed.error.sqliteCode, "SQLITE_CONSTRAINT_FOREIGNKEY");
  assert.equal(await active(), target.transactionId);
  await api("/sql/execute", { sql: "INSERT INTO items VALUES (7, 'parent')" });
  assert.equal((await api("/sql/transaction", target)).metadata.transactionId, null);
  assert.equal(db.prepare("SELECT parent_id FROM child").pluck().get(), 7);
  await api("/sql/execute", { sql: "BEGIN" });
  await api("/sql/execute", { sql: "INSERT OR ROLLBACK INTO items(id) VALUES (7)" }, 400);
  assert.equal(await active(), null);
  await api("/sql/execute", { sql: "BEGIN; INSERT INTO missing VALUES (1)" }, 400);
  assert.equal(await active(), null);
});

test("connection changes and restore preserve an open editor transaction without side effects", async (t) => {
  const { root, runtime, connectionManager, connection, appStateStore, db } = fixture(t);
  const api = await editorApi(t, runtime);
  const other = connectionManager.createConnection({ filePath: path.join(root, "other.db"), makeActive: false });
  const newPath = path.join(root, "new.db");
  const sqlFilePath = path.join(root, "dump.sql");
  fs.writeFileSync(sqlFilePath, "CREATE TABLE imported(id INTEGER);");
  const backup = await runtime.services.backupService.createActiveBackup({ name: "Original" });
  const opened = await api("/sql/execute", { sql: "BEGIN; INSERT INTO items(id) VALUES (1)" });
  const details = { connectionId: connection.id, transactionId: opened.metadata.transactionId };
  for (const [route, body, method] of [
    ["/connections/open", { path: other.path }],
    ["/connections/create", { path: newPath }],
    ["/connections/select-active", { id: other.id }],
    ["/connections/select-active", { id: connection.id }],
    [`/connections/recent/${connection.id}`, { path: connection.path, label: "Renamed" }, "PATCH"],
    [`/connections/recent/${connection.id}`, {}, "DELETE"],
    ["/connections/import-sql", { sqlFilePath, targetConnectionId: other.id }],
    ["/connections/import-sql", { sqlFilePath, targetPath: newPath, createNew: true }],
    [`/backups/${backup.id}/restore`, {}],
  ]) {
    const failure = await api(route, body, 409, method);
    assert.equal(failure.error.code, "TRANSACTION_OPEN");
    assert.deepEqual(failure.error.details, details);
  }
  assert.equal(fs.existsSync(newPath), false);
  assert.equal(appStateStore.getActiveConnectionId(), connection.id);
  assert.equal(appStateStore.getRecentConnection(connection.id).label, connection.label);
  assert.equal(db.prepare("SELECT count(*) FROM items").pluck().get(), 0);
  await api("/sql/transaction", { action: "commit", ...details });
  assert.equal(db.prepare("SELECT count(*) FROM items").pluck().get(), 1);
  await api("/connections/select-active", { id: other.id });
  assert.equal(connectionManager.getActiveDatabase().prepare("SELECT count(*) FROM sqlite_schema WHERE name='imported'").pluck().get(), 0);
});

test("pending transaction boundaries cannot race a switch or a second transaction action", async (t) => {
  const { root, queryWorker, connection, connectionManager } = fixture(t);
  for (const sql of ["SELECT 1; /* start */ BEGIN", "SAVEPOINT pending"]) {
    const opening = queryWorker.execute(sql);
    const filePath = path.join(root, "switch.db");
    assert.throws(() => connectionManager.createConnection({ filePath }), { code: "SQLITE_BUSY" });
    assert.equal(fs.existsSync(filePath), false);
    await opening;
    const target = { action: "rollback", connectionId: connection.id, transactionId: queryWorker.transactionId };
    const running = queryWorker.execute("SELECT 1");
    await assert.rejects(queryWorker.finishTransaction(target), { code: "SQLITE_BUSY" });
    await running;
    const closing = queryWorker.finishTransaction(target);
    await assert.rejects(queryWorker.execute("BEGIN"), { code: "SQLITE_BUSY" });
    await assert.rejects(queryWorker.finishTransaction({ ...target, action: "commit" }), { code: "SQLITE_BUSY" });
    await closing;
    assert.equal(queryWorker.transactionId, null);
  }
});

test("HTTP stays responsive while SQLite waits for a lock, and does not retry the batch", async (t) => {
  const { runtime, root, db, connection, appStateStore } = fixture(t);
  const gatePath = path.join(root, "gate.db");
  const gate = new Database(gatePath);
  const backup = await runtime.services.backupService.createActiveBackup({ name: "Original" });
  const { server, url } = await listen(runtime.app, 0);
  const post = (route, body) => fetch(url + route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  try {
    gate.exec("CREATE TABLE gate (id INTEGER PRIMARY KEY); BEGIN IMMEDIATE");
    // The first committed insert proves the batch started. Only this test can release the second.
    const sql = `ATTACH DATABASE '${gatePath.replaceAll("'", "''")}' AS other;
      BEGIN;
      INSERT INTO items VALUES (1, 'started');
      COMMIT;
      INSERT INTO other.gate VALUES (1);
      SELECT * FROM items;`;
    const running = post("/api/sql/execute", { sql });
    const started = db.prepare("SELECT count(*) FROM items").pluck();
    const deadline = Date.now() + 5000;
    while (!started.get() && Date.now() < deadline) await delay(5);
    assert.equal(started.get(), 1);
    const health = await fetch(url + "/api/health");
    assert.equal((await health.json()).data.connected, true);
    assert.equal((await fetch(url + "/api/settings")).status, 200);
    assert.equal((await post(`/api/backups/${backup.id}/restore`, {})).status, 423);
    gate.exec("COMMIT");

    const result = await (await running).json();
    assert.equal(result.success, true, result.message);
    assert.equal(result.data.affectedRowCount, 2);
    assert.equal(result.data.rows[0].label, "started");
    assert.equal(result.data.editing.enabled, true);
    assert.equal(gate.prepare("SELECT count(*) FROM gate").pluck().get(), 1);
    assert.equal(appStateStore.getQueryRunsByHistoryId(result.data.historyId, 10, connection.id).length, 1);
  } finally {
    gate.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("one session preserves statement order, TEMP tables, transactions, error details and result limits", async (t) => {
  const { queryWorker, db, connection, appStateStore } = fixture(t);
  assert.equal(queryWorker.worker, null);
  // Startup migrations replace this legacy default. A lazy worker must leave live settings alone.
  appStateStore.patchSettings({ maxRecentConnections: 12 });
  const begin = queryWorker.execute("CREATE TEMP TABLE stage (n INTEGER); BEGIN");
  const insert = queryWorker.execute("INSERT INTO stage VALUES (2); INSERT INTO items VALUES (3, 'three')");
  const read = queryWorker.execute("SELECT COUNT(*) AS n FROM items UNION ALL SELECT n FROM stage", { maxRows: 1 });
  const [, , result] = await Promise.all([begin, insert, read]);
  assert.equal(appStateStore.getSettings().maxRecentConnections, 12);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.rows, [{ n: 1 }]);
  assert.equal(db.prepare("SELECT count(*) FROM items").pluck().get(), 0);

  const invalid = "SELECT * FROM missing_table";
  await assert.rejects(queryWorker.execute(invalid), {
    code: "SQLITE_ERROR", sqliteCode: "SQLITE_ERROR", statusCode: 400,
  });
  const failed = appStateStore.findQueryHistoryItemBySql(connection.id, invalid);
  assert.equal(appStateStore.getQueryRunsByHistoryId(failed.id, 10, connection.id)[0].status, "error");
  await queryWorker.execute("COMMIT");
  assert.equal(db.prepare("SELECT label FROM items").pluck().get(), "three");
  assert.deepEqual((await queryWorker.execute("SELECT n + 1 AS n FROM stage")).rows, [{ n: 3 }]);
});

test("connection switches pin pending work and history to the originating database", async (t) => {
  const { root, connectionManager, connection, queryWorker, appStateStore } = fixture(t);
  const sql = "INSERT INTO items VALUES (1, 'first'); CREATE TEMP TABLE memo(x)";
  const pending = queryWorker.execute(sql);
  const next = connectionManager.createConnection({ filePath: path.join(root, "second.db") });
  const second = queryWorker.execute("CREATE TABLE items(id); SELECT count(*) AS n FROM items");
  const firstResult = await pending;
  assert.equal(firstResult.historyId, appStateStore.findQueryHistoryItemBySql(connection.id, sql).id);
  assert.equal(appStateStore.findQueryHistoryItemBySql(next.id, sql), null);
  assert.deepEqual((await second).rows, [{ n: 0 }]);
  connectionManager.openConnection({ filePath: connection.path, readOnly: true });
  await assert.rejects(queryWorker.execute("SELECT * FROM memo"), { code: "SQLITE_ERROR" });
  await assert.rejects(queryWorker.execute("DELETE FROM items"), { code: "SQLITE_READONLY", statusCode: 403 });
  assert.deepEqual((await queryWorker.execute("SELECT count(*) AS n FROM items")).rows, [{ n: 1 }]);
  connectionManager.closeCurrent();
  await assert.rejects(queryWorker.execute("SELECT 1"), { code: "ACTIVE_DATABASE_REQUIRED" });
});

test("API queries use the exact database ID even if the active database has that label", async (t) => {
  const { root, connectionManager, connection, queryWorker } = fixture(t);
  connectionManager.createConnection({ filePath: path.join(root, "other.db"), label: connection.id });
  const other = connectionManager.getActiveDatabase();
  other.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT)");
  await queryWorker.executeRawQuery(connection.id, "INSERT INTO items VALUES (1, 'first')");
  assert.equal(other.prepare("SELECT count(*) FROM items").pluck().get(), 0);
  connectionManager.selectActiveConnection(connection.id);
  assert.deepEqual((await queryWorker.execute("SELECT label FROM items")).rows, [{ label: "first" }]);
});

test("restore releases the worker handle before replacing the active file", async (t) => {
  const { runtime, queryWorker } = fixture(t);
  const backup = await runtime.services.backupService.createActiveBackup({ name: "Original" });
  await queryWorker.execute("BEGIN; INSERT INTO items VALUES (1, 'after snapshot')");
  const { server, url } = await listen(runtime.app, 0);
  try {
    const missing = await fetch(`${url}/api/backups/missing/restore`, { method: "POST" });
    assert.equal(missing.status, 404);
    assert.deepEqual((await queryWorker.execute("SELECT count(*) AS n FROM items; COMMIT")).rows, [{ n: 1 }]);
    const response = await fetch(`${url}/api/backups/${backup.id}/restore`, { method: "POST" });
    assert.equal(response.status, 200);
    assert.deepEqual((await queryWorker.execute("SELECT count(*) AS n FROM items")).rows, [{ n: 0 }]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("foreground writes fail fast during an editor transaction and recover their timeout after commit", async (t) => {
  const { queryWorker, connectionManager, db } = fixture(t);
  const timeout = () => connectionManager.getActiveDatabase().pragma("busy_timeout", { simple: true });
  db.pragma("busy_timeout = 1234");
  await queryWorker.execute("BEGIN IMMEDIATE");
  assert.equal(timeout(), 0);
  assert.throws(() => db.exec("INSERT INTO items DEFAULT VALUES"), { code: "SQLITE_BUSY" });
  await queryWorker.execute("COMMIT");
  assert.equal(timeout(), 1234);
  db.exec("INSERT INTO items DEFAULT VALUES");
});

test("queue overflow and worker failure reject outstanding requests without replaying them", async (t) => {
  const { queryWorker } = fixture(t);
  const pending = Array.from({ length: 16 }, () => queryWorker.execute("SELECT 1"));
  const settled = Promise.allSettled(pending);
  const overflow = queryWorker.execute("SELECT 2");
  const stopped = queryWorker.worker.terminate();
  await assert.rejects(overflow, { code: "SQLITE_BUSY", statusCode: 423 });
  await stopped;
  for (const job of await settled) {
    assert.equal(job.status, "rejected");
    assert.equal(job.reason.code, "SQLITE_WORKER_EXIT");
  }
  assert.deepEqual((await queryWorker.execute("SELECT 3 AS n")).rows, [{ n: 3 }]);
});

test("worker shutdown drains pending queries, releases locks and rejects new work", async (t) => {
  const { runtime, queryWorker, connection } = fixture(t);
  const pending = queryWorker.execute("BEGIN IMMEDIATE; INSERT INTO items VALUES (1, 'rollback')");
  const closing = runtime.close();
  await pending;
  await closing;
  await assert.rejects(queryWorker.execute("SELECT 1"), { statusCode: 503 });
  const reopened = new Database(connection.path, { fileMustExist: true, timeout: 0 });
  try {
    reopened.exec("BEGIN IMMEDIATE");
    assert.equal(reopened.prepare("SELECT count(*) FROM items").pluck().get(), 0);
  } finally {
    reopened.close();
  }
});
