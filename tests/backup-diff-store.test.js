const assert = require("node:assert/strict");
const test = require("node:test");

const ok = data => Response.json({ success: true, data });
const stream = (...events) => new Response(events.map(event => JSON.stringify(event) + "\n").join(""), {
  headers: { "Content-Type": "application/x-ndjson" },
});

test("backup comparisons ignore superseded and cancelled streams, including their progress and errors", async t => {
  const store = await import("../frontend/js/store.js?backup-diff");
  let request;
  t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    if (url === "/api/connections/active") return ok({ id: "local", label: "Notes" });
    if (url.startsWith("/api/connections/")) return ok([]);
    if (url === "/api/backups") return ok([{ id: "one", name: "First" }]);
    if (!url.startsWith("/api/backups/one/diff")) throw new Error(`Unexpected request: ${url}`);
    // Let even an aborted request finish, as if its final bytes were already buffered.
    const { promise, resolve } = Promise.withResolvers();
    request = { signal, url, resolve };
    return promise;
  });
  await store.refreshCurrentRoute();
  await store.setRoute({ name: "backups", path: "/backups", params: {} });
  function start() {
    const done = store.openBackupDiffDrawer("one");
    return { ...request, done };
  }
  const updates = [];
  t.after(store.subscribe((state, change) => {
    if (change === "backup-diff-progress") updates.push(state.backups.diff.progress);
  }));
  const progress = { phase: "comparing", tableIndex: 1, tableCount: 2, tableName: "notes", rowsCompared: 42 };
  const result = { success: true, data: { backup: { name: "Current" } } };
  const failure = { success: false, error: { code: "SQLITE_BUSY" }, message: "Busy" };

  const first = start();
  assert.equal(first.url, "/api/backups/one/diff?stream=1&connectionId=local");
  const latest = start();
  assert.ok(first.signal.aborted);
  first.resolve(stream({ progress }, result));
  assert.equal(await first.done, null);
  assert.deepEqual(updates, []);
  assert.equal(store.getState().backups.operationLoading, true);
  assert.equal(store.getState().backups.diff.data, null);
  latest.resolve(stream({ progress }, result));
  assert.deepEqual(await latest.done, result.data);
  assert.deepEqual(updates, [progress]);
  assert.equal(store.getState().backups.diff.progress, null);
  assert.equal(store.getState().backups.diff.backupName, "Current");

  const cancelled = start();
  store.closeBackupDiffDrawer();
  assert.ok(cancelled.signal.aborted);
  assert.equal(store.getState().backups.operationLoading, false);
  cancelled.resolve(stream(failure));
  await cancelled.done;
  assert.deepEqual(store.getState().toasts, []);

  const failed = start();
  failed.resolve(stream({ progress }, failure));
  assert.equal(await failed.done, null);
  assert.equal(store.getState().backups.diff.error.code, "SQLITE_BUSY");
  assert.equal(store.getState().backups.diff.progress, null);
  assert.equal(store.getState().backups.operationLoading, false);

  const pending = start();
  await store.setRoute({ name: "connections", path: "/connections", params: {} });
  assert.ok(pending.signal.aborted);
  pending.resolve(stream(result));
  await pending.done;
  assert.equal(store.getState().backups.diff.visible, false);
  assert.equal(store.getState().backups.diff.data, null);
});

