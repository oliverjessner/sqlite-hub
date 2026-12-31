const assert = require("node:assert/strict");
const test = require("node:test");

async function fixture() {
  const { getState } = await import("../frontend/js/store.js");
  const state = getState();
  state.connections.active = { id: "local", label: "Notes & <Ideas>" };
  state.editor.sqlText = "SELECT title FROM notes";
  state.modal = { kind: "query-export", filename: "notes" };
  return state;
}

function buttons(html, action) {
  return (html.match(/<button\b[^>]*>/g) ?? []).filter(tag => tag.includes(`data-action="${action}"`));
}

function assertSources(html, selected, disabled = []) {
  const controls = buttons(html, "set-query-export-source");
  assert.equal(controls.length, 2);
  for (const source of ["displayed", "run"]) {
    const tag = controls.find(button => button.includes(`data-source="${source}"`));
    assert.ok(tag, source);
    assert.ok(tag.includes(`aria-pressed="${source === selected}"`), tag);
    assert.equal(/\sdisabled[\s>]/.test(tag), disabled.includes(source), tag);
  }
}

test("the modified indicator remains mounted and follows displayed SQL with the editor collapsed", async () => {
  const { renderEditorView } = await import("../frontend/js/views/editor.js");
  const state = await fixture();
  state.editor.editorPanelVisible = false;
  state.editor.historyPanelVisible = false;
  state.editor.activeTab = "results";
  const render = () => renderEditorView(state, { isResultsRoute: true }).main;
  assert.match(render(), /No query run yet/);
  assert.doesNotMatch(render(), /data-query-modified|editor-splitter/);
  state.editor.result = { sql: state.editor.sqlText, columns: ["title"], rows: [], statements: [] };
  assert.doesNotMatch(render(), /No query run yet|editor-splitter/);
  assert.match(render(), /data-query-modified[^>]*hidden/);
  state.editor.sqlText = "SELECT 2";
  const modified = render();
  assert.match(modified, /data-query-modified[^>]*>\s*<span[^>]*>Query modified</);
  assert.doesNotMatch(modified, /data-query-modified[^>]*hidden|data-bind="current-query"/);
  state.editor.sqlText = state.editor.result.sql;
  assert.match(render(), /data-query-modified[^>]*hidden/);
});

test("export offers a new read-only run by default only when there is no result set", async () => {
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const state = await fixture();
  const initial = renderModal(state);
  assertSources(initial, "run", ["displayed"]);
  assert.match(initial, /Displayed rows/);
  assert.match(initial, /Run full query/);
  assert.match(initial, /<form data-form="query-export" data-export-modal/);
  assert.match(initial, /Run query &amp; export <span data-run-format>CSV</);
  assert.doesNotMatch(initial, /data-export-format=|1,Acme/);
  assert.match(initial, /Notes &amp; &lt;Ideas&gt; in read-only mode without the preview limit/);
  assert.doesNotMatch(initial, /data-query-export-modified/);

  state.editor.result = { sql: state.editor.sqlText, columns: ["title"], rows: [] };
  const empty = renderModal(state);
  assertSources(empty, "displayed");
  assert.match(empty, /0 rows in result order/);
  assert.match(empty, /type="submit"[^>]*>Export 0 rows</);
  assert.doesNotMatch(empty, /data-run-format/);
  state.editor.sqlText = "";
  const cleared = renderModal(state);
  assertSources(cleared, "displayed", ["run"]);
  assert.match(cleared, /data-query-export-modified/);
});

test("the format example uses the configured CSV delimiter and never includes query data", async () => {
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const state = await fixture();
  const result = { sql: state.editor.sqlText, columns: ["secret"], rows: [{ secret: "private value" }] };
  const snapshot = {
    ...state,
    editor: { ...state.editor, result },
    settings: { data: { csvDelimiter: ";" } },
  };
  const html = renderModal(snapshot);
  assert.match(html, /data-query-export-example aria-live="polite"/);
  assert.match(html, /id;city\n1;Oslo/);
  assert.doesNotMatch(html, /secret|private value/);
  snapshot.settings.data.csvDelimiter = "<b>";
  assert.match(renderModal(snapshot), /id&lt;b&gt;city/);
  snapshot.modal = { ...snapshot.modal, format: "tsv" };
  assert.match(renderModal(snapshot), /id\tcity\n1\tOslo/);
});

