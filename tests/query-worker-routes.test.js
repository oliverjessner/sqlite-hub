const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { ParquetReader } = require("parquetjs-lite");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");
const { DEFAULT_RESULT_ROW_LIMIT } = require("../server/services/sqlite/sqlExecutor");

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
    request, json, db, blob, id, appStateStore, connectionManager,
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
  const beforeChart = Date.now();
  const chart = await json(`/charts/query-history/${historyId}/execute`, {});
  const executedAt = Date.parse(chart.data.executedAt);
  assert.ok(executedAt >= beforeChart && executedAt <= Date.now());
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

test("displayed export keeps the preview while a full export sees later database changes and every row", async t => {
  const { displayedTextExport } = await import("../frontend/js/utils/queryExport.js");
  const { db, json, request } = await fixture(t);
  const sql = `WITH RECURSIVE seq(n) AS (
    VALUES (1) UNION ALL SELECT n + 1 FROM seq WHERE n <= ${DEFAULT_RESULT_ROW_LIMIT}
  ) SELECT n, (SELECT count(*) FROM files) AS total FROM seq ORDER BY n`;
  const { data } = await json("/sql/execute", { sql });
  assert.equal(data.truncated, true);
  db.exec("INSERT INTO files DEFAULT VALUES");
  const displayed = JSON.parse(displayedTextExport(data, "json").text);
  assert.equal(displayed.length, DEFAULT_RESULT_ROW_LIMIT);
  assert.deepEqual(displayed.at(-1), { n: DEFAULT_RESULT_ROW_LIMIT, total: 1 });
  const response = await request("/export/query.json", { sql });
  assert.equal(response.status, 200);
  const full = await response.json();
  assert.equal(full.length, DEFAULT_RESULT_ROW_LIMIT + 1);
  assert.deepEqual(full.at(-1), { n: DEFAULT_RESULT_ROW_LIMIT + 1, total: 2 });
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

test("the grid and read-only duplicate route preserve storage classes through a designer save", async t => {
  const { json, db } = await fixture(t);
  const { trackResultNumbers } = await import("../frontend/js/utils/tableDuplicate.js");
  const { createTableDesignerDraftFromDuplicate, hydrateTableDesignerDraft } =
    await import("../frontend/js/utils/tableDesigner.js");
  const sql = "SELECT 7 AS value UNION ALL SELECT 7.0 UNION ALL SELECT '007' " +
    "UNION ALL SELECT 9223372036854775807 UNION ALL SELECT x'00FF' UNION ALL SELECT '  '";
  const expected = [[7n, "integer"], [7, "real"], ["007", "text"], [9223372036854775807n, "integer"],
    [Buffer.from([0, 255]), "blob"], ["  ", "text"]];
  for (const [table, route] of [["grid", "/sql/execute"], ["rerun", "/export/query.duplicate"]]) {
    const { data: result } = await json(route, { sql });
    if (table === "grid") {
      trackResultNumbers(result);
      result.rows.reverse();
    }
    const imported = createTableDesignerDraftFromDuplicate({ result, fileName: table, sourceName: table });
    const draft = hydrateTableDesignerDraft(imported.draft);
    assert.equal(draft.canSave, true);
    assert.equal(draft.columns[0].type, "BLOB");
    assert.equal(draft.importSourceRowCount, expected.length);
    assert.equal(draft.importedCsvRows, undefined);
    assert.match(draft.sqlPreview, /9223372036854775807/);
    assert.match(draft.sqlPreview, /'007'/);
    await json("/table-designer/save", { draft });
    const actual = db.prepare(`SELECT value, typeof(value) FROM ${table} ORDER BY rowid`).raw().safeIntegers().all();
    assert.deepEqual(actual, table === "grid" ? [...expected].reverse() : expected);
  }
  await json("/export/query.duplicate", { sql: "DELETE FROM files RETURNING id" }, 400);
  assert.equal(db.prepare("SELECT count(*) FROM files").pluck().get(), 1);
});

test("duplicates reject partial BLOBs, preserve full BLOBs and keep Browse filters and sorting", async t => {
  const { json, db, blob } = await fixture(t);
  const { createTableDesignerDraftFromDuplicate } = await import("../frontend/js/utils/tableDesigner.js");
  const sql = "SELECT id, payload FROM files";
  const build = result => createTableDesignerDraftFromDuplicate({ result, fileName: "copy", sourceName: "files" });
  const preview = await json("/sql/execute", { sql });
  assert.throws(() => build(preview.data), /partial BLOB/);
  const full = await json("/export/query.duplicate", { sql });
  await json("/table-designer/save", { draft: build(full.data).draft });
  assert.deepEqual(db.prepare("SELECT payload FROM copy").pluck().get(), blob);

  db.exec("INSERT INTO files VALUES (2, x'00'), (3, NULL)");
  const { data } = await json("/export/table.duplicate", {
    tableName: "files", filterColumn: "id", filterOperator: ">", filterValue: "1",
    sortColumn: "id", sortDirection: "desc",
  });
  const { draft } = build(data);
  assert.equal(draft.importSourceRowCount, 2);
  assert.equal(draft.columns[0].primaryKey, false);
  assert.deepEqual(draft.importRows, [[3, null], [2, { __type: "blob", encoding: "base64", data: "AA==", sizeBytes: 1 }]]);
  assert.match(draft.sqlPreview, /X'00'/);
  draft.tableName = "filtered_copy";
  await json("/table-designer/save", { draft });
  assert.deepEqual(db.prepare("SELECT id, payload FROM filtered_copy ORDER BY rowid").raw().all(),
    [[3, null], [2, Buffer.from([0])]]);
});

test("empty duplicates retain column types and ambiguous or incomplete results need correction", async t => {
  const { json } = await fixture(t);
  const { createTableDesignerDraftFromDuplicate } = await import("../frontend/js/utils/tableDesigner.js");
  const { data } = await json("/export/query.duplicate", { sql: "SELECT id, payload FROM files WHERE 0" });
  const build = result => createTableDesignerDraftFromDuplicate({ result, fileName: "empty_copy", sourceName: "files" });
  const { draft } = build(data);
  assert.equal(draft.fillImportedRows, false);
  assert.deepEqual(draft.columns.map(column => column.type), ["INTEGER", "BLOB"]);
  await json("/table-designer/save", { draft });
  assert.throws(() => build({ ...data, rowCount: 1 }), /incomplete/);
  assert.throws(() => build({ ...data, columns: ["id", "id"] }), /distinct/);
});

test("displayed Parquet preserves the supplied rows and columns without an active database", async (t) => {
  const { request, connectionManager } = await fixture(t);
  connectionManager.closeCurrent();
  const columns = ["1", "preview", "label", "id", "amount"];
  const rows = [
    [1e25, "BLOB (256 bytes)", "", 9, 1.25],
    [null, null, "NULL", 3, 0],
    [1, "01ab", null, 2, 0.25],
  ];
  const response = await request("/export/displayed.parquet", { columns, rows });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/vnd.apache.parquet");
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="displayed-results.parquet"');
  const reader = await ParquetReader.openBuffer(Buffer.from(await response.arrayBuffer()));
  try {
    const cursor = reader.getCursor();
    for (const [index, expected] of rows.entries()) {
      const row = await cursor.next();
      if (!index) assert.deepEqual(Object.keys(row), columns);
      assert.deepEqual([row[1] ?? null, row.preview ?? null, row.label ?? null, Number(row.id), row.amount], expected);
    }
    assert.equal(await cursor.next(), null);
  } finally {
    await reader.close();
  }
  assert.equal(connectionManager.getActiveConnection(), null);
});

test("displayed Parquet rejects invalid snapshots without running SQL or changing the editor transaction", async (t) => {
  const { db, json, request } = await fixture(t);
  const { metadata } = await json("/sql/execute", { sql: "BEGIN" });
  const route = "/export/displayed.parquet";
  const columns = ["text"];
  const sql = "INSERT INTO files DEFAULT VALUES";
  for (const body of [
    { sql }, { sql, columns, rows: [["literal"]] }, { columns }, { columns: [], rows: [] },
    { columns: ["x", "x"], rows: [] }, { columns: ["a", "1"], rows: [] },
    { columns: Array.from({ length: 2001 }, (_, index) => "c" + index), rows: [] },
    { columns: ["__proto__"], rows: [] }, { columns: ["constructor"], rows: [] },
    { columns: [" "], rows: [] }, { columns: ["x\0y"], rows: [] }, { columns: [2], rows: [] },
    { columns, rows: [{}] }, { columns, rows: [[]] }, { columns, rows: [[1, 2]] },
    { columns, rows: [[{ __type: "blob", data: "AQ==" }]] }, { columns, rows: [[[1]]] },
    { columns, rows: [[false]] }, { columns, rows: Array(DEFAULT_RESULT_ROW_LIMIT + 1).fill(["a"]) },
  ]) {
    assert.equal((await json(route, body, 400)).error.code, "VALIDATION_ERROR");
  }

  for (const rows of [[], Array(DEFAULT_RESULT_ROW_LIMIT).fill([sql])]) {
    const response = await request(route, { columns, rows });
    assert.equal(response.status, 200);
    const reader = await ParquetReader.openBuffer(Buffer.from(await response.arrayBuffer()));
    try {
      assert.equal(Number(reader.getRowCount()), rows.length);
      if (rows.length) assert.deepEqual(await reader.getCursor().next(), { text: sql });
    } finally {
      await reader.close();
    }
  }
  assert.equal((await json("/connections/active")).metadata.transactionId, metadata.transactionId);
  await json("/sql/execute", { sql: "COMMIT" });
  assert.equal(db.prepare("SELECT COUNT(*) FROM files").pluck().get(), 1);
});
