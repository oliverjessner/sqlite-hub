const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");
const { OverviewService } = require("../server/services/sqlite/overviewService");

test("database status handles no connection and reports current DELETE file metadata over HTTP", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-status-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  const { server, url } = await listen(runtime.app, 0);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function getStatus() {
    const response = await fetch(`${url}/api/db/status`);
    assert.equal(response.status, 200);
    return (await response.json()).data;
  }

  assert.deepEqual(await getStatus(), { connected: false, activeConnection: null, readOnly: false });
  const { connectionManager } = runtime.services;
  const filePath = path.join(root, "sample.db");
  const original = connectionManager.createConnection({ filePath, label: "Research" });
  const db = connectionManager.getActiveDatabase();
  db.pragma("journal_mode = DELETE");
  db.exec("CREATE TABLE notes (body BLOB); INSERT INTO notes VALUES (zeroblob(65536))");

  const status = await getStatus();
  const stat = fs.statSync(filePath);
  assert.equal(status.connected, true);
  assert.equal(status.readOnly, false);
  assert.equal(status.activeConnection.label, "Research");
  assert.equal(status.file.filename, "sample.db");
  assert.equal(status.file.path, filePath);
  assert.equal(status.file.sizeBytes, stat.size);
  assert.ok(status.file.sizeBytes > original.sizeBytes);
  assert.equal(status.file.lastModifiedAt, stat.mtime.toISOString());
  assert.equal(status.file.walSizeBytes, null);
  assert.equal(status.sqlite.journalMode, "delete");
  assert.equal(status.estimatedSizeBytes, stat.size);
  for (const field of ["sizeBytes", "createdAt", "lastModifiedAt"]) {
    assert.equal(status.activeConnection[field], status.file[field]);
  }
});

test("WAL status and Overview metadata leave scans and diagnostic PRAGMAs to explicit commands", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-wal-"));
  const filePath = path.join(root, "sample.db");
  const statements = [];
  const db = new Database(filePath, { verbose: sql => statements.push(sql) });
  t.after(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const active = Object.freeze({ path: filePath, label: "Sample", sizeBytes: 0 });
  const service = new OverviewService({
    connectionManager: { getActiveConnection: () => active, getActiveDatabase: () => db },
  });
  db.pragma("journal_mode = WAL");
  db.pragma("wal_autocheckpoint = 0");
  db.pragma("busy_timeout = 1555");
  db.exec("CREATE TABLE notes (body BLOB); INSERT INTO notes VALUES (zeroblob(65536))");
  statements.length = 0;
  const status = service.getStatus();
  for (const sql of statements) {
    assert.match(sql, /^PRAGMA (busy_timeout|journal_mode|page_size|page_count)\b/i);
  }
  assert.equal(db.pragma("busy_timeout", { simple: true }), 1555);
  assert.equal(status.sqlite.journalMode, "wal");
  assert.equal(status.file.sizeBytes, fs.statSync(filePath).size);
  assert.equal(status.file.walSizeBytes, fs.statSync(`${filePath}-wal`).size);
  assert.ok(status.file.walSizeBytes > 0);
  assert.equal(status.estimatedSizeBytes, status.sqlite.pageCount * status.sqlite.pageSize);
  assert.ok(status.estimatedSizeBytes > status.file.sizeBytes);

  statements.length = 0;
  const metadata = service.getMetadata();
  assert.equal(metadata.counts.tables, 1);
  assert.doesNotMatch(statements.join("\n"), /integrity_check|quick_check|dbstat|FROM (?:main\.)?"?notes/i);
  const schema = statements.findIndex(statement => statement.includes("FROM main.sqlite_schema"));
  assert.ok(schema > 0);
  assert.match(statements.slice(0, schema).join("\n"), /busy_timeout = 0/);
  assert.equal(db.pragma("busy_timeout", { simple: true }), 1555);

  const overview = service.getOverview();
  assert.deepEqual(overview.file, status.file);
  assert.deepEqual(overview.connection, status.activeConnection);
  assert.equal(overview.estimatedSizeBytes, status.estimatedSizeBytes);
  assert.equal(overview.sqlite.integrityCheck, "ok");
  assert.equal(overview.sqlite.quickCheck, "ok");
  assert.equal(overview.counts.tables, 1);
});

test("missing files and failed PRAGMAs never reuse stale metadata or invent a logical size", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-missing-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const active = { path: path.join(root, "missing.db"), readOnly: true, sizeBytes: 111, lastModifiedAt: "old" };
  const db = {
    pragma(name) {
      if (name === "journal_mode") return "wal";
      if (name === "page_size") return 4096;
      if (name === "busy_timeout") return 0;
      throw new Error("Database locked");
    },
  };
  const service = new OverviewService({
    connectionManager: { getActiveConnection: () => active, getActiveDatabase: () => db },
  });
  const status = service.getStatus();
  assert.equal(status.readOnly, true);
  assert.equal(status.activeConnection.sizeBytes, null);
  assert.equal(status.activeConnection.lastModifiedAt, null);
  assert.equal(status.file.sizeBytes, null);
  assert.equal(status.file.createdAt, null);
  assert.equal(status.file.walSizeBytes, 0);
  assert.deepEqual(status.sqlite, { journalMode: "wal", pageSize: 4096, pageCount: null });
  assert.equal(status.estimatedSizeBytes, null);
});
