const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Worker } = require("node:worker_threads");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-overview-"));
  let runtime, server, url;
  async function start() {
    runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
    ({ server, url } = await listen(runtime.app, 0));
    return runtime.services;
  }
  async function stop() {
    if (!runtime) return;
    await new Promise(resolve => server.close(resolve));
    await runtime.close();
    runtime = null;
  }
  t.after(async () => {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  async function api(route, body, status = 200) {
    const response = await fetch(`${url}/api/db/${route}`, body === undefined ? {} : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    assert.equal(response.status, status, `${route}: ${payload.message}`);
    return payload.success ? payload.data : payload.error;
  }

  const { connectionManager, overviewService, backupService } = await start();
  const sample = connectionManager.createConnection({
    filePath: path.join(root, "sample.db"),
    initialize: db => db.exec(`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT UNIQUE);
      INSERT INTO notes (title) VALUES ('One'), ('Two');
    `),
  });
  return { api, root, sample, connectionManager, overviewService, backupService, start, stop };
}

test("overview GETs skip checks and load table statistics only on request", async t => {
  const { api, connectionManager, overviewService } = await fixture(t);
  const pragma = t.mock.method(connectionManager.getActiveDatabase(), "pragma");
  const read = t.mock.method(overviewService, "read");
  const summary = await api("overview");
  const { overviewId } = summary;
  assert.ok(overviewId);
  assert.equal(summary.checking, false);
  assert.equal(summary.integrity, null);
  const metadata = await api("overview/metadata");
  for (const data of [summary, metadata]) {
    assert.equal(data.counts.tables, 1);
    assert.equal(data.topTablesByRowCount, undefined);
    assert.equal(data.schemaMap, undefined);
  }
  assert.deepEqual(await api(`overview/integrity?overviewId=${overviewId}`), { overviewId, integrity: null });
  assert.equal(read.mock.callCount(), 0);
  assert.doesNotMatch(pragma.mock.calls.map(call => call.arguments[0]).join(" "), /quick_check|integrity_check/i);

  const details = await api(`overview/details?overviewId=${overviewId}`);
  assert.equal(details.overviewId, overviewId);
  assert.equal(details.schemaMap.tableCount, 1);
  assert.deepEqual(details.schemaMap.isolatedTableNames, ["notes"]);
  assert.deepEqual(details.topTablesByRowCount, [{ name: "notes", rowCount: 2, indexCount: 1 }]);
  assert.equal((await api("overview")).integrity, null);
});

test("isolated table names stay in the details worker response and out of the MCP overview", async t => {
  const { api, overviewService, connectionManager } = await fixture(t);
  const { overviewId } = await api("overview");
  assert.equal(Object.hasOwn(overviewService.getOverview().schemaMap, "isolatedTableNames"), false);
  connectionManager.getActiveDatabase().exec("CREATE TABLE tags (note_id REFERENCES notes(id))");
  const { schemaMap } = await api(`overview/details?overviewId=${overviewId}`);
  assert.equal(schemaMap.isolatedTables, 0);
  assert.deepEqual(schemaMap.isolatedTableNames, []);
});

test("overview ignores watch notifications before and after the integrity reply", async t => {
  const { api, overviewService } = await fixture(t);
  const { overviewId } = await api("overview");
  const pending = overviewService.read(overviewId, "integrity");
  const { worker } = overviewService.jobs.get("integrity");
  function reportDependencies() {
    worker.emit("message", { "watch:require": [__filename] });
    worker.emit("message", { "watch:import": ["file:///dependency.mjs"] });
  }
  reportDependencies();
  const { integrity } = await pending;
  reportDependencies();
  assert.deepEqual(integrity.messages, ["ok"]);
  assert.deepEqual((await api("overview")).integrity, integrity);
});

test("overview jobs reject missing IDs and stale sessions after switching away and back", async t => {
  const { api, root, sample, connectionManager } = await fixture(t);
  const { overviewId } = await api("overview");
  await api("overview/details", undefined, 400);
  await api("overview/integrity", undefined, 400);
  await api("overview/integrity", {}, 400);
  const other = connectionManager.createConnection({ filePath: path.join(root, "other.db"), makeActive: false });
  for (const connection of [other, sample]) {
    connectionManager.selectActiveConnection(connection.id);
    for (const operation of ["details", "integrity"]) {
      const error = await api(`overview/${operation}?overviewId=${overviewId}`, undefined, 409);
      assert.equal(error.code, "OVERVIEW_CHANGED");
    }
    assert.equal((await api("overview/integrity", { overviewId }, 409)).code, "OVERVIEW_CHANGED");
    const current = await api("overview");
    assert.equal(current.connection.id, connection.id);
    assert.notEqual(current.overviewId, overviewId);
    assert.equal(current.integrity, null);
  }
});

test("a read-only integrity check survives restart but not replacement at the same path", async t => {
  const { api, sample, connectionManager, start, stop } = await fixture(t);
  const original = fs.readFileSync(sample.path);
  connectionManager.openConnection({ filePath: sample.path, readOnly: true });
  assert.equal(connectionManager.getActiveDatabase().readonly, true);
  const { overviewId } = await api("overview");
  const result = await api("overview/integrity", { overviewId });
  const { checkedAt } = result.integrity;
  assert.equal(new Date(checkedAt).toISOString(), checkedAt);
  assert.deepEqual(result, { overviewId, integrity: { ok: true, checkedAt, messages: ["ok"] } });
  await stop();
  assert.deepEqual(fs.readFileSync(sample.path), original);

  await start();
  const restored = await api("overview");
  assert.equal(restored.connection.readOnly, true);
  assert.notEqual(restored.overviewId, overviewId);
  assert.deepEqual(restored.integrity, result.integrity);
  const latest = await api(`overview/integrity?overviewId=${restored.overviewId}`);
  assert.deepEqual(latest.integrity, result.integrity);
  await stop();

  // Keep the original file allocated so the byte-identical replacement has a different identity.
  fs.renameSync(sample.path, `${sample.path}.original`);
  fs.writeFileSync(sample.path, original);
  await start();
  const replaced = await api("overview");
  assert.equal(replaced.connection.id, sample.id);
  assert.equal(replaced.integrity, null);
});

test("status stays responsive and restore waits for the integrity reader to release the file", async t => {
  const { api, sample, connectionManager, overviewService, backupService } = await fixture(t);
  const backup = await backupService.createActiveBackup({ name: "Original" });
  const { overviewId } = await api("overview");
  const db = connectionManager.getActiveDatabase();
  // Hold a DELETE-mode lock until the foreground HTTP requests finish, regardless of worker startup speed.
  db.exec("BEGIN EXCLUSIVE");
  const started = once(process, "worker").then(async ([worker]) => {
    await once(worker, "online");
    return worker;
  });
  const pending = api("overview/integrity", { overviewId });
  try {
    const worker = await Promise.race([started, pending]);
    assert.ok(worker instanceof Worker);
    assert.equal((await api("status")).activeConnection.id, sample.id);
    assert.equal((await api("overview")).checking, true);
    assert.equal(overviewService.jobs.get("integrity")?.worker, worker);
    await assert.rejects(backupService.restoreBackup(backup.id), { code: "SQLITE_BUSY", statusCode: 423 });
    assert.equal(db.open, true);
  } finally {
    db.exec("ROLLBACK");
  }
  assert.equal((await pending).integrity.ok, true);
  assert.equal((await api("overview")).checking, false);
  await backupService.restoreBackup(backup.id);
  assert.equal((await api("overview")).integrity, null);
});
