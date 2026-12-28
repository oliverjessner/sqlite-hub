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
