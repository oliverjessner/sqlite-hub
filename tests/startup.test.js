const assert = require("node:assert/strict");
const test = require("node:test");

const active = { id: "local", label: "Notes", path: "/notes.db" };
const connections = ["/api/connections/active", "/api/connections/recent", "/api/connections/tags"];
const startup = [...connections, "/api/settings"];
const ok = data => Response.json({ success: true, data });

async function fixture(t, hash) {
  const previousWindow = global.window;
  t.after(() => { global.window = previousWindow; });
  let change;
  const location = { hash };
  global.window = {
    location,
    history: { replaceState(_state, _title, hash) { location.hash = hash; } },
    addEventListener(event, listener) { if (event === "hashchange") change = listener; },
  };
  const handlers = {
    "/api/connections/active": () => ok(active),
    "/api/connections/recent": () => ok([active]),
    "/api/connections/tags": () => ok([]),
    "/api/settings": () => ok({}),
    "/api/settings/mcp": () => ok({}),
    "/api/settings/version-check": () => ok({}),
    "/api/db/status": () => ok({ connected: true, activeConnection: active }),
    "/api/sql/history": () => ok({ items: [{ id: 1, rawSql: "SELECT 1" }] }),
  };
  const paths = [];
  t.mock.method(globalThis, "fetch", async url => {
    const path = url.split("?")[0];
    paths.push(path);
    return handlers[path]();
  });

  const store = await import(`../frontend/js/store.js?startup=${encodeURIComponent(t.name)}`);
  const { createRouter } = await import("../frontend/js/router.js");
  const router = createRouter(store.setRoute, store.prepareDocumentNavigation);
  return {
    store, handlers,
    start: () => router.start(store.initializeApp),
    navigate(next) { location.hash = next; return change(); },
    checkRequests(expected) { assert.deepEqual(paths.splice(0).sort(), expected.toSorted()); },
  };
}

test("Connections startup keeps the first error visible and still refreshes on demand and on return", async t => {
  const { store, handlers, start, navigate, checkRequests } = await fixture(t, "#/connections");
  handlers["/api/connections/active"] = () => ok(null);
  handlers["/api/connections/tags"] = () => Response.json({
    success: false, error: { code: "TAG_ERROR", message: "Could not load tags" },
  }, { status: 500 });

  await start();
  checkRequests(startup);
  assert.equal(store.getState().connections.error.code, "TAG_ERROR");
  assert.deepEqual(store.getState().connections.recent, [active]);

  handlers["/api/connections/tags"] = () => ok([{ id: "notes" }]);
  await store.refreshCurrentRoute();
  checkRequests(connections);
  assert.equal(store.getState().connections.error, null);
  assert.deepEqual(store.getState().connections.tags, [{ id: "notes" }]);

  handlers["/api/connections/active"] = () => ok(active);
  await navigate("#/");
  checkRequests([...connections, "/api/db/status"]);
  assert.deepEqual(store.getState().connections.active, active);
});

test("Settings startup reuses the initial response and runs its page-specific checks once", async t => {
  const { store, start, navigate, checkRequests } = await fixture(t, "#/settings");
  const checks = ["/api/settings/mcp", "/api/settings/version-check"];
  await start();
  checkRequests([...startup, "/api/db/status", ...checks]);
  assert.equal(store.getState().route.name, "settings");
  await navigate("#/editor");
  checkRequests(["/api/sql/history"]);
  await navigate("#/settings");
  checkRequests(["/api/settings", ...checks]);
});

test("navigation during startup loads only the latest route after the active database is known", async t => {
  const { store, handlers, start, navigate, checkRequests } = await fixture(t, "#/documents/first");
  const pending = Promise.withResolvers();
  handlers["/api/connections/active"] = () => pending.promise;
  const views = [];
  store.subscribe(state => views.push(state.route.name));
  const initializing = start();
  assert.equal(store.getState().route.params.documentId, "first");
  await navigate("#/settings");
  await navigate("#/editor/results");
  checkRequests(startup);
  assert.deepEqual(views, []);
  pending.resolve(ok(active));
  await initializing;
  checkRequests(["/api/db/status", "/api/sql/history"]);
  assert.deepEqual([...new Set(views)], ["editorResults"]);
  const { ready, route, editor } = store.getState();
  assert.equal(ready, true);
  assert.equal(route.name, "editorResults");
  assert.equal(editor.activeTab, "results");
  assert.equal(editor.history[0].rawSql, "SELECT 1");
});

test("a direct link to another connection never opens a table from the active database", async t => {
  const { store, start, checkRequests } = await fixture(t, "#/sheets/notes?connection=other");
  await start();
  checkRequests([...startup, "/api/db/status"]);
  const { dataBrowser, route } = store.getState();
  assert.equal(dataBrowser.mode, "sheets");
  assert.equal(dataBrowser.table, null);
  assert.equal(route.params.connectionId, "other");
});
