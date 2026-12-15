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
