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
