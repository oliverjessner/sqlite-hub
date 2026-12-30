const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { AppStateStore } = require("../server/services/storage/appStateStore");

function createStore(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-chart-list-"));
  const store = new AppStateStore(path.join(directory, "state.db"));

  t.after(() => {
    store.db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  return store;
}

test("chart list is scoped to a database and includes its query title", (t) => {
  const store = createStore(t);
  const firstQuery = store.createStoredQuery({
    databaseKey: "db-one",
    rawSql: "SELECT category, total FROM metrics",
    title: "Metric totals",
  }).query;
  const secondQuery = store.createStoredQuery({
    databaseKey: "db-two",
    rawSql: "SELECT category, total FROM other_metrics",
    title: "Other totals",
  }).query;

  const firstChart = store.createQueryHistoryChart({
    databaseKey: "db-one",
    queryHistoryId: firstQuery.id,
    name: "Totals",
    chartType: "bar",
    config: { x_column: "category", y_column: "total" },
  });
  store.createQueryHistoryChart({
    databaseKey: "db-two",
    queryHistoryId: secondQuery.id,
    name: "Other",
    chartType: "bar",
    config: { x_column: "category", y_column: "total" },
  });

  const charts = store.getQueryHistoryChartsForDatabase("db-one");

  assert.equal(charts.length, 1);
  assert.equal(charts[0].id, firstChart.id);
  assert.equal(charts[0].queryTitle, "Metric totals");
  assert.deepEqual(store.getQueryHistoryChartsForDatabase("missing"), []);
});

test("chart deletion counts each chart once", t => {
  const store = createStore(t);
  const impact = store.getChartDeletionImpact("db-one", [{ id: 7 }, { id: 9 }, { id: 7 }]);
  assert.equal(impact.chartCount, 2);
  assert.deepEqual(Object.keys(impact).sort(), ["chartCount", "token"]);
});

test("confirmation tracks the database, action and chart IDs independent of ordering", t => {
  const store = createStore(t);
  const charts = [{ id: 7 }, { id: 9 }];
  const token = () => store.getChartDeletionImpact("db-one", charts, "/history").token;
  const original = token();
  assert.match(original, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(store.getChartDeletionImpact("db-one", [...charts].reverse(), "/history").token, original);
  assert.notEqual(store.getChartDeletionImpact("db-one", charts, "/history/17").token, original);
  assert.notEqual(store.getChartDeletionImpact("db-one", [{ id: 7 }], "/history").token, original);
  assert.notEqual(token(), store.getChartDeletionImpact("db-two", charts, "/history").token);
});

test("deleting history without charts needs no additional queries", t => {
  const store = createStore(t);
  const prepare = t.mock.method(store.db, "prepare");
  const impact = store.getChartDeletionImpact("db-one", []);
  assert.equal(prepare.mock.callCount(), 0);
  assert.equal(impact.chartCount, 0);
  assert.ok(impact.token);
});
