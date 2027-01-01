const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const express = require("express");

const { listen } = require("../server/bootstrap/listen");
const { createSqlRouter } = require("../server/routes/sql");
const { AppStateStore } = require("../server/services/storage/appStateStore");
const { errorMiddleware } = require("../server/utils/errors");

function createStore(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-clear-history-"));
  const store = new AppStateStore(path.join(directory, "state.db"));

  t.after(() => {
    store.db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  return store;
}

test("the query-history menu names all unsaved queries regardless of the visible tab", async () => {
  const moduleUrl = pathToFileURL(
    path.resolve(__dirname, "../frontend/js/components/queryHistoryPanel.js")
  ).href;
  const { renderQueryHistoryPanel } = await import(`${moduleUrl}?clear-recent=${Date.now()}`);
  const recentMarkup = renderQueryHistoryPanel({
    activeTab: "recent",
    total: 2,
    items: [{ id: 1, isSaved: false }],
  });
  const savedMarkup = renderQueryHistoryPanel({
    activeTab: "saved",
    total: 1,
    items: [{ id: 2, isSaved: true }],
  });
  const savedOnlyRecentMarkup = renderQueryHistoryPanel({
    activeTab: "recent",
    total: 1,
    items: [{ id: 2, isSaved: true }],
  });

  assert.match(recentMarkup, /data-action="open-clear-query-history-modal"/);
  assert.match(recentMarkup, /data-dropdown-button/);
  assert.match(recentMarkup, />more_horiz<\/span>/);
  assert.match(recentMarkup, /Delete all unsaved queries…/);
  assert.doesNotMatch(recentMarkup, /aria-disabled="true"/);
  assert.match(savedMarkup, /open-clear-query-history-modal/);
  assert.match(savedOnlyRecentMarkup, /open-clear-query-history-modal/);
});

test("bulk deletion confirms the database, affected queries and runs, and what stays", async () => {
  const moduleUrl = pathToFileURL(
    path.resolve(__dirname, "../frontend/js/components/modal.js")
  ).href;
  const { renderModal } = await import(`${moduleUrl}?clear-recent-modal=${Date.now()}`);
  const html = renderModal({
    modal: {
      kind: "clear-query-history",
      databaseLabel: "Games",
      impact: { queryCount: 2, runCount: 3, chartCount: 0, token: "review" },
      error: null,
      submitting: false,
    },
    connections: { recent: [] },
    charts: { result: null, detail: null },
    editor: { result: null },
    tableDesigner: { draft: null },
  });

  assert.match(html, /data-form="clear-query-history-confirm"/);
  assert.match(html, /Delete all 2 unsaved queries\?/);
  assert.match(html, /Games/);
  assert.match(html, /3 recorded runs/);
  assert.match(html, /Saved queries, their runs and charts will stay\./);
  assert.match(html, /Delete 2 unsaved queries/);
  assert.doesNotMatch(html, /0 charts|Clear Recent/i);
});

test("clearing recent history deletes only non-saved rows for the selected database", (t) => {
  const store = createStore(t);
  const saved = store.createStoredQuery({
    databaseKey: "db-one",
    rawSql: "SELECT category, total FROM metrics",
    title: "Metric totals",
  }).query;
  const recentId = store.recordQueryExecution({
    databaseKey: "db-one",
    rawSql: "SELECT category, total FROM recent_metrics",
    status: "success",
  });
  const otherDatabase = store.createStoredQuery({
    databaseKey: "db-two",
    rawSql: "SELECT * FROM customers",
    title: "Customers",
  }).query;

  const savedChart = store.createQueryHistoryChart({
    databaseKey: "db-one",
    queryHistoryId: saved.id,
    name: "Saved totals",
    chartType: "bar",
    config: { x_column: "category", y_column: "total" },
  });
  const recentChart = store.createQueryHistoryChart({
    databaseKey: "db-one",
    queryHistoryId: recentId,
    name: "Recent totals",
    chartType: "bar",
    config: { x_column: "category", y_column: "total" },
  });

  assert.deepEqual(
    store.getQueryHistoryChartsForDatabase("db-one", { onlyUnsaved: true }).map(chart => chart.id),
    [recentChart.id]
  );
  assert.equal(store.clearRecentQueryHistoryForDatabase("db-one"), 1);
  assert.throws(() => store.getQueryHistoryItemById(recentId, "db-one"), /not found/i);
  assert.equal(store.getQueryHistoryItemById(saved.id, "db-one").title, "Metric totals");
  assert.deepEqual(store.getQueryHistoryChartsForDatabase("db-one").map(chart => chart.id), [savedChart.id]);
  assert.equal(store.getQueryHistoryItemById(otherDatabase.id, "db-two").title, "Customers");
});

test("the unsaved history action and confirmation are wired through the app", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../frontend/js/app.js"), "utf8");

  assert.match(source, /case 'open-clear-query-history-modal':[\s\S]{0,100}?openClearQueryHistoryModal\(\);/);
  assert.match(source, /case 'clear-query-history-confirm':[\s\S]{0,100}?submitClearQueryHistoryConfirmation\(\);/);
});

async function openHistory(t, request) {
  const previousWindow = global.window;
  global.window = { setTimeout() {}, clearTimeout() {} };
  t.after(() => { global.window = previousWindow; });
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (url.startsWith("/api/connections/")) {
      const data = url.endsWith("/active") ? { id: "one" } : [];
      return Response.json({ success: true, data });
    }
    return request(url, options);
  });
  const store = await import(`../frontend/js/store.js?deletion=${encodeURIComponent(t.name)}`);
  await store.setRoute({ name: "connections", path: "/connections", params: {} });
  return store;
}