test("displayed export explains sorting, truncation and BLOB previews alongside modified SQL", async () => {
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const state = await fixture();
  state.editor.result = {
    sql: "SELECT payload FROM notes",
    columns: ["<payload>"],
    rows: Array(5000).fill({ "<payload>": { __type: "blob", sizeBytes: 512, hexPreview: "FF" } }),
    truncated: true,
    rowLimit: 5000,
  };
  state.editor.resultSortColumn = "<payload>";
  state.editor.resultSortDirection = "desc";
  const displayed = renderModal(state);
  assertSources(displayed, "displayed");
  assert.match(displayed, /data-query-export-modified/);
  assert.match(displayed, /5,000 rows sorted by &lt;payload&gt; \(descending\)/);
  assert.match(displayed, /preview is limited to 5,000 rows/);
  assert.match(displayed, /BLOB values are exported as previews only/);
  assert.match(displayed, /grid sort does not apply/);
  assert.doesNotMatch(displayed, /<payload>|<Ideas>/);
  state.modal.source = "run";
  const rerun = renderModal(state);
  assertSources(rerun, "run");
  assert.match(displayed, /type="submit"[^>]*>Export 5,000 rows</);
  for (const html of [displayed, rerun]) {
    assert.match(html, /<select[^>]*name="format"[\s\S]*?<\/select>[\s\S]*?<input[^>]*name="filename"/);
    assert.deepEqual([...html.matchAll(/<option value="([^"]+)"/g)].map(match => match[1]),
      ["csv", "tsv", "md", "json", "parquet"]);
    assert.equal(buttons(html, "duplicate-query-as-table").length, 1);
    assert.equal(html.match(/type="submit"/g).length, 1);
  }
  for (const [format, label] of [["csv", "CSV"], ["tsv", "TSV"], ["md", "Markdown"], ["json", "JSON"], ["parquet", "Parquet"]]) {
    state.modal.format = format;
    const html = renderModal(state);
    assert.ok(html.includes(`<option value="${format}" selected>`));
    assert.ok(html.includes(`Run query &amp; export <span data-run-format>${label}</span>`));
  }
});

test("query source controls respect busy states and stay out of Browse exports", async () => {
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const state = await fixture();
  state.editor.result = { sql: state.editor.sqlText, columns: ["title"], rows: [{ title: "Test" }] };
  state.connections.transactionId = "open";
  for (const busy of ["executing", "resolving", "submitting"]) {
    state.editor.executing = busy === "executing";
    state.connections.resolvingTransaction = busy === "resolving";
    state.modal.submitting = busy === "submitting";
    const html = renderModal(state);
    assert.match(html, /data-transaction-export-warning/);
    assertSources(html, "displayed", ["displayed", "run"]);
  }
  state.modal = { kind: "data-export", filename: "notes.csv", format: "csv" };
  const browse = renderModal(state);
  assert.doesNotMatch(browse, /data-query-export-source|set-query-export-source|data-query-export-modified|data-query-export-example/);
  assert.match(browse, /data-transaction-export-warning/);
});

test("Browse places file formats before the filename and blocks export while busy or missing a table", async () => {
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const state = await fixture();
  state.modal = { kind: "data-export", filename: "notes & ideas.json", format: "json" };
  state.dataBrowser.selectedTable = "notes";
  state.dataBrowser.table = { name: "notes", rowCount: 1 };
  const browse = renderModal(state);
  assert.match(browse, /<form[^>]*data-form="data-export"[^>]*data-export-modal/);
  assert.match(browse, /<select[^>]*name="format"[\s\S]*?<\/select>[\s\S]*?<input[^>]*name="filename"[^>]*value="notes &amp; ideas\.json"/);
  assert.deepEqual([...browse.matchAll(/<option\b[^>]*value="([^"]+)"/g)].map(match => match[1]),
    ["csv", "tsv", "md", "json", "parquet"]);
  assert.match(browse, /<option value="json" selected>/);
  assert.doesNotMatch(browse, /<button[^>]*type="submit"[^>]*disabled/);
  for (const busy of ["executing", "resolving", "submitting", "loading", "changed", "missing"]) {
    state.editor.executing = busy === "executing";
    state.connections.resolvingTransaction = busy === "resolving";
    state.modal.submitting = busy === "submitting";
    state.dataBrowser.tableLoading = busy === "loading";
    state.dataBrowser.selectedTable = busy === "changed" ? "other" : "notes";
    if (busy === "missing") state.dataBrowser.table = null;
    assert.match(renderModal(state), /<button[^>]*type="submit"[^>]*disabled/, busy);
  }
});

test("the modified indicator and unrelated dialogs do not scan result cells for BLOB previews", async () => {
  const { renderEditorView } = await import("../frontend/js/views/editor.js");
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const state = await fixture();
  let reads = 0;
  state.editor.activeTab = "messages";
  state.editor.result = {
    sql: "SELECT payload FROM notes",
    columns: ["payload"],
    rows: [{ get payload() { reads += 1; return { __type: "blob" }; } }],
    statements: [],
  };
  state.modal = { kind: "data-export", filename: "notes" };
  renderEditorView(state);
  renderModal(state);
  assert.equal(reads, 0);

  state.modal.kind = "query-export";
  assert.match(renderModal(state), /BLOB values are exported as previews only/);
  assert.ok(reads > 0);
});
