const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-latest-backup-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  const { server, url } = await listen(runtime.app, 0);
  t.after(async () => {
    await runtime.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { connectionManager, backupService, appStateStore } = runtime.services;
  const active = connectionManager.createConnection({ filePath: path.join(root, "active.db") });
  const directory = backupService.getBackupDirectory(active.id);
  fs.mkdirSync(directory, { recursive: true });
  function record(id, overrides = {}) {
    const file = path.join(directory, id + ".sqlite");
    fs.copyFileSync(active.path, file);
    return appStateStore.createBackupRecord({
      id, path: file, connectionId: active.id, sourcePath: active.path,
      status: "verified", createdAt: "2025-01-01T00:00:00.000Z", ...overrides,
    });
  }
  const query = "?connectionId=" + active.id;
  async function get(suffix = query, status = 200) {
    const response = await fetch(url + "/api/backups/latest-verified" + suffix);
    assert.equal(response.status, status);
    return response.json();
  }
  return { active, root, record, query, get, backupService, connectionManager, url };
}

test("latest verified backup requires an explicit active database and never falls back to another", async t => {
  const { active, root, query, get, record, connectionManager } = await fixture(t);
  const other = connectionManager.createConnection({ filePath: path.join(root, "other.db"), makeActive: false });
  record("other", { connectionId: other.id });
  record("old-path", { sourcePath: other.path });
  record("detached", { connectionId: null });
  assert.equal((await get()).data, null);
  for (const suffix of ["", "?connectionId=", query + "&connectionId=" + active.id]) {
    assert.equal((await get(suffix, 400)).error.code, "VALIDATION_ERROR");
  }
  record("active");
  connectionManager.selectActiveConnection(other.id);
  assert.equal((await get(query, 409)).error.code, "BACKUP_DATABASE_CHANGED");
  connectionManager.closeCurrent();
  assert.equal((await get(query, 400)).error.code, "ACTIVE_DATABASE_REQUIRED");
});

test("latest verified backup uses creation time and skips unusable candidates without re-verifying", async t => {
  const { active, record, get, backupService } = await fixture(t);
  const older = record("older", { createdAt: "2023-01-01T00:00:00.000Z" });
  const latest = record("latest", {
    createdAt: "2024-01-01T00:00:00.000Z", verifiedAt: "2024-01-02T00:00:00.000Z",
  });
  assert.equal(backupService.verifyBackupRecord(older.id).status, "verified");
  const verify = t.mock.method(backupService, "verifyBackupRecord");
  record("failed", { status: "failed" });
  record("invalid-date", { createdAt: "not-a-date" });
  fs.writeFileSync(record("invalid-content").path, "Not a SQLite database");
  const link = record("outside").path;
  fs.unlinkSync(link);
  fs.symlinkSync(active.path, link);
  fs.unlinkSync(record("missing").path);

  assert.deepEqual((await get()).data, { id: latest.id, createdAt: latest.createdAt });
  fs.unlinkSync(latest.path);
  assert.deepEqual((await get()).data, { id: older.id, createdAt: older.createdAt });
  fs.unlinkSync(older.path);
  assert.equal((await get()).data, null);
  assert.equal(verify.mock.callCount(), 0);
});

test("a dialog opened for a previous file cannot preview or overwrite the new file under the same ID", async t => {
  const { active, root, record, connectionManager, get, url } = await fixture(t);
  const original = record("original");
  const { metadata } = await (await fetch(url + "/api/connections/active")).json();
  assert.equal(metadata.sessionId, connectionManager.activeSession.id);
  const filePath = path.join(root, "replacement.db");
  fs.copyFileSync(active.path, filePath);
  connectionManager.updateRecentConnection(active.id, { filePath });
  assert.notEqual(connectionManager.activeSession.id, metadata.sessionId);
  assert.equal(connectionManager.getActiveConnection().id, active.id);
  assert.equal((await get()).data, null);
  for (const [method, suffix] of [
    ["GET", "/latest-verified?connectionId=" + active.id], ["GET", "/" + original.id + "/diff"],
    ["POST", ""], ["POST", "/" + original.id + "/restore"],
  ]) {
    const response = await fetch(url + "/api/backups" + suffix, {
      method, headers: { "X-Database-Session": metadata.sessionId },
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, "BACKUP_DATABASE_CHANGED");
  }
});

test("latest verified backup reports a read error instead of claiming there is no backup", async t => {
  const { record, query, get } = await fixture(t);
  const file = fs.realpathSync.native(record("unreadable").path);
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (target, ...args) => {
    if (target === file) throw Object.assign(new Error("Access denied"), { code: "EACCES" });
    return open(target, ...args);
  });
  assert.equal((await get(query, 403)).error.code, "FILE_ACCESS_DENIED");
});