async function serveHistory(t, db, deletedImages = []) {
  const app = express();
  app.use("/api/sql", createSqlRouter({
    appStateStore: db,
    connectionManager: { getActiveConnection: () => ({ id: "one" }) },
    chartImageService: { deleteChartImage: (key, id) => deletedImages.push([key, id]) },
  }));
  app.use(errorMiddleware);
  const { server, url } = await listen(app, 0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  return url;
}

test("deletion requires another confirmation when affected charts change without multiplying run counts", async t => {
  const db = createStore(t);
  const recent = db.recordQueryExecution({ databaseKey: "one", rawSql: "SELECT a, b FROM reports", status: "success" });
  const saved = db.createStoredQuery({ databaseKey: "one", rawSql: "SELECT a, b FROM notes", title: "Notes" }).query;
  const [chart, kept] = [recent, saved.id].map(queryHistoryId => db.createQueryHistoryChart({
    databaseKey: "one", queryHistoryId, name: "Totals", chartType: "bar", config: { x_column: "a", y_column: "b" },
  }));
  const deletedImages = [];
  const url = await serveHistory(t, db, deletedImages);
  const send = globalThis.fetch;
  const store = await openHistory(t, (path, options) => send(url + path, options));
  await store.openClearQueryHistoryModal();
  const initial = store.getState().modal.impact;
  assert.equal(initial.chartCount, 1);
  const differentTarget = await fetch(`/api/sql/history/${recent}`, {
    method: "DELETE", headers: { "If-Match": `"${initial.token}"` },
  });
  assert.equal(differentTarget.status, 412);

  const additional = db.createQueryHistoryChart({
    databaseKey: "one", queryHistoryId: recent, name: "Latest", chartType: "bar", config: { x_column: "a", y_column: "b" },
  });
  assert.equal(await store.submitClearQueryHistoryConfirmation(), false);
  const { modal } = store.getState();
  assert.equal(modal.error.code, "CHART_IMPACT_CHANGED");
  assert.equal(modal.impact.chartCount, 2);
  assert.equal(modal.impact.queryCount, 1);
  assert.equal(modal.impact.runCount, 1);
  assert.notEqual(modal.impact.token, initial.token);
  assert.deepEqual(deletedImages, []);
  assert.equal(db.getQueryHistoryItemById(recent, "one").id, recent);

  const confirmed = store.submitClearQueryHistoryConfirmation();
  assert.equal(await store.submitClearQueryHistoryConfirmation(), false);
  assert.equal(await confirmed, true);
  assert.equal(store.getState().modal, null);
  assert.deepEqual(deletedImages.sort(), [["one", chart.id], ["one", additional.id]].sort());
  assert.deepEqual(db.getQueryHistoryChartsForDatabase("one").map(item => item.id), [kept.id]);
});

test("history preview counts actual runs and rejects a new run or a different query with identical counts", async t => {
  const db = createStore(t);
  const endpoint = (await serveHistory(t, db)) + "/api/sql/history";
  const record = (rawSql, databaseKey = "one") => db.recordQueryExecution({ databaseKey, rawSql, status: "success" });
  const first = record("SELECT 1");
  const second = record("SELECT 2");
  const other = record("SELECT 3", "two");
  db.toggleSaved(second, true, "one");
  db.db.prepare("UPDATE query_history SET use_count = 99 WHERE id = ?").run(first);
  const preview = async (queries, runs) => {
    const response = await fetch(endpoint + "/deletion-impact");
    const { data } = await response.json();
    assert.equal(data.queryCount, queries);
    assert.equal(data.runCount, runs);
    assert.equal(data.chartCount, 0);
    assert.equal(response.headers.get("etag"), `"${data.token}"`);
    return response.headers.get("etag");
  };
  const rejectStale = async etag => {
    const response = await fetch(endpoint, { method: "DELETE", headers: { "If-Match": etag } });
    assert.equal(response.status, 412);
    assert.equal((await response.json()).error.code, "CHART_IMPACT_CHANGED");
  };
  const beforeSwap = await preview(1, 1);
  db.toggleSaved(first, true, "one");
  db.toggleSaved(second, false, "one");
  await rejectStale(beforeSwap);
  const beforeRun = await preview(1, 1);
  db.recordQueryExecution({ databaseKey: "one", rawSql: "SELECT 2", status: "error" });
  await rejectStale(beforeRun);
  const beforeNewQuery = await preview(1, 2);
  const neverRun = db.createStoredQuery({ databaseKey: "one", rawSql: "SELECT 4", title: "Draft" }).query;
  db.toggleSaved(neverRun.id, false, "one");
  await rejectStale(beforeNewQuery);
  await preview(2, 2);

  // Legacy clients can still delete without the optional If-Match header.
  const removed = await fetch(endpoint, { method: "DELETE" });
  assert.equal((await removed.json()).data.deletedCount, 2);
  assert.throws(() => db.getQueryHistoryItemById(second, "one"), /not found/i);
  assert.throws(() => db.getQueryHistoryItemById(neverRun.id, "one"), /not found/i);
  assert.equal(db.getQueryRunsByHistoryId(first, 8, "one").length, 1);
  assert.equal(db.getQueryRunsByHistoryId(other, 8, "two").length, 1);
});

test("empty or incomplete history previews cannot authorize a deletion", async t => {
  const methods = [];
  const store = await openHistory(t, (url, options) => {
    methods.push(options.method);
    return Response.json({
      success: true, metadata: { databaseKey: "one" },
      data: { chartCount: 0, token: "review", ...(methods.length === 1 ? { queryCount: 0, runCount: 0 } : {}) },
    });
  });
  await store.openClearQueryHistoryModal();
  assert.equal(store.getState().modal.impact.queryCount, 0);
  assert.equal(await store.submitClearQueryHistoryConfirmation(), false);
  await store.openClearQueryHistoryModal();
  assert.equal(store.getState().modal.error.code, "INVALID_RESPONSE");
  assert.equal(await store.submitClearQueryHistoryConfirmation(), false);
  assert.deepEqual(methods, ["GET", "GET"]);
});

test("pending, cancelled, failed and wrong-database checks never authorize a deletion", async t => {
  const pending = Promise.withResolvers();
  const methods = [];
  const preview = databaseKey => Response.json({
    success: true, metadata: { databaseKey }, data: { queryCount: 1, runCount: 1, chartCount: 0, token: "review" },
  });
  const store = await openHistory(t, (url, options) => {
    methods.push(options.method);
    if (methods.length === 1) return pending.promise;
    if (methods.length === 2) throw new Error("offline");
    return preview("two");
  });
  const cancelled = store.openClearQueryHistoryModal();
  assert.equal(await store.submitClearQueryHistoryConfirmation(), false);
  store.closeModal();
  await store.openClearQueryHistoryModal();
  pending.resolve(preview("one"));
  await cancelled;
  assert.equal(store.getState().modal.error.code, "NETWORK_ERROR");
  assert.equal(await store.submitClearQueryHistoryConfirmation(), false);
  await store.openClearQueryHistoryModal();
  assert.match(store.getState().modal.error.message, /active database changed/);
  assert.equal(await store.submitClearQueryHistoryConfirmation(), false);
  assert.deepEqual(methods, ["GET", "GET", "GET"]);
});
