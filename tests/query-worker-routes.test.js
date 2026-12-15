const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { ParquetReader } = require("parquetjs-lite");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-query-routes-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  const { server, url } = await listen(runtime.app, 0);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const { connectionManager, appStateStore, apiTokenService } = runtime.services;
  const { id } = connectionManager.createConnection({ filePath: path.join(root, "sample.db") });
  const db = connectionManager.getActiveDatabase();
  const blob = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  db.exec("CREATE TABLE files (id INTEGER PRIMARY KEY, payload BLOB)");
  db.prepare("INSERT INTO files (payload) VALUES (?)").run(blob);
  const { token } = apiTokenService.createToken(id, "Query tests");

  function request(route, body) {
    const headers = { "Content-Type": "application/json" };
    if (route.startsWith("/v1/")) headers.Authorization = `Bearer ${token}`;
    return fetch(`${url}/api${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  async function json(route, body, status = 200) {
    const response = await request(route, body);
    const payload = await response.json();
    assert.equal(response.status, status, payload.message);
    return payload;
  }

  return {
    request, json, db, blob, id, appStateStore,
    saved: `/v1/databases/${id}/queries`,
    runs: (historyId) => appStateStore.getQueryRunsByHistoryId(historyId, 8, id),
  };
}

test("raw and saved API executions record runs, chart replay and export do not", async (t) => {
  const { id, saved, json, runs } = await fixture(t);
  const sql = "SELECT COUNT(*) AS total FROM files";
  const raw = await json("/v1/query", { databaseId: id, sql, store: "Totals" });
  const { historyId } = raw.data;
  assert.equal(raw.metadata.stored, true);
  assert.equal(raw.data.storedQuery.title, "Totals");
  assert.deepEqual(raw.data.rows, [{ total: 1 }]);

  const replay = await json(`${saved}/Totals/execute`, {});
  assert.equal(replay.data.historyId, historyId);
  assert.deepEqual(replay.data.rows, raw.data.rows);
  const chart = await json(`/charts/query-history/${historyId}/execute`, {});
  assert.equal(chart.data.queryHistoryId, historyId);
  assert.deepEqual(chart.data.rows, raw.data.rows);
  const exported = await json(`${saved}/Totals/export?format=json`);
  assert.equal(exported.data.filename, "Totals.json");
  assert.deepEqual(JSON.parse(exported.data.content), raw.data.rows);
  assert.deepEqual(runs(historyId).map((run) => run.executedBy), ["api", "api"]);
});

test("raw API writes succeed once, saved execution stays read-only and export requires a reader", async (t) => {
  const { id, saved, json, db, runs } = await fixture(t);
  const sql = "INSERT INTO files DEFAULT VALUES";
  const raw = await json("/v1/query", { databaseId: id, sql, store: "Append" });
  assert.equal(raw.data.affectedRowCount, 1);
  const rejected = await json(`${saved}/Append/execute`, {}, 403);
  assert.equal(rejected.error.code, "SQLITE_READONLY");
  const exported = await json(`${saved}/Append/export`, undefined, 400);
  assert.equal(exported.error.code, "VALIDATION_ERROR");
  assert.equal(db.prepare("SELECT COUNT(*) FROM files").pluck().get(), 2);
  assert.deepEqual(runs(raw.data.historyId).map((run) => [run.executedBy, run.status]), [
    ["api", "error"],
    ["api", "success"],
  ]);
  const failed = await json("/v1/query", { databaseId: id, sql: "SELECT * FROM missing" }, 400);
  assert.equal(failed.error.code, "SQLITE_ERROR");
});

test("editor and API batches roll back writes before returning the original error", async (t) => {
  const { json, db, id } = await fixture(t);
  const sql = "INSERT INTO files DEFAULT VALUES; INSERT INTO missing VALUES(1)";
  for (const route of ["/sql/execute", "/v1/query"]) {
    const failed = await json(route, { sql, databaseId: id }, 400);
    assert.equal(failed.error.sqliteCode, "SQLITE_ERROR");
    assert.equal(db.prepare("SELECT COUNT(*) FROM files").pluck().get(), 1);
  }
  const next = await json("/sql/execute", { sql: "INSERT INTO files DEFAULT VALUES" });
  assert.equal(next.data.affectedRowCount, 1);
  assert.equal(db.prepare("SELECT COUNT(*) FROM files").pluck().get(), 2);
});

test("a history-store failure after SQL commit warns the client without inviting a duplicate write", async (t) => {
  const { json, db, id, appStateStore } = await fixture(t);
  appStateStore.db.exec(`CREATE TRIGGER reject_run BEFORE INSERT ON query_runs
    BEGIN SELECT RAISE(FAIL, 'history unavailable'); END`);
  const sql = "INSERT INTO files DEFAULT VALUES";
  const result = await json("/sql/execute", { sql });
  assert.equal(result.data.historyId, null);
  assert.match(result.warnings[0], /history could not be saved/);
  assert.equal(appStateStore.findQueryHistoryItemBySql(id, sql), null);
  assert.equal(db.prepare("SELECT COUNT(*) FROM files").pluck().get(), 2);
  appStateStore.db.exec(`DROP TRIGGER reject_run;
    CREATE TRIGGER reject_save BEFORE UPDATE OF is_saved ON query_history
    BEGIN SELECT RAISE(FAIL, 'save unavailable'); END`);
  const saved = await json("/v1/query", { databaseId: id, sql, storeName: "Add" });
  assert.equal(saved.metadata.stored, false);
  assert.match(saved.warnings[0], /named query could not be saved/);
  assert.equal(db.prepare("SELECT COUNT(*) FROM files").pluck().get(), 3);
});

test("query and table exports preserve full BLOBs through JSON and Parquet downloads", async (t) => {
  const { request, json, blob } = await fixture(t);
  for (const [route, body] of [
    ["/export/query", { sql: "SELECT id, payload FROM files" }],
    ["/export/table", { tableName: "files" }],
  ]) {
    const { data } = await json(route, { ...body, format: "json" });
    const [{ payload }] = JSON.parse(data.content);
    assert.equal(payload.encoding, "base64");
    assert.equal(payload.data, blob.toString("base64"));
    const response = await request(`${route}.parquet`, body);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/vnd.apache.parquet");
    const reader = await ParquetReader.openBuffer(Buffer.from(await response.arrayBuffer()));
    try {
      assert.deepEqual((await reader.getCursor().next()).payload, blob);
    } finally {
      await reader.close();
    }
  }
});
