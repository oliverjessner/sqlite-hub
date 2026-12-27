const assert = require("node:assert/strict");
const test = require("node:test");

async function fixture(t) {
  const previousWindow = global.window;
  const previousFetch = global.fetch;
  const requests = [];
  let connection = { id: "one" };
  const ok = data => Response.json({ success: true, data });

  global.window = { setTimeout() {}, clearTimeout() {} };
  global.fetch = async (url, options) => {
    if (url === "/api/sql/execute") {
      const { sql } = JSON.parse(options.body);
      const { promise, resolve, reject } = Promise.withResolvers();
      requests.push({ sql, finish: () => resolve(ok({ sql, statementCount: 1, statements: [{ sql }] })), reject });
      return promise;
    }
    if (url === "/api/connections/select-active") {
      connection = JSON.parse(options.body);
      return ok(connection);
    }
    if (url === "/api/connections/active") return ok(connection);
    if (url.startsWith("/api/connections/")) return ok([]);
    if (url.startsWith("/api/sql/history?")) return ok({ items: [{ id: 1, rawSql: "SELECT 2" }] });
    if (url === "/api/documents") return ok({ items: [], folders: [] });
    throw new Error(`Unexpected request: ${url}`);
  };
  t.after(() => {
    global.fetch = previousFetch;
    global.window = previousWindow;
  });

  const store = await import(`../frontend/js/store.js?background=${encodeURIComponent(t.name)}`);
  await store.setRoute({ name: "connections", path: "/connections", params: {} });
  await store.setRoute({ name: "editor", path: "/editor", params: {} });
  store.setCurrentQuery("SELECT 1");
  return { store, requests };
}

test("compact history is temporary on navigation and reveals the editor when running a query", async t => {
  const { store, requests } = await fixture(t);
  const { renderEditorView } = await import("../frontend/js/views/editor.js");
  store.setQueryHistoryCompact(true);
  store.setQueryHistoryPanelVisibility(true);
  const { main } = renderEditorView(store.getState());
  assert.match(main, /Back to Editor/);
  assert.doesNotMatch(main, /data-bind="current-query"|data-action="execute-query"/);
  await store.setRoute({ name: "documents", path: "/documents", params: {} });
  await store.setRoute({ name: "editor", path: "/editor", params: {} });
  assert.equal(store.getState().editor.historyPanelVisible, false);
  assert.equal(store.getState().editor.sqlText, "SELECT 1");
  assert.equal(requests.length, 0);
  store.setQueryHistoryPanelVisibility(true);
  const running = store.runQueryHistoryItem(1);
  assert.equal(store.getState().editor.historyPanelVisible, false);
  assert.match(renderEditorView(store.getState()).main, /data-bind="current-query"/);
  assert.equal(requests[0].sql, "SELECT 2");
  requests[0].finish();
  assert.equal(await running, true);
});

test("pending SQL blocks duplicate runs without blocking navigation or erasing a document draft", async t => {
  const { store, requests } = await fixture(t);
  const { renderEditorView } = await import("../frontend/js/views/editor.js");
  const pending = store.executeCurrentQuery();
  const { main } = renderEditorView(store.getState());
  assert.match(main, /data-action="execute-query"[^>]*disabled/);
  assert.match(main, /data-action="run-query-history"[^>]*disabled/);
  assert.equal(await store.executeCurrentQuery(), false);
  assert.equal(await store.runQueryHistoryItem(1), false);
  assert.equal(store.getState().editor.sqlText, "SELECT 1");
  assert.equal(requests.length, 1);

  await store.setRoute({ name: "documents", path: "/documents", params: {} });
  store.updateCurrentDocumentDraftField("content", "Unsaved notes");
  requests[0].finish();
  assert.equal(await pending, true);
  const { route, documents, editor } = store.getState();
  assert.equal(route.name, "documents");
  assert.equal(documents.draftContent, "Unsaved notes");
  assert.equal(documents.dirty, true);
  assert.equal(editor.result.sql, "SELECT 1");
  assert.equal(editor.executing, false);
});

test("a previous database's history run cannot replace results or end a newer request", async t => {
  const { store, requests } = await fixture(t);
  const previous = store.runQueryHistoryItem(1);
  assert.equal(requests[0].sql, "SELECT 2");
  await store.selectConnection("two");
  assert.deepEqual(store.getState().editor.history, []);
  store.setCurrentQuery("SELECT 3");
  const current = store.executeCurrentQuery();
  requests[0].finish();
  assert.equal(await previous, false);
  assert.equal(store.getState().editor.result, null);
  assert.equal(store.getState().editor.executing, true);
  requests[1].finish();
  assert.equal(await current, true);
  assert.equal(store.getState().editor.result.sql, "SELECT 3");
  await store.selectConnection("one");
  assert.equal(store.getState().editor.result, null);
});

test("a late error in another tab and a late result for an edited draft are ignored", async t => {
  const { store, requests } = await fixture(t);
  const previous = store.executeCurrentQuery();
  await store.insertAdvisorQuery("SELECT 2");
  requests[0].reject(new Error("Previous query failed"));
  assert.equal(await previous, false);
  assert.equal(store.getState().editor.error, null);
  const current = store.executeCurrentQuery();
  store.setCurrentQuery("SELECT 3");
  requests[1].finish();
  assert.equal(await current, false);
  const { editor } = store.getState();
  assert.equal(editor.sqlText, "SELECT 3");
  assert.equal(editor.result, null);
  assert.equal(editor.executing, false);
});

test("SQL confirmation only runs the reviewed draft and releases the modal before execution", async t => {
  const { store, requests } = await fixture(t);
  store.setCurrentQuery("CREATE TABLE example (id INTEGER)");
  await store.executeCurrentQuery();
  store.setCurrentQuery("CREATE TABLE other (id INTEGER)");
  assert.equal(await store.submitBackupSafetyChoice("continue"), false);
  assert.equal(requests.length, 0);

  await store.executeCurrentQuery();
  await store.selectConnection("two");
  assert.equal(await store.submitBackupSafetyChoice("continue"), false);
  assert.equal(requests.length, 0);
  assert.equal(store.getState().editor.sqlText, "");

  store.setCurrentQuery("CREATE TABLE second_db (id INTEGER)");
  await store.executeCurrentQuery();
  const pending = store.submitBackupSafetyChoice("continue");
  assert.equal(store.getState().modal, null);
  assert.equal(store.getState().editor.executing, true);
  store.openModal("settings");
  requests[0].finish();
  await pending;
  assert.equal(store.getState().modal.kind, "settings");
});
