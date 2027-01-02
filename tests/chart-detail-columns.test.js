const assert = require("node:assert/strict");
const test = require("node:test");

const charts = import("../frontend/js/lib/queryCharts.js");

function chart(chartType, config) {
  return Object.freeze({ chartType, config: Object.freeze(config) });
}

test("chart previews prioritize fields in chart order without changing the source used for export", async () => {
  const { chartPreviewColumns } = await charts;
  const result = Object.freeze({
    columns: Object.freeze(["rank", "volume", "period", "return_pct", "ticker", "note"]),
    rows: Object.freeze([
      Object.freeze({ rank: 1, volume: 8, period: "eod", return_pct: -1.5, ticker: "ALP", note: null }),
    ]),
  });
  const definitions = Object.freeze([
    chart("bar", { x_column: "ticker", y_column: "return_pct" }),
    chart("line", { x_column: "ticker", y_column: "volume" }),
    chart("line", { x_column: "missing", y_column: "volume" }),
  ]);
  const original = structuredClone({ result, definitions });
  assert.deepEqual(chartPreviewColumns(result, definitions),
    ["ticker", "return_pct", "volume", "rank", "period", "note"]);
  assert.deepEqual({ result, definitions }, original);
});

test("scatter and pie fields keep their mapping order even with no rows", async () => {
  const { chartPreviewColumns } = await charts;
  const result = { columns: ["id", "amount", "label", "group", "size", "y", "x"], rows: [] };
  const definitions = [
    chart("scatter", { x_column: "x", y_column: "y", size_column: "size", series_column: "group" }),
    chart("pie", { label_column: "label", value_column: "amount" }),
  ];
  assert.deepEqual(chartPreviewColumns(result, definitions), ["x", "y", "size", "group", "label", "amount", "id"]);
});

test("preview ordering preserves duplicate result columns and handles missing inputs", async () => {
  const { chartPreviewColumns } = await charts;
  const result = { columns: ["note", "price", "price", "note"], rows: [] };
  const definitions = [chart("bar", { x_column: "absent", y_column: "price" })];
  assert.deepEqual(chartPreviewColumns(result, definitions), ["price", "price", "note", "note"]);
  assert.deepEqual(chartPreviewColumns(result, []), ["note", "price", "price", "note"]);
  assert.deepEqual(chartPreviewColumns(null, definitions), []);
});

test("a one-row pie uses every numeric column in query order", async () => {
  const { chartPreviewColumns } = await charts;
  const result = {
    columns: ["period", "north", "south", "west"],
    rows: [{ period: "Jan", north: 8, south: 10, west: 12 }],
  };
  const pie = chart("pie", { label_column: "period", value_column: "west" });
  assert.deepEqual(chartPreviewColumns(result, [pie]), ["north", "south", "west", "period"]);
});
