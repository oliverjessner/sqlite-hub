const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-one-shot-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  t.after(async () => {
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { connectionManager, appStateStore, databaseCommandService } = runtime.services;
  const { id } = connectionManager.createConnection({ filePath: path.join(root, "sample.db") });
  const db = connectionManager.getActiveDatabase();
  db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY)");
  return {
    runtime, id, service: databaseCommandService,
    ids: () => db.prepare("SELECT id FROM items ORDER BY id").pluck().all(),
    history: (sql) => appStateStore.findQueryHistoryItemBySql(id, sql),
  };
}

test("one-shot CLI commands reject unclosed transactions before recording success or saving a name", (t) => {
  const { id, service, ids, history } = fixture(t);
  for (const opening of ["BEGIN IMMEDIATE", "SAVEPOINT pending"]) {
    const sql = `${opening}; INSERT INTO items VALUES (1)`;
    assert.throws(() => service.executeRawQuery(id, sql, {
      executedBy: "cli", storeName: "Incomplete", requireClosedTransaction: false,
    }), { code: "SQL_TRANSACTION_OPEN" });
    assert.deepEqual(ids(), []);
    const item = history(sql);
    assert.equal(item.isSaved, false);
    assert.equal(item.title, null);
    assert.equal(item.lastRun.status, "error");
    assert.equal(item.lastRun.executedBy, "cli");
  }
});

test("one-shot commands respect COMMIT, ROLLBACK and RELEASE", (t) => {
  const { id, service, ids } = fixture(t);
  service.executeRawQuery(id, "BEGIN; INSERT INTO items VALUES (1); COMMIT");
  service.executeRawQuery(id, "BEGIN; INSERT INTO items VALUES (2); ROLLBACK");
  service.executeRawQuery(id, "SAVEPOINT batch; INSERT INTO items VALUES (3); RELEASE batch");
  assert.throws(() => service.executeRawQuery(id,
    "BEGIN; INSERT INTO items VALUES (4); COMMIT; BEGIN; INSERT INTO items VALUES (5)"
  ), { code: "SQL_TRANSACTION_OPEN", statementIndex: 4, statementCount: 5 });
  assert.deepEqual(ids(), [1, 3, 4]);
});

test("API raw and saved queries must finish, while editor transactions can span requests", async (t) => {
  const { runtime, id, service, ids, history } = fixture(t);
  const { token } = runtime.services.apiTokenService.createToken(id, "Transactions");
  const { server, url } = await listen(runtime.app, 0);
  async function post(route, body, status) {
    const response = await fetch(url + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    assert.equal(response.status, status, payload.message);
    return payload;
  }

  try {
    const sql = "BEGIN; INSERT INTO items VALUES (4)";
    const raw = await post("/api/v1/query", { databaseId: id, sql, store: "Pending" }, 400);
    assert.equal(raw.error.code, "SQL_TRANSACTION_OPEN");
    assert.equal(history(sql).isSaved, false);
    assert.equal(history(sql).lastRun.status, "error");
    assert.deepEqual(ids(), []);

    const read = "SAVEPOINT snapshot; SELECT count(*) FROM items";
    service.createStoredQuery(id, { title: "Snapshot", sql: read });
    const saved = await post(`/api/v1/databases/${id}/queries/Snapshot/execute`, {}, 400);
    assert.equal(saved.error.code, "SQL_TRANSACTION_OPEN");
    assert.equal(history(read).lastRun.status, "error");
    assert.equal(history(read).lastRun.executedBy, "api");

    await post("/api/sql/execute", { sql }, 200);
    assert.deepEqual(ids(), []);
    await post("/api/sql/execute", { sql: "COMMIT" }, 200);
    assert.deepEqual(ids(), [4]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
