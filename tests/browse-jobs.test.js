const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-browse-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  const { connectionManager, browseJobs } = runtime.services;
  connectionManager.createConnection({
    filePath: path.join(root, "sample.db"),
    initialize: db => db.exec(`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);
      INSERT INTO notes (title) VALUES ('Keep'), ('Other'), ('KEEP');
    `),
  });
  const { server, url } = await listen(runtime.app, 0);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const endpoint = url + "/api/data/notes?limit=1&sortColumn=id&sortDirection=desc&filterColumn=title&filterOperator=equals";
  const acquired = new EventEmitter();
  const acquire = browseJobs.acquire;
  t.mock.method(browseJobs, "acquire", function () {
    const reader = acquire.call(this);
    acquired.emit("reader", reader);
    return reader;
  });
  async function start(value, signal) {
    const ready = once(acquired, "reader").then(([reader]) => reader);
    const response = fetch(`${endpoint}&stream=1&filterValue=${encodeURIComponent(value)}`, { signal });
    const reader = await Promise.race([ready, response]);
    assert.ok(reader.child?.pid, "request should start a reader");
    return { reader, response };
  }
  return { ...runtime.services, root, url, endpoint, start, db: connectionManager.getActiveDatabase() };
}

async function readStream(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /application\/x-ndjson/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(events.length, 2);
  assert.deepEqual(Object.keys(events[0]), ["page"]);
  assert.equal(events[1].success, true);
  return { page: events[0].page, counts: events[1].data };
}

test("filtered GET sends page then counts, ignores watch messages and reuses an unlocked reader", async t => {
  const { db, endpoint, start, browseJobs, connectionManager } = await fixture(t);
  db.pragma("journal_mode = WAL");
  db.exec("CREATE INDEX notes_title ON notes(title)");
  const ordinary = await fetch(endpoint + "&filterValue=keep");
  assert.match(ordinary.headers.get("content-type"), /application\/json/);
  const { data } = await ordinary.json();
  assert.equal(data.hasMore, undefined);
  assert.equal(browseJobs.readers.size, 0);

  const first = await start("keep");
  const { child, job } = first.reader;
  child.emit("message", { "watch:require": [__filename] });
  child.emit("message", { "watch:import": ["file:///dependency.mjs"] });
  const { page, counts } = await readStream(await first.response);
  assert.deepEqual(page.rows.map(row => row.id), [3]);
  assert.equal(page.hasMore, true);
  assert.deepEqual([page.rowCount, page.totalRowCount, page.pageCount], [null, null, null]);
  assert.deepEqual(counts, { rowCount: 2, totalRowCount: 3, pageCount: 2 });
  assert.deepEqual({ ...page, ...counts }, { ...data, hasMore: true });

  assert.equal(first.reader.job, null);
  assert.equal(browseJobs.isReading(connectionManager.activeSession.fileId), false);
  // Switching out of WAL needs an exclusive lock, even with the child still alive.
  db.pragma("busy_timeout = 0");
  assert.equal(db.pragma("journal_mode = DELETE", { simple: true }), "delete");
  const second = await start("other");
  assert.equal(second.reader, first.reader);
  child.emit("message", { type: "browse-page", requestId: job.requestId, page });
  child.emit("message", { type: "browse-reply", requestId: job.requestId, counts });
  const next = await readStream(await second.response);
  assert.deepEqual(next.page.rows.map(row => row.id), [2]);
  assert.deepEqual(next.counts, { rowCount: 1, totalRowCount: 3, pageCount: 1 });
});

