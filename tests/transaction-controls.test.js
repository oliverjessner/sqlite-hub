const assert = require("node:assert/strict");
const test = require("node:test");

async function fixture() {
  const { getState } = await import("../frontend/js/store.js");
  const state = getState();
  state.connections.active = { id: "local", label: "Notes" };
  return state;
}

function buttons(html, action) {
  return (html.match(/<button\b[^>]*>/g) ?? []).filter(tag => tag.includes(`data-action="${action}"`));
}

function assertControls(html, action, disabled) {
  const controls = buttons(html, action);
  assert.ok(controls.length, `Missing ${action} buttons`);
  for (const tag of controls) {
    assert.equal(/\sdisabled[\s>]/.test(tag), disabled, tag);
  }
  return controls;
}

test("open transaction controls survive collapsed panels and the editor results route", async () => {
  const { renderEditorView } = await import("../frontend/js/views/editor.js");
  const state = await fixture();
  assert.doesNotMatch(renderEditorView(state).main, /data-transaction-status|resolve-transaction/);

  state.connections.transactionId = "private-transaction-id";
  for (const isResultsRoute of [false, true]) {
    state.editor.editorPanelVisible = !isResultsRoute;
    state.editor.historyPanelVisible = !isResultsRoute;
    state.editor.activeTab = isResultsRoute ? "results" : "messages";
    state.editor.result = { columns: ["title"], rows: [{ title: "Pending note" }], statements: [] };
    const { main } = renderEditorView(state, { isResultsRoute });
    assert.match(main, /data-transaction-status[\s\S]*Transaction open/);
    assert.doesNotMatch(main, /private-transaction-id/);
    assert.equal(assertControls(main, "resolve-transaction", false).length, 2);
    assert.match(main, /data-resolution="commit"[^>]*>COMMIT</);
    assert.match(main, /data-resolution="rollback"[^>]*>ROLLBACK</);
    if (isResultsRoute) {
      assert.match(main, /Pending note/);
      assert.doesNotMatch(main, /data-bind="current-query"/);
    }
  }
});

test("SQL and transaction resolution cannot run concurrently from the editor or history", async () => {
  const { renderEditorView } = await import("../frontend/js/views/editor.js");
  const state = await fixture();
  state.connections.transactionId = "open";
  state.editor.historyPanelVisible = true;
  state.editor.history = [{ id: 1, title: "Notes", queryType: "select", previewSql: "SELECT 1" }];
  for (const busy of ["executing", "resolving", "idle"]) {
    state.editor.executing = busy === "executing";
    state.connections.resolvingTransaction = busy === "resolving";
    const { main } = renderEditorView(state);
    for (const action of ["resolve-transaction", "execute-query", "run-query-history"]) {
      assertControls(main, action, busy !== "idle");
    }
  }
});

for (const scope of ["query", "data"]) {
  test(`${scope} exports wait for SQL and warn about uncommitted changes without removing formats`, async () => {
    const { renderModal } = await import("../frontend/js/components/modal.js");
    const state = await fixture();
    state.editor.sqlText = "SELECT 1";
    state.modal = { kind: `${scope}-export`, filename: "notes" };
    function assertExportControls(html, disabled) {
      if (scope === "query") return assertControls(html, "export-query-format", disabled);
      const controls = html.match(/<(?:select|input|button)\b[^>]*(?:name="format"|name="filename"|type="submit")[^>]*>/g) ?? [];
      assert.equal(controls.length, 3);
      for (const tag of controls) assert.equal(/\sdisabled[\s>]/.test(tag), disabled, tag);
      const formats = [...html.matchAll(/<option value="([^"]+)"/g)].map(match => match[1]);
      assert.deepEqual(formats, ["csv", "tsv", "md", "json", "parquet"]);
      return controls;
    }
    if (scope === "data") {
      state.dataBrowser.selectedTable = "notes";
      assertExportControls(renderModal(state), true);
      state.dataBrowser.table = { name: "notes", rowCount: 2, totalRowCount: 2 };
      state.dataBrowser.tableLoading = true;
      assertExportControls(renderModal(state), true);
      state.dataBrowser.tableLoading = false;
    }
    const initial = renderModal(state);
    assert.doesNotMatch(initial, /data-transaction-export-warning/);
    const available = assertExportControls(initial, false);

    state.editor.executing = true;
    assertExportControls(renderModal(state), true);
    state.editor.executing = false;
    state.connections.transactionId = "open";
    const open = renderModal(state);
    assert.match(open, /data-transaction-export-warning[^>]*>[^<]*uncommitted changes/);
    assert.deepEqual(assertExportControls(open, false), available);
    state.connections.resolvingTransaction = true;
    assertExportControls(renderModal(state), true);
    state.connections.resolvingTransaction = false;
    state.connections.transactionId = null;
    assert.doesNotMatch(renderModal(state), /data-transaction-export-warning/);
  });
}

test("a database change offers safe cancellation, commit or rollback on the original connection", async () => {
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const state = await fixture();
  state.connections.transactionId = "open";
  state.modal = { kind: "transaction-switch", databaseName: "<Notes>", targetName: "A & B" };
  const html = renderModal(state);
  assert.match(html, /&lt;Notes&gt;/);
  assert.match(html, /A &amp; B/);
  assert.match(html, /data-action="close-modal"[^>]*autofocus[^>]*>\s*Cancel/);
  assert.match(html, /data-resolution="commit"[^>]*>\s*Commit &amp; Switch/);
  assert.match(html, /data-resolution="rollback"[^>]*>\s*Rollback &amp; Switch/);
  assert.equal(assertControls(html, "resolve-transaction-switch", false).length, 2);

  state.modal.operation = "remove";
  state.modal.error = { message: "Failed <commit>" };
  const closing = renderModal(state);
  assert.match(closing, /Commit &amp; Close/);
  assert.match(closing, /Rollback &amp; Close/);
  assert.doesNotMatch(closing, /A &amp; B/);
  assert.match(closing, /Failed &lt;commit&gt;/);
  state.modal.submitting = true;
  const submitting = renderModal(state);
  assertControls(submitting, "resolve-transaction-switch", true);
  assertControls(submitting, "close-modal", true);
});