async function failedComparison(t, name, { preview = false } = {}) {
  const store = await import(`../frontend/js/store.js?reload-${name}`);
  const db = { id: "local", path: "/tmp/current.db", label: "Current" };
  const selected = { id: "chosen", name: "Chosen", connectionId: db.id, path: "/tmp/chosen.db", fileExists: true, status: "verified" };
  const other = { ...selected, id: "other", name: "Other", path: "/tmp/other.db" };
  const fixture = { db, session: "old", items: [other, selected], store, requests: [] };
  t.mock.method(globalThis, "fetch", async (url, { method, signal, headers }) => {
    fixture.requests.push({ url, method, signal, session: headers["X-Database-Session"] });
    if (url === "/api/connections/active") {
      return Response.json({ success: true, data: fixture.db, metadata: { sessionId: fixture.session } });
    }
    if (url.startsWith("/api/connections/")) return ok([]);
    if (url.startsWith("/api/backups/latest-verified?")) return ok(null);
    if (url === "/api/backups") return ok(await fixture.items);
    if (url === "/api/backups/chosen/diff?stream=1&connectionId=local") {
      if (fixture.session === "old") {
        return stream({ success: false, error: { code: "BACKUP_DIFF_DATABASE_CHANGED" }, message: "Changed" });
      }
      return fixture.response ?? ok({ backup: selected });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  await store.refreshCurrentRoute();
  await store.setRoute({ name: "backups", path: "/backups", params: {} });
  if (preview) store.openRestoreBackupModal(selected.id);
  const pending = preview ? store.previewRestoreBackup() : store.openBackupDiffDrawer(selected.id);
  store.setBackupDiffTab("data");
  await pending;
  assert.equal(store.getState().backups.diff.error.code, "BACKUP_DIFF_DATABASE_CHANGED");
  fixture.requests.length = 0;
  fixture.session = "fresh";
  return fixture;
}

test("reloading a comparison keeps the selected backup and Data tab with the new session", async t => {
  const { store, requests } = await failedComparison(t, "success");
  const pending = store.reloadBackupDiff();
  store.reloadBackupDiff();
  await pending;
  assert.deepEqual(requests.map(r => [r.method, r.url, r.session]), [
    ["GET", "/api/connections/active", undefined],
    ["GET", "/api/backups", "fresh"],
    ["GET", "/api/backups/chosen/diff?stream=1&connectionId=local", "fresh"],
  ]);
  const { diff } = store.getState().backups;
  assert.equal(diff.data.backup.id, "chosen");
  assert.equal(diff.activeTab, "data");
  assert.equal(diff.error, null);
});

test("cancelled reloads ignore a late backup list even when the response arrives after abort", async t => {
  const fixture = await failedComparison(t, "cancel");
  const { store, requests } = fixture;
  const list = Promise.withResolvers();
  fixture.items = list.promise;
  const pending = store.reloadBackupDiff();
  await new Promise(setImmediate);
  assert.equal(requests.at(-1).url, "/api/backups");
  store.closeBackupDiffDrawer();
  assert.ok(requests.at(-1).signal.aborted);
  list.resolve([]);
  await pending;
  const state = store.getState();
  assert.equal(requests.length, 2);
  assert.equal(state.connections.sessionId, "old");
  assert.equal(state.backups.items.length, 2);
  assert.equal(state.backups.operationLoading, false);
  assert.equal(state.backups.diff.visible, false);
  assert.equal(state.backups.diff.error, null);
});

test("a missing backup never falls back to another backup or reopens restore confirmation", async t => {
  const fixture = await failedComparison(t, "missing", { preview: true });
  const { store, requests } = fixture;
  fixture.items = [fixture.items[0]];
  await store.reloadBackupDiff();
  const { diff, items } = store.getState().backups;
  assert.equal(diff.error.code, "NOT_FOUND");
  assert.equal(diff.data, null);
  assert.equal(items.length, 1);
  assert.equal(diff.backupId, "chosen");
  store.closeModal();
  assert.equal(store.getState().modal, null);
  assert.deepEqual(requests.map(r => r.url), ["/api/connections/active", "/api/backups"]);
});

test("when a backup disappears after refresh its row can no longer compare or restore", async t => {
  const fixture = await failedComparison(t, "file-gone", { preview: true });
  const { store } = fixture;
  fixture.response = Response.json({ success: false, error: { code: "NOT_FOUND" } }, { status: 404 });
  await store.reloadBackupDiff();
  const { items, diff } = store.getState().backups;
  assert.equal(items.find(item => item.id === "chosen").fileExists, false);
  assert.equal(items.find(item => item.id === "other").fileExists, true);
  assert.equal(diff.error.code, "NOT_FOUND");
  store.closeModal();
  assert.equal(store.getState().modal, null);
});

test("reload rejects a different database path under the original ID before reading backups", async t => {
  const fixture = await failedComparison(t, "changed", { preview: true });
  const { store, requests } = fixture;
  fixture.db = { ...fixture.db, path: "/tmp/replacement.db" };
  await store.reloadBackupDiff();
  assert.equal(store.getState().backups.diff.error.code, "BACKUP_DATABASE_CHANGED");
  assert.equal(store.getState().connections.sessionId, "old");
  store.closeModal();
  assert.equal(store.getState().modal, null);
  assert.deepEqual(requests.map(r => r.url), ["/api/connections/active"]);
});

test("backup comparisons also accept JSON from a server without streaming", async t => {
  const { getBackupDiff } = await import("../frontend/js/api.js");
  const data = { backup: { name: "Before migration" } };
  t.mock.method(globalThis, "fetch", async () => ok(data));
  assert.deepEqual(await getBackupDiff("one", { onProgress: assert.fail }), { success: true, data });
});

test("SQL and import safety dialogs only show the result of their own backup check", async t => {
  const store = await import("../frontend/js/store.js?backup-safety");
  const lookups = [];
  t.mock.method(globalThis, "fetch", async url => {
    if (url === "/api/connections/active") return ok({ id: "local" });
    if (url === "/api/connections/import-sql/preview") return ok({ requiresSafetyBackup: true });
    if (url.startsWith("/api/connections/")) return ok([]);
    if (url === "/api/backups/latest-verified?connectionId=local") {
      const request = Promise.withResolvers();
      lookups.push(request);
      return request.promise;
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  await store.refreshCurrentRoute();
  store.setCurrentQuery("DROP TABLE orders");
  await store.executeCurrentQuery();
  assert.equal(store.getState().modal.operation, "sql");
  assert.equal(store.getState().modal.backupStatus, "loading");
  store.closeModal();
  await store.submitImportSql({ sql: "CREATE TABLE orders (id)" });
  assert.equal(store.getState().modal.operation, "import");
  lookups[1].resolve(ok(null));
  await new Promise(setImmediate);
  assert.equal(store.getState().modal.backupStatus, "ready");
  lookups[0].resolve(ok({ id: "late", createdAt: "2025-01-01T10:00:00Z" }));
  await new Promise(setImmediate);
  assert.equal(store.getState().modal.latestVerifiedBackup, null);
  store.closeModal();
  await store.executeCurrentQuery();
  lookups[2].reject(new Error("offline"));
  await new Promise(setImmediate);
  assert.equal(store.getState().modal.backupStatus, "error");
  assert.equal(store.getState().modal.error, null);
  await store.submitBackupSafetyChoice("cancel");
  assert.equal(store.getState().modal, null);
});

test("closing the safety dialog during backup creation prevents the pending restore", async t => {
  const store = await import("../frontend/js/store.js?cancel-safety");
  const backup = { id: "original", connectionId: "local", status: "verified", fileExists: true };
  const created = Promise.withResolvers();
  const writes = [];
  t.mock.method(globalThis, "fetch", async (url, { method, headers }) => {
    if (url === "/api/connections/active") {
      return Response.json({ success: true, data: { id: "local" }, metadata: { sessionId: "first" } });
    }
    if (url.startsWith("/api/connections/")) return ok([]);
    if (method === "POST") {
      writes.push([url, headers["X-Database-Session"]]);
      return created.promise;
    }
    if (url === "/api/backups") return ok([backup]);
    if (url.startsWith("/api/backups/latest-verified?")) return ok(null);
    throw new Error(`Unexpected request: ${url}`);
  });
  await store.refreshCurrentRoute();
  await store.setRoute({ name: "backups", path: "/backups", params: {} });
  store.openRestoreBackupModal(backup.id);
  const pending = store.submitBackupSafetyChoice("create");
  store.closeModal();
  store.openRestoreBackupModal(backup.id);
  created.resolve(ok({ id: "new" }));
  assert.equal(await pending, false);
  assert.deepEqual(writes, [["/api/backups", "first"]]);
  assert.equal(store.getState().modal.kind, "backup-safety");
  assert.equal(store.getState().modal.submitting, false);
});

test("leaving restore preview cancels its reader and never submits the confirmation", async t => {
  const store = await import("../frontend/js/store.js?backup-preview");
  const backup = { id: "old", connectionId: "local", status: "verified", fileExists: true, name: "Old" };
  const requests = [];
  const writes = [];
  t.mock.method(globalThis, "fetch", async (url, { method, signal }) => {
    if (method !== "GET") writes.push(url);
    if (url === "/api/connections/active") return ok({ id: "local" });
    if (url.startsWith("/api/connections/")) return ok([]);
    if (url === "/api/backups") return ok([backup]);
    if (url.startsWith("/api/backups/latest-verified?")) return ok(null);
    if (url === "/api/backups/old/diff?stream=1&connectionId=local") {
      const request = Promise.withResolvers();
      requests.push({ signal, ...request });
      return request.promise;
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  await store.refreshCurrentRoute();
  await store.setRoute({ name: "backups", path: "/backups", params: {} });
  store.openRestoreBackupModal(backup.id);
  const first = store.previewRestoreBackup();
  assert.equal(store.getState().modal.kind, "backup-restore-preview");
  assert.equal(store.getState().backups.diff.visible, false);
  assert.equal(await store.submitBackupSafetyChoice("continue"), false);
  store.closeModal();
  assert.ok(requests[0].signal.aborted);
  assert.equal(store.getState().modal.backupId, backup.id);
  assert.equal(store.getState().modal.kind, "backup-safety");
  requests[0].resolve(ok({ backup }));
  await first;
  assert.equal(store.getState().backups.diff.data, null);

  const second = store.previewRestoreBackup();
  requests[1].reject(new Error("offline"));
  await second;
  assert.ok(store.getState().backups.diff.error);
  store.closeModal();
  const third = store.previewRestoreBackup();
  await store.setRoute({ name: "connections", path: "/connections", params: {} });
  assert.ok(requests[2].signal.aborted);
  requests[2].resolve(ok({ backup }));
  await third;
  assert.equal(store.getState().modal, null);
  assert.equal(store.getState().backups.operationLoading, false);
  assert.deepEqual(writes, []);
});