test("HTTP disconnect kills only the cancelled tab's locked reader and restore waits for both", async t => {
  const { db, start, backupService, browseJobs, connectionManager } = await fixture(t);
  const backup = await backupService.createActiveBackup({ name: "Original" });
  const { fileId } = connectionManager.activeSession;
  const controller = new AbortController();
  db.exec("BEGIN EXCLUSIVE");
  let second;
  try {
    const first = await start("keep", controller.signal);
    second = await start("other");
    assert.notEqual(first.reader.child.pid, second.reader.child.pid);
    assert.equal(browseJobs.isReading(fileId), true);
    controller.abort();
    await assert.rejects(first.response, { name: "AbortError" });
    await first.reader.closed;
    assert.equal(first.reader.child.killed, true);
    assert.equal(browseJobs.readers.has(first.reader), false);
    assert.equal(second.reader.child.killed, false);
    assert.equal(browseJobs.isReading(fileId), true);
    await assert.rejects(backupService.restoreBackup(backup.id), { code: "SQLITE_BUSY", statusCode: 423 });
  } finally {
    controller.abort();
    db.exec("ROLLBACK");
  }
  const { page } = await readStream(await second.response);
  assert.deepEqual(page.rows.map(row => row.id), [2]);
  assert.equal(browseJobs.isReading(fileId), false);
  await backupService.restoreBackup(backup.id);
  await second.reader.closed;
  assert.equal(browseJobs.readers.size, 0);
});

test("switching databases rejects a locked search before sending data from either database", async t => {
  const { db, start, root, connectionManager, endpoint } = await fixture(t);
  const previous = connectionManager.getActiveConnection().id;
  const other = connectionManager.createConnection({
    filePath: path.join(root, "other.db"),
    makeActive: false,
    initialize: otherDb => otherDb.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO notes VALUES (9, 'Keep')"),
  });
  db.exec("BEGIN EXCLUSIVE");
  const first = await start("keep");
  connectionManager.selectActiveConnection(other.id);
  const rejected = await first.response;
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).error.code, "BROWSE_DATABASE_CHANGED");
  await first.reader.closed;
  const delayed = await fetch(`${endpoint}&stream=1&filterValue=keep&connectionId=${previous}`);
  assert.equal(delayed.status, 409);
  assert.equal((await delayed.json()).error.code, "BROWSE_DATABASE_CHANGED");
  const second = await start("keep");
  const { page } = await readStream(await second.response);
  assert.deepEqual(page.rows.map(row => row.id), [9]);
});

test("stale table and row requests cannot target matching primary keys in another database", async t => {
  const { root, url, connectionManager } = await fixture(t);
  const connectionId = connectionManager.getActiveConnection().id;
  const endpoint = url + "/api/data/notes";
  const query = "?connectionId=" + encodeURIComponent(connectionId);
  const original = await fetch(endpoint + query);
  assert.equal(original.status, 200);
  const identity = (await original.json()).data.rows[0].__identity;
  assert.equal(identity.values.id, 1);
  connectionManager.createConnection({
    filePath: path.join(root, "other.db"),
    initialize: db => db.exec(`
      CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);
      INSERT INTO notes VALUES (1, 'One'), (2, 'Two'), (3, 'Three');
    `),
  });
  assert.notEqual(connectionManager.getActiveConnection().id, connectionId);
  const notes = connectionManager.getActiveDatabase().prepare("SELECT * FROM notes ORDER BY id");
  const before = notes.all();
  const update = { identity, values: { title: "Wrong database" } };
  for (const [method, suffix, payload] of [
    ["GET", query],
    ["POST", "/rows", {}],
    ["POST", "/row", { identity }],
    ["POST", "/rows/preview-update", update],
    ["PATCH", "/rows", update],
    ["DELETE", "/rows", { identity }],
    ["DELETE", "/columns/title", {}],
  ]) {
    const response = await fetch(endpoint + suffix, {
      method,
      headers: { "content-type": "application/json" },
      body: payload && JSON.stringify({ connectionId, ...payload }),
    });
    assert.equal(response.status, 409, method + " " + suffix);
    assert.equal((await response.json()).error.code, "BROWSE_DATABASE_CHANGED");
  }
  assert.deepEqual(notes.all(), before);
});
