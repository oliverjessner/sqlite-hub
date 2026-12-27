const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");

const { AppStateStore } = require("../server/services/storage/appStateStore");
const { ConnectionManager } = require("../server/services/sqlite/connectionManager");

function createStore(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-state-transaction-"));
  const store = new AppStateStore(path.join(directory, "state.db"));
  t.after(() => {
    if (store.db.open) store.db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return store;
}

const connection = {
  id: "one",
  label: "One",
  path: "one.db",
  lastOpenedAt: "2026-10-10T12:00:00.000Z",
};

test("a failed final migration restores dropped legacy tables and settings", (t) => {
  const store = createStore(t);
  store.patchSettings({ maxRecentConnections: 12, maxSqlHistory: 5 });
  store.db.exec(`
    CREATE TABLE sql_history (sql TEXT);
    INSERT INTO sql_history VALUES ('SELECT 1');
    CREATE TRIGGER reject_migration BEFORE UPDATE ON settings
    WHEN NEW.key = 'maxRecentConnections' BEGIN SELECT RAISE(FAIL, 'migration failed'); END;
  `);
  store.db.close();

  assert.throws(() => new AppStateStore(store.filePath), /migration failed/);
  const reopened = new Database(store.filePath);
  try {
    assert.equal(reopened.prepare("SELECT sql FROM sql_history").pluck().get(), "SELECT 1");
    assert.equal(reopened.prepare("SELECT value FROM settings WHERE key = 'maxSqlHistory'").pluck().get(), "5");
    reopened.exec("DROP TRIGGER reject_migration");
  } finally {
    reopened.close();
  }

  const migrated = new AppStateStore(store.filePath);
  try {
    assert.equal(migrated.getSettings().maxRecentConnections, 32);
  } finally {
    migrated.db.close();
  }
});

test("assigning tags and changing connection details are one write, even inside another transaction", (t) => {
  const store = createStore(t);
  const original = store.upsertRecentConnection(connection, { tags: ["existing"] });
  store.db.exec(`
    CREATE TRIGGER reject_assignment AFTER INSERT ON connection_tags
    BEGIN SELECT RAISE(FAIL, 'assignment failed'); END;
  `);

  store.db.transaction(() => {
    store.patchSettings({ defaultPageSize: 75 });
    assert.throws(() => store.addConnectionTag("one", "new"), /assignment failed/);
    const changed = { ...connection, label: "New name" };
    assert.throws(() => store.updateRecentConnection("one", () => changed, { tags: ["new"] }), /assignment failed/);
    assert.throws(() => store.upsertRecentConnection(changed, { tags: ["new"] }), /assignment failed/);
    assert.equal(store.db.inTransaction, true);
  })();

  assert.equal(store.getSettings().defaultPageSize, 75);
  assert.deepEqual(store.getRecentConnections(), original);
  assert.equal(store.getConnectionTagByName("new"), null);
});

test("only opened databases qualify for resuming, including after removal and inactive edits", (t) => {
  const store = createStore(t);
  const manager = new ConnectionManager({ appStateStore: store });
  const file = name => path.join(path.dirname(store.filePath), name);
  const lastOpened = () => manager.listRecentConnections().filter(item => item.isLastOpened).map(item => item.id);
  const first = manager.createConnection({ filePath: file("one.db"), makeActive: false });
  const second = manager.createConnection({ filePath: file("two.db"), makeActive: false });
  assert.ok(manager.listRecentConnections().every(item => item.isLastOpened === false));
  try {
    manager.selectActiveConnection(first.id);
    manager.selectActiveConnection(second.id);
    manager.selectActiveConnection(first.id);
    assert.deepEqual(store.getOpenedConnectionIds(), [first.id, second.id]);
    assert.deepEqual(lastOpened(), [first.id]);
    manager.removeRecentConnection(first.id);
    assert.equal(manager.getActiveConnection(), null);
    assert.deepEqual(lastOpened(), [second.id]);

    manager.rememberConnection({ filePath: first.path, readOnly: true, makeActive: false });
    assert.deepEqual(lastOpened(), [second.id]);
    manager.removeRecentConnection(first.id);
    manager.updateRecentConnection(second.id, { filePath: second.path, label: "Renamed" });
    assert.deepEqual(lastOpened(), [second.id]);
    manager.updateRecentConnection(second.id, { filePath: first.path });
    assert.deepEqual(lastOpened(), []);
  } finally {
    manager.closeCurrent();
  }
});

test("legacy timestamps alone cannot establish the last opened database", (t) => {
  const store = createStore(t);
  const manager = new ConnectionManager({ appStateStore: store });
  store.upsertRecentConnection(connection);
  store.setMetaValue("openedConnectionIds", null);
  store.setActiveConnectionId(null);
  assert.equal(manager.listRecentConnections()[0].isLastOpened, false);
});

test("a commit failure while trimming connections preserves the active connection and its logo", (t) => {
  const store = createStore(t);
  store.patchSettings({ maxRecentConnections: 1 });
  const logoPath = store.saveConnectionLogo("one", { mimeType: "image/png", base64: "AQID" });
  const file = path.join(store.logoDirectory, logoPath);
  store.upsertRecentConnection({ ...connection, logoPath });
  store.db.exec(`
    CREATE TABLE retained (connectionId TEXT REFERENCES recent_connections(id) DEFERRABLE INITIALLY DEFERRED);
    INSERT INTO retained VALUES ('one');
  `);

  const next = { ...connection, id: "two", lastOpenedAt: "2026-10-11T12:00:00.000Z" };
  assert.throws(() => store.upsertRecentConnection(next), /FOREIGN KEY/);
  assert.equal(store.db.inTransaction, false);
  assert.equal(store.getActiveConnectionId(), "one");
  assert.deepEqual(store.getOpenedConnectionIds(), ["one"]);
  assert.equal(store.getRecentConnection("two"), null);
  assert.deepEqual(fs.readFileSync(file), Buffer.from([1, 2, 3]));

  store.db.exec("DELETE FROM retained");
  store.upsertRecentConnection(next);
  assert.equal(store.getActiveConnectionId(), "two");
  assert.deepEqual(store.getOpenedConnectionIds(), ["two"]);
  assert.equal(fs.existsSync(file), false);
});

test("a failed query run rolls back history creation or increment, and saving preserves the previous title", (t) => {
  const store = createStore(t);
  const run = { databaseKey: "one", rawSql: "SELECT 1", status: "success" };
  const id = store.recordQueryExecution(run);
  const before = store.renameQuery(id, "Previous", "one");
  store.db.exec(`
    CREATE TRIGGER reject_run BEFORE INSERT ON query_runs BEGIN SELECT RAISE(FAIL, 'run failed'); END;
    CREATE TRIGGER reject_save AFTER UPDATE OF is_saved ON query_history
    BEGIN SELECT RAISE(FAIL, 'save failed'); END;
  `);

  assert.throws(() => store.recordQueryExecution(run), /run failed/);
  assert.throws(() => store.recordQueryExecution({ ...run, rawSql: "SELECT 2" }), /run failed/);
  assert.equal(store.findQueryHistoryItemBySql("one", "SELECT 2"), null);
  assert.throws(() => store.saveQueryHistoryItem(id, "Incorrect", "two"), /not found/);
  assert.throws(() => store.saveQueryHistoryItem(id, "New", "one"), /save failed/);
  assert.deepEqual(store.getQueryHistoryItemById(id, "one"), before);
  store.db.exec("DROP TRIGGER reject_save");
  const saved = store.saveQueryHistoryItem(id, " New ", "one");
  assert.equal(saved.isSaved, true);
  assert.equal(saved.title, "New");
});

test("document updates roll back when the final read cannot return the scoped document", (t) => {
  const store = createStore(t);
  const item = store.createDatabaseDocument("one", { filename: "Notes", content: "original" });
  store.db.exec(`
    CREATE TRIGGER remove_updated_document AFTER UPDATE ON database_documents
    BEGIN DELETE FROM database_documents WHERE id = NEW.id; END;
  `);

  assert.throws(() => store.updateDatabaseDocument("one", item.id, { content: "changed" }), /not found/);
  assert.deepEqual(store.getDatabaseDocument("one", item.id), item);
  assert.equal(store.db.inTransaction, false);
});

test("history clearing restores deleted entries and their runs if a delete trigger fails", (t) => {
  const store = createStore(t);
  const run = { databaseKey: "one", status: "success" };
  const ids = ["SELECT 1", "SELECT 2"].map(rawSql => store.recordQueryExecution({ ...run, rawSql }));
  const items = () => ids.map(id => store.getQueryHistoryItemById(id, "one"));
  const before = items();
  store.db.exec(`
    CREATE TRIGGER reject_clear AFTER DELETE ON query_history
    WHEN (SELECT count(*) FROM query_history) = 0 BEGIN SELECT RAISE(FAIL, 'clear failed'); END;
  `);

  assert.throws(() => store.clearRecentQueryHistoryForDatabase("one"), /clear failed/);
  assert.deepEqual(items(), before);
  assert.throws(() => store.clearQueryHistoryForDatabase("one"), /clear failed/);
  assert.deepEqual(items(), before);
});
