const assert = require("node:assert/strict");
const test = require("node:test");

test("the SQL editor shows the failing statement, hint and reference without exposing internals", async t => {
  const { renderEditorView } = await import("../frontend/js/views/editor.js");
  const store = await import("../frontend/js/store.js");
  const diagnostics = {
    requestId: "test-request",
    category: "sql",
    statusCode: 400,
    statementIndex: 2,
    statementCount: 3,
    retryable: false,
    hint: "Check <items> against the active schema.",
    stack: "private trace",
  };
  t.mock.method(globalThis, "fetch", async () => Response.json({
    success: false,
    warnings: ["No changes were committed."],
    error: {
      code: "QUERY_FAILED",
      sqliteCode: "SQLITE_ERROR",
      message: "no such table: <items>",
      details: { stack: "private stack" },
      diagnostics,
    },
  }, { status: 400 }));

  const sql = "SELECT 1; SELECT * FROM items; SELECT 3;";
  store.setCurrentQuery(sql);
  assert.equal(await store.executeCurrentQuery(), false);
  const state = store.getState();
  assert.equal(state.editor.activeTab, "messages");
  assert.equal(state.editor.error.diagnostics.retryable, false);
  assert.equal(state.editor.error.status, 400);
  assert.equal(store.getQueryMessages(state).at(-1).value, sql);
  const { main } = renderEditorView(state);
  assert.match(main, /role="alert"/);
  assert.match(main, /Statement 2 of 3 · QUERY_FAILED · SQLITE_ERROR/);
  assert.match(main, /no such table: &lt;items&gt;/);
  assert.match(main, /Check &lt;items&gt; against the active schema/);
  assert.match(main, /HTTP 400 · Request ID test-request/);
  assert.match(main, /No changes were committed/);
  assert.doesNotMatch(main, /<items>|private trace|private stack/);
});

test("network failures have a useful message and never retry SQL or downloads", async t => {
  const api = await import("../frontend/js/api.js");
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("private network trace");
  });
  const expected = { code: "NETWORK_ERROR", message: /Check that the server is running/, status: 0 };
  await assert.rejects(api.executeSql("SELECT 1"), expected);
  await assert.rejects(api.downloadQueryCsv("SELECT 1"), expected);
  assert.equal(fetch.mock.callCount(), 2);
});

test("unexpected responses never display HTML or parser output and retain the request ID", async t => {
  const api = await import("../frontend/js/api.js");
  const responses = [
    new Response("<html>private proxy response</html>", {
      status: 502,
      headers: { "content-type": "text/html", "x-request-id": "proxy-id" },
    }),
    new Response("{invalid", { headers: { "content-type": "application/json" } }),
    Response.json({ message: "private error page" }),
    Response.json({ success: true, data: {} }),
    new Response("<html>private proxy response</html>"),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  const expected = { code: "INVALID_RESPONSE", message: "SQLite Hub returned an unexpected response." };
  await assert.rejects(api.getHealth(), error => {
    assert.equal(error.status, 502);
    assert.equal(error.code, expected.code);
    assert.equal(error.message, expected.message);
    assert.equal(error.diagnostics.requestId, "proxy-id");
    return true;
  });
  await assert.rejects(api.getHealth(), expected);
  await assert.rejects(api.getHealth(), expected);
  await assert.rejects(api.executeSql("SELECT 1"), expected);
  await assert.rejects(api.downloadQueryCsv("SELECT 1"), expected);
});

test("download failures keep legacy messages, details and warnings without diagnostics", async t => {
  const api = await import("../frontend/js/api.js");
  const details = { column: "title" };
  const warnings = ["Export skipped."];
  t.mock.method(globalThis, "fetch", async () => Response.json({
    success: false, message: "Invalid column.", error: { code: "VALIDATION_ERROR", details }, warnings,
  }, { status: 400 }));
  await assert.rejects(api.downloadQueryExport("SELECT missing", "json"), {
    status: 400, message: "Invalid column.", code: "VALIDATION_ERROR", details, warnings,
  });
});

test("JSON attachments remain downloadable even when the data includes an error field", async t => {
  const api = await import("../frontend/js/api.js");
  const previous = globalThis.document;
  t.after(() => { globalThis.document = previous; });
  const link = { click: t.mock.fn(), remove() {} };
  globalThis.document = { createElement: () => link, body: { appendChild() {} } };
  t.mock.method(globalThis, "fetch", async () => Response.json([{ error: "row" }], {
    headers: { "content-disposition": 'attachment; filename="items.json"' },
  }));
  const result = await api.downloadQueryExport("SELECT error FROM items", "json");
  assert.equal(result.filename, "items.json");
  assert.equal(link.click.mock.callCount(), 1);
});
