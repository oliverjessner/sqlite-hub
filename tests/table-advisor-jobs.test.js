const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-advisor-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  const { connectionManager, tableAdvisorJobs } = runtime.services;
  const sample = connectionManager.createConnection({
    filePath: path.join(root, "sample.db"),
    initialize: db => db.exec(`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT, owner_id INTEGER);
      INSERT INTO notes (title) VALUES ('One'), ('');
    `),
  });
  const { server, url } = await listen(runtime.app, 0);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const endpoint = url + "/api/data/notes/advisor";
  async function schema() {
    const response = await fetch(endpoint);
    assert.equal(response.status, 200);
    return (await response.json()).data;
  }
  const { sessionId, schemaVersion } = await schema();
  function run(overrides = {}, signal) {
    return fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, schemaVersion, sample: false, ...overrides }),
      signal,
    });
  }
  return { ...runtime.services, root, sample, schema, run, url, sessionId, schemaVersion,
    db: connectionManager.getActiveDatabase(), jobs: tableAdvisorJobs };
}

test("Advisor streams completed columns on a separate reader and retains only time and scope", async t => {
  const { run, schema, sample, appStateStore, queryWorker } = await fixture(t);
  const initial = await schema();
  assert.equal(initial.scope, "schema");
  assert.equal(initial.lastAnalysis, null);
  assert.ok(initial.issues.some(issue => issue.id === "performance:owner_id:missing-index"));
  assert.equal(initial.issues.some(issue => issue.id === "data-quality:title:empty-strings"), false);
  await queryWorker.execute("BEGIN; INSERT INTO notes (title) VALUES ('uncommitted')");
  const response = await run();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /application\/x-ndjson/);
  const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
  const { data } = events.pop();
  assert.deepEqual(events.map(event => event.progress.completed), [0, 1, 2, 3]);
  assert.equal(data.rowCount, 2);
  assert.equal(data.scope, "full");
  assert.ok(data.issues.some(issue => issue.id === "data-quality:title:empty-strings"));
  assert.equal(data.columnProfiles, undefined);
  await queryWorker.execute("ROLLBACK");
  const last = { analyzedAt: data.analyzedAt, scope: "full" };
  assert.deepEqual((await schema()).lastAnalysis, last);
  assert.deepEqual(appStateStore.getJsonMetaValue(`tableAdvisor:${sample.id}`).tables, { notes: last });
});

test("Advisor ignores watch notifications even between the result and child close", async t => {
  const { jobs, schema, sessionId, schemaVersion } = await fixture(t);
  const completed = [];
  const pending = jobs.run("notes", { sessionId, schemaVersion }, {
    signal: new AbortController().signal,
    onProgress: progress => completed.push(progress.completed),
  });
  const { child } = jobs.job;
  function reportDependencies() {
    child.emit("message", { "watch:require": [__filename] });
    child.emit("message", { "watch:import": ["file:///dependency.mjs"] });
  }
  reportDependencies();
  let injectedAfterResult = false;
  // This listener runs synchronously after the service has received the real reply, before close.
  child.on("message", message => {
    if (!message?.result) return;
    reportDependencies();
    injectedAfterResult = true;
  });
  const result = await pending;
  assert.ok(injectedAfterResult);
  assert.deepEqual(completed, [0, 1, 2, 3]);
  assert.equal(result.rowCount, 2);
  assert.deepEqual((await schema()).lastAnalysis, { scope: "full", analyzedAt: result.analyzedAt });
});

test("closing the HTTP stream interrupts a locked reader, leaves SQL available and protects restores", async t => {
  const { db, jobs, run, url, schema, backupService, queryWorker } = await fixture(t);
  const backup = await backupService.createActiveBackup({ name: "Original" });
  const started = Promise.withResolvers();
  const original = jobs.run;
  t.mock.method(jobs, "run", function (...args) {
    const request = original.apply(this, args);
    started.resolve(this.job);
    return request;
  });
  // Only this test can release the lock. The private process must stop even if
  // it is inside a blocking SQLite call and cannot process JS messages.
  db.exec("BEGIN EXCLUSIVE");
  const controller = new AbortController();
  const request = run({}, controller.signal);
  try {
    const job = await Promise.race([started.promise, request]);
    assert.ok(job?.child.pid);
    assert.equal((await fetch(url + "/api/db/status")).status, 200);
    assert.equal((await run()).status, 423);
    assert.equal(queryWorker.busy, false);
    await assert.rejects(backupService.restoreBackup(backup.id), { code: "SQLITE_BUSY" });
    controller.abort();
    await assert.rejects(request, { name: "AbortError" });
    await job.closed;
    assert.equal(job.child.killed, true);
    assert.equal(jobs.job, null);
  } finally {
    controller.abort();
    db.exec("ROLLBACK");
  }
  assert.equal((await schema()).lastAnalysis, null);
  assert.equal((await queryWorker.execute("SELECT COUNT(*) AS n FROM notes")).rows[0].n, 2);
});

test("a concurrent WAL schema change discards an otherwise completed profile", async t => {
  const { db, sessionId, schemaVersion, jobs, schema } = await fixture(t);
  db.pragma("journal_mode = WAL");
  let changed = false;
  const request = jobs.run("notes", { sessionId, schemaVersion }, {
    signal: new AbortController().signal,
    onProgress({ completed }) {
      if (completed !== 0) return;
      db.exec("ALTER TABLE notes ADD COLUMN changed INTEGER");
      changed = true;
    },
  });
  await assert.rejects(request, { statusCode: 409 });
  assert.ok(changed);
  assert.equal((await schema()).lastAnalysis, null);
});

test("Advisor rejects stale schemas and sessions even after reopening the same database", async t => {
  const { db, connectionManager, run, schema, sample } = await fixture(t);
  assert.equal((await run({ sessionId: null })).status, 400);
  assert.equal((await run({ sample: "false" })).status, 400);
  db.exec("ALTER TABLE notes ADD COLUMN changed INTEGER");
  assert.equal((await run()).status, 409);
  connectionManager.selectActiveConnection(sample.id);
  assert.equal((await run({ schemaVersion: (await schema()).schemaVersion })).status, 409);
  assert.equal((await schema()).lastAnalysis, null);
});
