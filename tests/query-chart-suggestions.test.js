const assert = require("node:assert/strict");
const test = require("node:test");

const charts = import("../frontend/js/lib/queryCharts.js");
const options = import("../frontend/js/lib/queryChartOptions.js");

test("small categorical results suggest bars with a single measure and no legend", async () => {
  const { analyzeQueryChartResult, suggestQueryChartType, buildSuggestedChartConfig } = await charts;
  for (const [label, measure, values] of [
    ["ticker", "return_pct", [4.1, -2.2, 0]],
    ["category", "value", [10, 20, 30]],
    ["ticker", "rate", [0.1, 0.2, 0.3]],
  ]) {
    const analysis = analyzeQueryChartResult({
      columns: [label, measure],
      rows: values.map((value, i) => ({ [label]: ["AAA", "BBB", "AAA"][i], [measure]: value })),
    });
    const type = suggestQueryChartType(analysis);
    assert.equal(type, "bar", `${label} and ${measure}`);
    const config = buildSuggestedChartConfig(type, analysis);
    assert.equal(config.x_column, label);
    assert.equal(config.y_column, measure);
    assert.equal(config.show_legend, false);
  }
});

test("a single reporting day and date-like category codes are not time series", async () => {
  const { analyzeQueryChartResult, suggestQueryChartType, buildSuggestedChartConfig } = await charts;
  const analysis = analyzeQueryChartResult({
    columns: ["day", "ticker", "value"],
    rows: [
      { day: "2026-03-01", ticker: "A-1", value: 1 },
      { day: "2026-03-01", ticker: "A-2", value: 2 },
    ],
  });
  assert.equal(suggestQueryChartType(analysis), "bar");
  assert.equal(buildSuggestedChartConfig("bar", analysis).x_column, "ticker");
});

test("ISO timestamp values suggest a line even without a date hint in the column name", async () => {
  const { analyzeQueryChartResult, suggestQueryChartType, buildSuggestedChartConfig } = await charts;
  const analysis = analyzeQueryChartResult({
    columns: ["sample", "rate"],
    rows: [
      { sample: "2026-01-01T12:00:00Z", rate: 1.5 },
      { sample: "2026-01-02T12:00:00Z", rate: 2 },
    ],
  });
  const type = suggestQueryChartType(analysis);
  assert.equal(type, "line");
  const config = buildSuggestedChartConfig(type, analysis);
  assert.equal(config.x_column, "sample");
  assert.equal(config.y_column, "rate");
  assert.equal(config.show_legend, false);
});

test("choosing a pie explicitly preserves category and value mapping", async () => {
  const { analyzeQueryChartResult, buildSuggestedChartConfig } = await charts;
  const analysis = analyzeQueryChartResult({
    columns: ["category", "value"],
    rows: [{ category: "North", value: 3 }, { category: "South", value: 7 }],
  });
  const pie = buildSuggestedChartConfig("pie", analysis);
  assert.equal(pie.label_column, "category");
  assert.equal(pie.value_column, "value");
  assert.equal(pie.show_legend, true);
});

test("numeric pairs map to pie slices for one row and scatter axes for multiple rows", async () => {
  const { analyzeQueryChartResult, suggestQueryChartType, buildSuggestedChartConfig } = await charts;
  const columns = ["apples", "pears"];
  const rows = [{ apples: 3, pears: 4 }, { apples: 7, pears: 2 }];
  const wide = analyzeQueryChartResult({ columns, rows: rows.slice(0, 1) });
  const pie = buildSuggestedChartConfig(suggestQueryChartType(wide), wide);
  assert.equal(pie.label_column, "apples");
  assert.equal(pie.value_column, "pears");
  const pairs = analyzeQueryChartResult({ columns, rows });
  const type = suggestQueryChartType(pairs);
  assert.equal(type, "scatter");
  const scatter = buildSuggestedChartConfig(type, pairs);
  assert.equal(scatter.x_column, "apples");
  assert.equal(scatter.y_column, "pears");
  assert.equal(scatter.show_legend, false);
});

test("bars keep signs, zeros and missing values distinct and number duplicate tickers before sorting", async () => {
  const { buildBarChartOption } = await options;
  const rows = Object.freeze([
    { ticker: "ALP", return_pct: -1.6 },
    { ticker: "ALP", return_pct: 3.2 },
    { ticker: "BAY", return_pct: 0 },
    { ticker: "NTH", return_pct: null },
  ].map(Object.freeze));
  const config = Object.freeze({ x_column: "ticker", y_column: "return_pct", sort_by: "y", sort_direction: "desc" });
  const bar = buildBarChartOption({ config }, rows);
  assert.equal(bar.yAxis.axisLabel.formatter, "{value}%");
  assert.equal(bar.xAxis.axisLine.onZero, true);
  assert.equal(bar.xAxis.axisLine.show, true);
  assert.deepEqual(bar.xAxis.data, ["ALP · 2", "BAY", "ALP · 1", "NTH"]);
  assert.deepEqual(bar.series[0].data, [3.2, 0, -1.6, null]);
  assert.equal(bar.series[0].name, "Return (%)");
  assert.equal(bar.legend.show, false);
});

test("saved categorical lines preserve explicit settings and literal labels that look like suffixes", async () => {
  const { buildLineChartOption } = await options;
  const rows = [{ item: "A", n: 1 }, { item: "A · 1", n: 2 }, { item: "A", n: 3 }];
  const config = Object.freeze({ x_column: "item", y_column: "n", smooth: true, show_legend: true });
  const line = buildLineChartOption({ config }, rows);
  assert.equal(line.series[0].type, "line");
  assert.equal(line.series[0].smooth, true);
  assert.equal(line.legend.show, true);
  assert.deepEqual(line.xAxis.data, ["A · 2", "A · 3", "A · 1"]);
  assert.deepEqual(line.series[0].data, [1, 3, 2]);
});

test("metric labels use only explicit units and keep an existing label intact", async () => {
  const { chartMetric } = await charts;
  assert.equal(chartMetric("return_pct").label, "Return (%)");
  assert.equal(chartMetric("duration_ms").label, "Duration (ms)");
  assert.equal(chartMetric("cost_USD").label, "Cost (USD)");
  assert.equal(chartMetric("Return (%)").label, "Return (%)");
  assert.equal(chartMetric("rate").label, "Rate");
  assert.equal(chartMetric("price").label, "Price");
});
