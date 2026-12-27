const assert = require("node:assert/strict");
const test = require("node:test");

const first = { id: "local", label: "Notes", path: "/notes.db", sizeBytes: 65536 };
const empty = {
  file: { sizeBytes: 0, walSizeBytes: null, lastModifiedAt: "2026-01-01T10:00:00.000Z" },
  sqlite: { journalMode: "delete", pageSize: 4096, pageCount: 0 },
  estimatedSizeBytes: 0,
};
const wal = {
  file: { sizeBytes: 4096, walSizeBytes: 8272, lastModifiedAt: "2026-01-01T11:00:00.000Z" },
  sqlite: { journalMode: "wal", pageSize: 4096, pageCount: 3 },
  estimatedSizeBytes: 12288,
};
const unknown = {
  file: { sizeBytes: null, walSizeBytes: null, lastModifiedAt: null },
  sqlite: { journalMode: null, pageSize: null, pageCount: null },
  estimatedSizeBytes: null,
};
const ok = data => Response.json({ success: true, data });
const status = (activeConnection, storage) => ok({ connected: true, activeConnection, ...storage });
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t, active = first, getStatus = () => status(active, empty)) {
  const previousWindow = global.window;
  global.window = { setTimeout() {}, clearTimeout() {} };
  t.after(() => { global.window = previousWindow; });
  const session = {
    active,
    getStatus,
    requests: [],
    getOverview: () => ok({ connection: session.active, ...wal }),
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/api/connections/active") return ok(session.active);
    if (url === "/api/connections/recent") return ok(session.active ? [session.active] : []);
    if (url === "/api/connections/tags") return ok([]);
    if (url === "/api/settings") return ok({});
    if (url.startsWith("/api/sql/history?")) return ok({ items: [] });
    session.requests.push(url);
    if (url === "/api/db/status") return session.getStatus();
    if (url === "/api/db/overview") return session.getOverview();
    if (url.startsWith("/api/db/overview/details?")) return session.getDetails();
    if (url.startsWith("/api/db/overview/integrity")) return session.integrity(options);
    throw new Error(`Unexpected request: ${url}`);
  });
  const store = await import(`../frontend/js/store.js?database-status=${encodeURIComponent(t.name)}`);
  const { renderStatusBar } = await import("../frontend/js/components/statusBar.js");
  await store.initializeApp();
  await nextTurn();
  const open = name => store.setRoute({ name, path: "/" + name, params: {} });
  return { store, session, open, bar: () => renderStatusBar(store.getState()) };
}

test("no active database means no status requests on startup or refresh", async t => {
  const { store, session, bar } = await fixture(t, null);
  await store.refreshDatabaseStatus();
  await store.refreshCurrentRoute();
  assert.deepEqual(session.requests, []);
  assert.equal(store.getState().databaseStatus, null);
  assert.doesNotMatch(bar(), /data-db-main-size|data-db-journal|Loading…/);
});

test("startup loads only status and distinguishes loading, zero bytes and WAL sizes", async t => {
  const pending = Promise.withResolvers();
  const { store, session, bar } = await fixture(t, first, () => pending.promise);
  assert.deepEqual(session.requests, ["/api/db/status"]);
  assert.equal(store.getState().databaseStatus, null);
  assert.match(bar(), /Loading…/);
  pending.resolve(status(first, empty));
  await nextTurn();
  assert.deepEqual(store.getState().databaseStatus, empty);
  assert.match(bar(), /data-db-main-size[^>]*>Main 0 B</);
  assert.match(bar(), /Journal DELETE/);
  assert.doesNotMatch(bar(), /data-db-(wal|logical)-size|Loading…|Unknown/);

  session.getStatus = () => status(first, wal);
  await store.refreshCurrentRoute();
  await nextTurn();
  assert.deepEqual(session.requests, ["/api/db/status", "/api/db/status"]);
  assert.deepEqual(store.getState().databaseStatus, wal);
  assert.match(bar(), /Journal WAL/);
  for (const [kind, bytes] of [["main", 4096], ["wal", 8272], ["logical", 12288]]) {
    assert.match(bar(), new RegExp(`data-db-${kind}-size[^>]*data-size-bytes="${bytes}"`));
  }
});

test("failed or mismatched status clears previous sizes without replacing the active database", async t => {
  const { store, session, bar } = await fixture(t);
  for (const getStatus of [
    () => { throw new Error("Offline"); },
    () => status({ ...first, id: "other" }, wal),
    () => status({ ...first, path: "/other.db" }, wal),
  ]) {
    session.getStatus = getStatus;
    await store.refreshDatabaseStatus();
    assert.deepEqual(store.getState().databaseStatus, unknown);
    assert.equal(store.getState().connections.active.id, first.id);
    assert.equal(store.getState().connections.active.path, first.path);
    assert.match(bar(), /data-db-main-size[^>]*>Main Unknown</);
    assert.doesNotMatch(bar(), /Loading…|data-db-wal-size/);
    session.getStatus = () => status(first, wal);
    await store.refreshDatabaseStatus();
    assert.deepEqual(store.getState().databaseStatus, wal);
  }
});

test("a late failed refresh cannot clear a newer status for the same database", async t => {
  const { store, session } = await fixture(t);
  const pending = Promise.withResolvers();
  session.getStatus = () => pending.promise;
  const previous = store.refreshDatabaseStatus();
  session.getStatus = () => status(first, wal);
  await store.refreshDatabaseStatus();
  pending.reject(new Error("Earlier request timed out"));
  await previous;
  assert.deepEqual(store.getState().databaseStatus, wal);
});

