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

test("Clear Recent is available from the query-history overflow menu", async () => {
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
  assert.match(recentMarkup, /Clear Recent/);
  assert.doesNotMatch(recentMarkup, /aria-disabled="true"/);
  assert.match(savedMarkup, /open-clear-query-history-modal/);
  assert.match(savedOnlyRecentMarkup, /open-clear-query-history-modal/);
});

test("Clear Recent confirmation explains the permanent database deletion", async () => {
  const moduleUrl = pathToFileURL(
    path.resolve(__dirname, "../frontend/js/components/modal.js")
  ).href;
  const { renderModal } = await import(`${moduleUrl}?clear-recent-modal=${Date.now()}`);
  const html = renderModal({
    modal: {
      kind: "clear-query-history",
      databaseLabel: "Games",
      error: null,
      submitting: false,
    },
    connections: { recent: [] },
    charts: { result: null, detail: null },
    documents: { selectedId: null },
    editor: { result: null },
    mediaTagging: { config: null },
    tableDesigner: { draft: null },
  });

  assert.match(html, /data-form="clear-query-history-confirm"/);
  assert.match(html, /permanently deletes all non-saved query-history entries/);
  assert.match(html, /Saved queries and their linked data are kept/);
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

test("Clear Recent action and confirmation are wired through the app", () => {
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

test("Clear Recent rechecks links on the server and requires another confirmation after changes", async t => {
  const db = createStore(t);
  const recent = db.recordQueryExecution({ databaseKey: "one", rawSql: "SELECT a, b FROM reports", status: "success" });
  const saved = db.createStoredQuery({ databaseKey: "one", rawSql: "SELECT a, b FROM notes", title: "Notes" }).query;
  const [chart, kept] = [recent, saved.id].map(queryHistoryId => db.createQueryHistoryChart({
    databaseKey: "one", queryHistoryId, name: "Totals", chartType: "bar", config: { x_column: "a", y_column: "b" },
  }));
  const link = item => `![Totals](/one/chart/${item.id}.png)`;
  db.createDatabaseDocument("one", { filename: "saved.md", content: link(kept) });
  const deletedImages = [];
  const app = express();
  app.use("/api/sql", createSqlRouter({
    appStateStore: db,
    connectionManager: { getActiveConnection: () => ({ id: "one" }) },
    chartImageService: { deleteChartImage: (key, id) => deletedImages.push([key, id]) },
  }));
  app.use(errorMiddleware);
  const { server, url } = await listen(app, 0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const send = globalThis.fetch;
  const store = await openHistory(t, (path, options) => send(url + path, options));
  await store.openClearQueryHistoryModal();
  const initial = store.getState().modal.impact;
  assert.equal(initial.chartCount, 1);
  assert.deepEqual(initial.documents, []);
  const differentTarget = await fetch(`/api/sql/history/${recent}`, {
    method: "DELETE", headers: { "If-Match": `"${initial.token}"` },
  });
  assert.equal(differentTarget.status, 412);

  db.createDatabaseDocument("one", { filename: "new.md", content: link(chart) });
  assert.equal(await store.submitClearQueryHistoryConfirmation(), false);
  const { modal } = store.getState();
  assert.equal(modal.error.code, "CHART_IMPACT_CHANGED");
  assert.deepEqual(modal.impact.documents.map(doc => doc.filename), ["new.md"]);
  assert.notEqual(modal.impact.token, initial.token);
  assert.deepEqual(deletedImages, []);
  assert.equal(db.getQueryHistoryItemById(recent, "one").id, recent);

  const confirmed = store.submitClearQueryHistoryConfirmation();
  assert.equal(await store.submitClearQueryHistoryConfirmation(), false);
  assert.equal(await confirmed, true);
  assert.equal(store.getState().modal, null);
  assert.deepEqual(deletedImages, [["one", chart.id]]);
  assert.deepEqual(db.getQueryHistoryChartsForDatabase("one").map(item => item.id), [kept.id]);
});

test("pending, cancelled, failed and wrong-database checks never authorize a deletion", async t => {
  const pending = Promise.withResolvers();
  const methods = [];
  const preview = databaseKey => Response.json({
    success: true, metadata: { databaseKey }, data: { chartCount: 0, documents: [], token: "review" },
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
