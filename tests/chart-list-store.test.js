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

test("chart deletion impact lists each linked document once without returning its content", t => {
  const store = createStore(t);
  const image = "![Totals](/db-one/chart/7.png)";
  const report = store.createDatabaseDocument("db-one", {
    filename: "Report",
    content: [image, image, "![More](/db-one/chart/9.png)", "private notes"].join("\n\n"),
  });
  const notes = store.createDatabaseDocument("db-one", {
    filename: "Notes",
    content: "- [ ] See ![Legacy](http://127.0.0.1:4173/db-one/chart/7.png) here.",
  });
  const linked = store.createDatabaseDocument("db-one", {
    filename: "Links",
    content: "> ![Totals][chart]\n\n[chart]: /db-one/chart/9.png",
  });
  store.createDatabaseDocument("db-two", { filename: "Other", content: image });
  store.createDatabaseDocument("db-one", {
    filename: "Examples",
    content: [
      "`" + image + "`", "~~~markdown\n" + image + "\n~~~", "    " + image, "\\" + image,
      "[Link](/db-one/chart/7.png)", "![Other DB](/db-two/chart/7.png)",
      "![External](https://example.org/db-one/chart/7.png)", "![Other chart](/db-one/chart/70.png)",
    ].join("\n\n"),
  });

  const impact = store.getChartDeletionImpact("db-one", [{ id: 7 }, { id: 9 }, { id: 7 }]);
  assert.equal(impact.chartCount, 2);
  assert.deepEqual(impact.documents, [linked, notes, report].map(({ id, filename, title }) => ({ id, filename, title })));
  assert.doesNotMatch(JSON.stringify(impact), /private notes/);
});

test("confirmation tracks the database, action, chart IDs and document links independent of ordering", t => {
  const store = createStore(t);
  const image = "![Totals](/db-one/chart/7.png)";
  const doc = store.createDatabaseDocument("db-one", { filename: "Report", content: image });
  const charts = [{ id: 7 }, { id: 9 }];
  const token = () => store.getChartDeletionImpact("db-one", charts, "/history").token;
  const original = token();
  assert.match(original, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(store.getChartDeletionImpact("db-one", [...charts].reverse(), "/history").token, original);
  assert.notEqual(store.getChartDeletionImpact("db-one", charts, "/history/17").token, original);
  assert.notEqual(store.getChartDeletionImpact("db-one", [{ id: 7 }], "/history").token, original);

  store.updateDatabaseDocument("db-one", doc.id, { content: image + " and " + image });
  assert.equal(token(), original);
  store.updateDatabaseDocument("db-one", doc.id, { content: "![Changed](/db-one/chart/9.png)" });
  const relinked = token();
  assert.notEqual(relinked, original);
  store.updateDatabaseDocument("db-one", doc.id, { filename: "Renamed" });
  const renamed = token();
  assert.notEqual(renamed, relinked);
  store.updateDatabaseDocument("db-one", doc.id, { content: "No image" });
  assert.notEqual(token(), renamed);
  assert.notEqual(token(), store.getChartDeletionImpact("db-two", charts, "/history").token);
});

test("deleting history without charts does not query documents", t => {
  const store = createStore(t);
  const prepare = t.mock.method(store.db, "prepare");
  const impact = store.getChartDeletionImpact("db-one", []);
  assert.equal(prepare.mock.callCount(), 0);
  assert.equal(impact.chartCount, 0);
  assert.deepEqual(impact.documents, []);
});