test("switches by path or ID invalidate old requests and disconnect clears the status", async t => {
  const { store, session, open, bar } = await fixture(t);
  const old = Promise.withResolvers();
  session.getStatus = () => old.promise;
  const previous = store.refreshDatabaseStatus();
  const current = Promise.withResolvers();
  session.active = { ...first, path: "/other.db" };
  session.getStatus = () => current.promise;
  await open("connections");
  assert.equal(store.getState().databaseStatus, null);
  assert.match(bar(), /Loading…/);
  current.resolve(status(session.active, wal));
  await nextTurn();
  old.resolve(status(first, empty));
  await previous;
  assert.deepEqual(store.getState().databaseStatus, wal);

  session.active = { ...session.active, id: "other" };
  session.getStatus = () => status(session.active, empty);
  await open("connections");
  await nextTurn();
  assert.deepEqual(store.getState().databaseStatus, empty);
  session.active = null;
  await open("connections");
  assert.equal(store.getState().databaseStatus, null);
  assert.doesNotMatch(bar(), /Loading…/);
});

test("a newer Overview supersedes pending status and an older Overview cannot undo a refresh", async t => {
  const pending = Promise.withResolvers();
  const { store, session, open } = await fixture(t, first, () => pending.promise);
  await open("overview");
  pending.resolve(status(first, empty));
  await nextTurn();
  assert.deepEqual(store.getState().databaseStatus, wal);
  assert.deepEqual(session.requests, ["/api/db/status", "/api/db/overview"]);

  const overview = Promise.withResolvers();
  session.getOverview = () => overview.promise;
  const loading = store.refreshCurrentRoute();
  await nextTurn();
  session.getStatus = () => status(first, empty);
  await store.refreshDatabaseStatus();
  overview.resolve(ok({ connection: first, ...wal }));
  await loading;
  assert.deepEqual(store.getState().databaseStatus, empty);
});

test("Overview rejects another file under the same connection ID", async t => {
  const { session, store, open } = await fixture(t);
  session.getOverview = () => ok({ connection: { ...first, path: "/other.db" }, ...wal });
  await open("overview");
  const { databaseStatus, overview } = store.getState();
  assert.equal(overview.data, null);
  assert.ok(overview.error);
  assert.deepEqual(databaseStatus, empty);
});

test("manual checks and table statistics finish independently, coalesce clicks and retain newer storage", async t => {
  const { session, store, open } = await fixture(t);
  const overviewId = "current";
  session.getOverview = () => ok({ connection: first, ...wal, overviewId, integrity: null });
  const details = Promise.withResolvers();
  const check = Promise.withResolvers();
  session.getDetails = () => details.promise;
  session.integrity = options => {
    assert.equal(options.method, "POST");
    assert.deepEqual(JSON.parse(options.body), { overviewId });
    return check.promise;
  };
  await open("overview");
  assert.equal(store.getState().overview.detailsLoading, true);
  assert.equal(store.getState().overview.loading, false);
  assert.deepEqual(store.getState().databaseStatus, wal);
  const running = store.runIntegrityCheck();
  await store.runIntegrityCheck();
  assert.equal(store.getState().overview.checking, true);
  assert.equal(session.requests.filter(path => path.endsWith("/integrity")).length, 1);
  const integrity = { ok: false, messages: ["Missing index entry"], checkedAt: "2026-03-12T10:00:00Z" };
  check.resolve(ok({ overviewId, integrity }));
  await running;
  await store.refreshDatabaseStatus();
  details.resolve(ok({ overviewId, topTablesByRowCount: [{ name: "notes", rowCount: 7 }] }));
  await nextTurn();
  const { overview, databaseStatus } = store.getState();
  assert.equal(overview.detailsLoading, false);
  assert.equal(overview.data.topTablesByRowCount[0].rowCount, 7);
  assert.deepEqual(overview.data.integrity, integrity);
  assert.deepEqual(databaseStatus, empty);
});

test("a refreshed Overview rejoins an active check and ignores old statistics even for the same file", async t => {
  const { store, session, open } = await fixture(t);
  const overviewId = "current";
  const previous = Promise.withResolvers();
  session.getOverview = () => ok({ connection: first, ...wal, overviewId });
  session.getDetails = () => previous.promise;
  await open("overview");
  session.getOverview = () => ok({ connection: first, ...wal, overviewId, checking: true });
  session.getDetails = () => ok({ overviewId: "another-file", topTablesByRowCount: [] });
  session.integrity = options => {
    assert.equal(options.method, "GET");
    return ok({ overviewId, integrity: { ok: true } });
  };
  await store.refreshCurrentRoute();
  await nextTurn();
  const { overview } = store.getState();
  assert.ok(overview.detailsError);
  assert.equal(overview.data.integrity.ok, true);
  assert.equal(overview.data.topTablesByRowCount, undefined);
  session.getDetails = () => ok({ overviewId, topTablesByRowCount: [{ name: "current" }] });
  await store.loadOverviewDetails();
  previous.resolve(ok({ overviewId, topTablesByRowCount: [{ name: "old" }] }));
  await nextTurn();
  assert.equal(store.getState().overview.detailsError, null);
  assert.equal(store.getState().overview.data.topTablesByRowCount[0].name, "current");
});
