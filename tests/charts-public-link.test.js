const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const moduleUrl = pathToFileURL(path.resolve(__dirname, "../frontend/js/views/charts.js")).href;

function createChartState() {
  return {
    connections: {
      active: { id: "conn_steam" },
    },
    charts: {
      selectedHistoryId: 22,
      historyPanelVisible: true,
      chartHeightPreset: "medium",
      detail: {
        item: { id: 22, displayTitle: "AI vs REAL" },
        charts: [
          {
            id: 1844,
            name: "Pie_AI vs REAL",
            chartType: "pie",
            config: {
              label_column: "category",
              value_column: "games",
              show_legend: true,
              show_labels: true,
              donut: false,
            },
          },
        ],
      },
      result: {
        queryHistoryId: 22,
        columns: ["category", "games"],
        rows: [
          { category: "AI", games: 1168 },
          { category: "Non-AI", games: 1635 },
        ],
      },
      resultLoading: false,
      resultError: null,
    },
  };
}

test("chart cards keep one safe PNG link and a separate export without printing the URL", async () => {
  const { renderChartsDetail } = await import(moduleUrl);
  const html = renderChartsDetail(createChartState());

  assert.match(html, /href="\/conn_steam\/chart\/1844\.png"/);
  assert.equal(html.split("/conn_steam/chart/1844.png").length - 1, 1);
  assert.match(html, /Open PNG\s*<\/a>/);
  assert.match(html, /data-action="export-query-chart-png"[^>]*>Export PNG<\/button>/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
});

test("redundant chart headings give way to the metric and dimension without renaming stored charts", async () => {
  const { renderChartsDetail } = await import(moduleUrl);
  const state = createChartState();
  const { detail, result } = state.charts;
  const chart = detail.charts[0];
  detail.item.displayTitle = "Daily returns";
  chart.chartType = "bar";
  chart.config = { x_column: "<ticker>", y_column: "return_pct", show_legend: false };
  result.columns = ["<ticker>", "return_pct"];
  result.rows = [{ "<ticker>": "ALP", return_pct: 3.2 }];
  for (const name of ["Bar_Daily returns", "Daily returns"]) {
    chart.name = name;
    const html = renderChartsDetail(state);
    assert.match(html, /<h3[^>]*>Return \(%\) by <code>&lt;ticker&gt;<\/code><\/h3>/);
    assert.doesNotMatch(html, /<ticker>/);
    assert.equal(chart.name, name);
  }
  chart.name = "Portfolio & cash";
  const custom = renderChartsDetail(state);
  assert.match(custom, />Portfolio &amp; cash<\/h3>/);
  assert.match(custom, /<span>Return \(%\)<\/span>/);
});

test("each card shows its escaped query title, actual execution time and partial data beside the chart", async () => {
  const { renderChartsDetail, renderChartsDetailDrawer } = await import(moduleUrl);
  const { formatDateTime } = await import("../frontend/js/utils/format.js");
  const state = createChartState();
  const { detail, result } = state.charts;
  detail.item.displayTitle = "AI & <Real>";
  detail.item.rawSql = "SELECT private_column FROM games";
  detail.charts.push({ ...detail.charts[0], id: 1845, name: "Second chart" });
  const executedAt = "2026-03-15T10:42:00.000Z";
  Object.assign(result, { executedAt, truncated: true, rowLimit: 2 });
  const cards = renderChartsDetail(state).match(/<article\b[\s\S]*?<\/article>/g);
  assert.equal(cards?.length, 2);
  for (const card of cards) {
    assert.match(card, /<\/h3>[\s\S]*data-chart-query-title>AI &amp; &lt;Real&gt;<\/span>/);
    assert.doesNotMatch(card, /private_column|<Real>/);
    assert.ok(card.includes(`<time data-chart-executed-at datetime="${executedAt}">${formatDateTime(executedAt)}</time>`));
    assert.match(card, /data-chart-partial-data>Partial data · First 2 rows<[\s\S]*data-query-chart-id/);
  }
  state.charts.detailPanelVisible = true;
  const drawer = renderChartsDetailDrawer(state);
  assert.match(drawer, /data-chart-partial-data>Partial data · First 2 rows</);
  assert.doesNotMatch(drawer, /Showing the first/);
});

test("complete results use the query ID as a fallback and never substitute SQL or history dates", async () => {
  const { renderChartsDetail } = await import(moduleUrl);
  const state = createChartState();
  const { detail, result } = state.charts;
  detail.item.displayTitle = " ";
  detail.item.rawSql = "SELECT secret FROM games";
  detail.item.lastUsedAt = "2025-11-02T10:42:00.000Z";
  detail.charts[0].updatedAt = "2025-11-03T11:00:00.000Z";
  for (const executedAt of [undefined, "invalid"]) {
    result.executedAt = executedAt;
    const html = renderChartsDetail(state);
    assert.match(html, /data-chart-query-title>#22</);
    assert.doesNotMatch(html, /secret|Last run|data-chart-executed-at|data-chart-partial-data/);
  }
  result.executedAt = "2026-03-15T10:42:00.000Z";
  const complete = renderChartsDetail(state);
  assert.match(complete, /Last run <time data-chart-executed-at/);
  assert.doesNotMatch(complete, /data-chart-partial-data/);
});

test("query details distinguish an empty result from a missing result and keep SQL available", async () => {
  const { renderChartsDetailDrawer } = await import(moduleUrl);
  const { charts } = createChartState();
  charts.detailPanelVisible = true;
  charts.detail.item.rawSql = "SELECT 42";
  charts.result.rows = [];
  const empty = renderChartsDetailDrawer({ charts });
  assert.match(empty, /0 rows · 2 columns · 1 chart/);
  assert.match(empty, /<details>\s*<summary>Details<\/summary>\s*<span>Query ID <code>22<\/code>/);
  assert.match(empty, /data-chart-rows/);
  assert.doesNotMatch(empty, /Chart fields first/);
  charts.result = null;
  const missing = renderChartsDetailDrawer({ charts });
  assert.match(missing, /No live result set/);
  assert.match(missing, /id="chart-sql"[\s\S]*SELECT[\s\S]*42/);
  assert.doesNotMatch(missing, /0 rows|0 columns|data-chart-rows/);
});

test("loading, failed and superseded results cannot leave a stale chart time or warning", async () => {
  const { renderChartsDetail, renderChartsDetailDrawer } = await import(moduleUrl);
  const state = createChartState();
  const { result } = state.charts;
  Object.assign(result, { executedAt: "2026-03-15T10:42:00.000Z", truncated: true });
  for (const overrides of [
    { resultLoading: true },
    { resultError: { message: "Failed" } },
    { result: null },
    { result: { ...result, columns: [] } },
    { result: { ...result, queryHistoryId: 21 } },
  ]) {
    const pending = { ...state, charts: { ...state.charts, detailPanelVisible: true, ...overrides } };
    const html = renderChartsDetail(pending);
    assert.match(html, /data-chart-query-title>AI vs REAL</);
    assert.doesNotMatch(html, /data-chart-executed-at|data-chart-partial-data|data-query-chart-id/);
    assert.doesNotMatch(renderChartsDetailDrawer(pending), /data-chart-partial-data|Showing the first|data-chart-rows/);
  }
});
