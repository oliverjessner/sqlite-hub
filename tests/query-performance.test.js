const assert = require("node:assert/strict");
const test = require("node:test");

test("stale result tabs migrate to Results and Messages remains a valid choice", async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const key = "sqlite_hub_sql_editor_active_tab";
  const storage = new Map([[key, "performance"]]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: name => storage.get(name), setItem: (name, value) => storage.set(name, value) },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete globalThis.localStorage;
  });

  const store = await import("../frontend/js/store.js?legacy-performance");
  assert.equal(store.getState().editor.activeTab, "results");
  assert.equal(storage.get(key), "results");
  store.setEditorTab("messages");
  assert.equal(storage.get(key), "messages");
  store.setEditorTab("performance");
  assert.equal(store.getState().editor.activeTab, "results");
  assert.equal(storage.get(key), "results");
});

test("the two editor tabs share collapsed batch metrics and the grid keeps its own count", async () => {
  const { getState, getQueryPerformance } = await import("../frontend/js/store.js");
  const { renderEditorView } = await import("../frontend/js/views/editor.js");
  const state = getState();
  state.connections.active = { id: "local", label: "Sample" };
  state.editor.historyPanelVisible = false;
  assert.equal(getQueryPerformance(state), null);
  const render = () => renderEditorView(state).main;
  assert.match(render(), /No query run yet/);
  assert.doesNotMatch(render(), /data-query-performance|set-editor-tab|IDLE|editor-splitter/);
  state.editor.executing = true;
  assert.match(render(), /Running query/);
  assert.doesNotMatch(render(), /No query run yet/);
  state.editor.executing = false;
  state.editor.error = { code: "QUERY_FAILED", message: "Invalid query" };
  state.editor.activeTab = "messages";
  assert.match(render(), /Details are available after a successful run/);
  assert.match(render(), /role="alert"/);
  state.editor.error = null;
  state.editor.result = {
    statements: [
      { index: 0, keyword: "SELECT", kind: "resultSet", rowCount: 7 },
      { index: 1, keyword: "UPDATE", kind: "mutation", changes: 3 },
      { index: 2, keyword: "SELECT", kind: "resultSet", rowCount: 1 },
    ],
    affectedRowCount: 3, timingMs: 12500, memoryBytes: 2048,
    columns: ["title"], rows: [{ title: "Final row" }], sql: "SELECT title FROM notes",
  };
  for (const activeTab of ["performance", "results", "messages"]) {
    state.editor.activeTab = activeTab;
    const html = render();
    assert.deepEqual([...html.matchAll(/data-action="set-editor-tab"\s+data-tab="(\w+)"/g)].map(m => m[1]), ["results", "messages"]);
    assert.match(html, /data-tab="results"[^>]*>\s*results\s*<span[^>]*>1<\/span>/);
    assert.match(html, /<details class="dropdown-button [^>]+data-query-performance>/);
    assert.doesNotMatch(html, /data-tab="performance"|performance-metrics-grid|metric-card|Memory_Size|<details[^>]*open[^>]*data-query-performance/);
    assert.match(html, /<dt>Execution Time<\/dt><dd>12\.5s<\/dd>/);
    assert.match(html, /<dt>Statements<\/dt><dd>3<\/dd>/);
    assert.match(html, /<dt>Rows Returned<\/dt><dd>8<\/dd>/);
    assert.match(html, /<dt>Rows Affected<\/dt><dd>3<\/dd>/);
    assert.match(html, /<dt>Result Size<\/dt><dd>2\.0 KB<\/dd>/);
    if (activeTab === "messages") assert.match(html, /UPDATE #2/);
    else assert.match(html, /Final row/);
  }
});
