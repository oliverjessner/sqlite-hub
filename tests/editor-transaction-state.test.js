const assert = require("node:assert/strict");
const test = require("node:test");

async function fixture(t, transactionId = "tx-one") {
  const previousWindow = global.window;
  global.window = { setTimeout() {}, clearTimeout() {} };
  t.after(() => { global.window = previousWindow; });
  const active = { id: "one", label: "First", path: "/first.db" };
  const other = { id: "two", label: "Second", path: "/second.db" };
  const session = { active, transactionId, requests: [] };
  const ok = data => Response.json({ success: true, data, metadata: { transactionId: session.transactionId } });
  const fail = (code, details) => Response.json({ success: false, error: { code, message: code, details } }, { status: 409 });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/api/connections/active") return ok(session.active);
    if (url === "/api/connections/recent") return ok([active, other]);
    if (url === "/api/connections/tags") return ok([]);
    if (url.startsWith("/api/sql/history?")) return ok({ items: [] });
    const body = options.body && JSON.parse(options.body);
    session.requests.push({ url, body });
    if (url === "/api/connections/open") return fail("NOT_FOUND");
    if (url === "/api/sql/execute") {
      if (session.failSql) return fail("SQLITE_CONSTRAINT");
      return ok({ statements: [], sql: body.sql });
    }
    if (url === "/api/sql/transaction") {
      if (session.failCommit) return fail("SQLITE_CONSTRAINT_FOREIGNKEY");
      session.transactionId = null;
      return ok({});
    }
    if (url === "/api/connections/select-active") {
      if (session.transactionId) {
        return fail("TRANSACTION_OPEN", { connectionId: active.id, transactionId: session.transactionId });
      }
      session.active = other;
      return ok(other);
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  const store = await import(`../frontend/js/store.js?transaction=${encodeURIComponent(t.name)}`);
  await store.setRoute({ name: "connections", path: "/connections", params: {} });
  return { session, store };
}

test("cancelling any active connection change preserves the transaction without submitting the request", async t => {
  const { store, session } = await fixture(t);
  assert.equal((await store.selectConnection("one")).id, "one");
  assert.equal(store.getState().modal, null);
  const target = { path: "/second.db" };
  for (const change of [
    () => store.selectConnection("two"),
    () => store.submitOpenConnection(target),
    () => store.submitCreateConnection(target),
    () => store.submitEditConnection("one", target),
    () => store.removeConnection("one"),
    () => store.submitImportSql({ sqlFilePath: "/dump.sql", targetConnectionId: "two" }),
  ]) {
    const pending = change();
    assert.equal(store.getState().modal.kind, "transaction-switch");
    store.closeModal();
    assert.equal(await pending, null);
    assert.equal(store.getState().connections.transactionId, "tx-one");
    assert.equal(store.getState().connections.loading, false);
    assert.deepEqual(session.requests, []);
  }
});

test("Open Database keeps the draft after resolving a transaction and failing to open the file", async t => {
  const { store, session } = await fixture(t);
  const draft = { path: "/missing.db", label: "Research", readOnly: true };
  store.openModal("open-connection");
  const pending = store.submitOpenConnection(draft);
  assert.equal(store.getState().modal.kind, "transaction-switch");
  assert.equal(await store.resolveEditorTransaction("rollback", true), true);
  assert.equal(await pending, null);
  assert.deepEqual(session.requests[1], { url: "/api/connections/open", body: draft });
  const { modal } = store.getState();
  assert.equal(modal.kind, "open-connection");
  assert.equal(modal.submitting, false);
  assert.equal(modal.error.code, "NOT_FOUND");
  assert.deepEqual(modal.draft, draft);
});

test("a failed commit keeps the original database and waits for an explicit new choice", async t => {
  const { store, session } = await fixture(t);
  session.failCommit = true;
  const pending = store.selectConnection("two");
  assert.equal(await store.resolveEditorTransaction("commit", true), false);
  const { modal, connections } = store.getState();
  assert.equal(modal.error.code, "SQLITE_CONSTRAINT_FOREIGNKEY");
  assert.equal(modal.submitting, false);
  assert.equal(connections.active.id, "one");
  assert.equal(connections.transactionId, "tx-one");
  assert.deepEqual(session.requests, [{
    url: "/api/sql/transaction",
    body: { action: "commit", connectionId: "one", transactionId: "tx-one" },
  }]);
  session.failCommit = false;
  const resolving = store.resolveEditorTransaction("rollback", true);
  store.closeModal();
  assert.equal(store.getState().modal.submitting, true);
  assert.equal(await store.resolveEditorTransaction("commit", true), false);
  assert.equal(await resolving, true);
  assert.equal((await pending).id, "two");
  assert.equal(session.requests[1].body.action, "rollback");
  assert.equal(session.requests[2].url, "/api/connections/select-active");
  assert.equal(session.requests.length, 3);
  assert.equal(store.getState().connections.transactionId, null);
});

test("a stale switch prompt cannot end a different transaction", async t => {
  const { store, session } = await fixture(t);
  const pending = store.selectConnection("two");
  session.transactionId = "replacement";
  await store.refreshTransactionStatus();
  assert.equal(await store.resolveEditorTransaction("commit", true), false);
  assert.equal(await pending, null);
  assert.equal(store.getState().connections.transactionId, "replacement");
  assert.deepEqual(session.requests, []);
});

test("the server can report a new transaction before switching and Cancel never retries", async t => {
  const { store, session } = await fixture(t, null);
  session.transactionId = "new";
  const pending = store.selectConnection("two");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.getState().modal.kind, "transaction-switch");
  store.closeModal();
  assert.equal(await pending, null);
  assert.equal(store.getState().connections.transactionId, "new");
  assert.equal(session.requests.length, 1);
});

test("status follows the connection across changed drafts and SQLite rollback on error", async t => {
  const { store, session } = await fixture(t, null);
  store.setCurrentQuery("BEGIN");
  session.transactionId = "new";
  const run = store.executeCurrentQuery();
  store.setCurrentQuery("SELECT 1");
  assert.equal(await run, false);
  assert.equal(store.getState().connections.transactionId, "new");
  assert.equal(store.getState().editor.sqlText, "SELECT 1");
  session.failSql = true;
  assert.equal(await store.executeCurrentQuery(), false);
  assert.equal(store.getState().connections.transactionId, "new");
  session.transactionId = null;
  assert.equal(await store.executeCurrentQuery(), false);
  assert.equal(store.getState().connections.transactionId, null);
  assert.equal(session.requests.length, 3);
});
