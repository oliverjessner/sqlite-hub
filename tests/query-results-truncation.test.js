const assert = require("node:assert/strict");
const test = require("node:test");

function resultWithRows(count) {
  return {
    columns: ["title"],
    rows: Array.from({ length: count }, (_, index) => ({ title: `Item ${index + 1}` })),
  };
}

test("query results render an explicit truncation notice", async () => {
  const { renderQueryResultsPane } = await import("../frontend/js/components/queryResults.js");
  const html = renderQueryResultsPane({
    columns: ["id"],
    rows: [{ id: 1 }, { id: 2 }],
    truncated: true,
    rowLimit: 2,
  });

  assert.match(html, /Showing the first 2 rows/);
  assert.match(html, /export it to process the complete result set/);
});

test("the SQL Editor renders all 100 rows and only the initial window above that threshold", async () => {
  const { renderQueryResultsPane } = await import("../frontend/js/components/queryResults.js");
  const options = { editable: true, revision: 7 };
  const small = renderQueryResultsPane(resultWithRows(100), options);
  assert.equal(small.match(/data-action="select-editor-row"/g).length, 100);
  assert.match(small, /data-row-index="99"/);
  assert.doesNotMatch(small, /data-virtual-results|aria-rowcount/);

  const large = renderQueryResultsPane(resultWithRows(101), options);
  assert.match(large, /data-virtual-results/);
  assert.match(large, /data-revision="7"/);
  assert.match(large, /aria-rowcount="102"/);
  assert.equal(large.match(/data-result-row/g).length, 32);
  assert.match(large, /data-row-index="31" aria-rowindex="33"/);
  assert.doesNotMatch(large, /Item 33<|Item 101<|Showing the first/);
});

test("Charts still renders the full static result and its column actions", async () => {
  const { renderQueryResultsPane } = await import("../frontend/js/components/queryResults.js");
  const html = renderQueryResultsPane(resultWithRows(101), { resultScope: "charts", sortAction: null });
  assert.equal(html.match(/<td /g).length, 101);
  assert.match(html, /Item 101</);
  assert.match(html, /data-action="open-copy-column-modal"[^>]*data-result-scope="charts"/);
  assert.doesNotMatch(html, /data-virtual-results|data-result-row|sort-editor-results-column|select-editor-row/);
});

test("offscreen rows use absolute result indices and escape cell content while preserving value badges", async () => {
  const { queryGridRows } = await import("../frontend/js/components/queryResults.js");
  const { renderDataGridRow } = await import("../frontend/js/components/dataGrid.js");
  const columns = ["title", "missing", "empty"];
  const row = { title: '<b>"A&B"</b>', missing: null, empty: "" };
  const render = editable => renderDataGridRow(queryGridRows(columns, { virtual: true, editable }), row, 4999);
  const html = render(true);
  assert.match(html, /data-action="select-editor-row"/);
  assert.match(html, /data-row-index="4999" aria-rowindex="5001"/);
  assert.match(html, /&lt;b&gt;&quot;A&amp;B&quot;&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, /data-value-state="null"/);
  assert.match(html, /data-value-state="empty"/);
  const readOnly = render(false);
  assert.match(readOnly, /data-row-index="4999"/);
  assert.doesNotMatch(readOnly, /select-editor-row/);
});
