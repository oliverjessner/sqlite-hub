const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-backup-diff-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  const { connectionManager, backupService } = runtime.services;
  const source = connectionManager.createConnection({
    filePath: path.join(root, "notes.db"),
    initialize: db => db.exec(`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);
      INSERT INTO notes VALUES (1, 'Original'), (2, 'Second');
    `),
  });
  const backup = await backupService.createActiveBackup({ name: "Original" });
  const { server, url } = await listen(runtime.app, 0);
  t.after(async () => {
    await runtime.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const endpoint = url + "/api/backups/" + backup.id + "/diff?sampleLimit=1&connectionId=" + source.id;
  const stream = endpoint + "&stream=1";
  return {
    root, url, endpoint, stream, backup, connectionManager, backupService, jobs: backupService.diffJobs,
    db: connectionManager.getActiveDatabase(),
  };
}

async function events(response) {
  assert.match(response.headers.get("content-type"), /application\/x-ndjson/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return (await response.text()).trim().split("\n").map(line => JSON.parse(line));
}

test("streamed and JSON comparisons keep the same totals and samples", async t => {
  const { db, stream, endpoint, jobs } = await fixture(t);
  db.exec("UPDATE notes SET title = 'Updated'");
  const legacy = await fetch(endpoint);
  assert.match(legacy.headers.get("content-type"), /application\/json/);
  const { data } = await legacy.json();
  assert.equal(data.summary.rowsChanged, 2);
  assert.equal(data.data.tables[0].samples.changed.length, 1);
  const messages = await events(await fetch(stream));
  assert.deepEqual(messages[0], { progress: { phase: "checking" } });
  assert.deepEqual(messages[1].progress, {
    phase: "comparing", tableName: "notes", tableIndex: 1, tableCount: 1, rowsCompared: 0,
  });
  const result = messages.at(-1);
  assert.equal(result.success, true);
  assert.deepEqual({ ...result.data, comparedAt: data.comparedAt }, data);
  assert.equal(jobs.job, null);
  const invalid = await fetch(stream.replace("sampleLimit=1", "sampleLimit=101"));
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, "VALIDATION_ERROR");
});

test("aborting a blocked diff releases its reader before retry and protects backup files", async t => {
  const { db, url, stream, backup, backupService, jobs, connectionManager } = await fixture(t);
  const controller = new AbortController();
  db.exec("BEGIN EXCLUSIVE");
  try {
    const response = await fetch(stream, { signal: controller.signal });
    assert.equal(response.status, 200);
    const job = jobs.job;
    assert.ok(jobs.isReading(connectionManager.activeSession.fileId));
    assert.equal((await fetch(url + "/api/health")).status, 200);
    assert.equal((await fetch(stream)).status, 423);
    assert.throws(() => backupService.deleteBackup(backup.id), { code: "CONFLICT" });
    assert.throws(() => backupService.verifyBackupRecord(backup.id), { code: "SQLITE_BUSY" });
    const verify = t.mock.method(backupService, "verifyBackupRecord");
    await assert.rejects(backupService.restoreBackup(backup.id), { code: "SQLITE_BUSY" });
    assert.equal(verify.mock.callCount(), 0);
    controller.abort();
    await job.closed;
    assert.ok(job.cancelled);
    assert.equal(jobs.job, null);
  } finally {
    controller.abort();
    db.exec("ROLLBACK");
  }
  const retried = await events(await fetch(stream));
  assert.equal(retried.at(-1).data.summary.rowsChanged, 0);
  assert.equal(backupService.deleteBackup(backup.id).id, backup.id);
});

test("switching databases stops a comparison and rejects a stale request", async t => {
  const { db, root, stream, connectionManager, jobs } = await fixture(t);
  const other = connectionManager.createConnection({ filePath: path.join(root, "other.db"), makeActive: false });
  db.exec("BEGIN EXCLUSIVE");
  const response = await fetch(stream);
  const job = jobs.job;
  connectionManager.selectActiveConnection(other.id);
  const messages = await events(response);
  assert.equal(messages.at(-1).error.code, "BACKUP_DIFF_DATABASE_CHANGED");
  assert.ok(messages.every(event => !event.data));
  await job.closed;
  assert.equal(jobs.job, null);
  assert.equal((await fetch(stream)).status, 409);
});
