const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");
const { AppStateStore, DEFAULT_STATE } = require("../server/services/storage/appStateStore");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-migrations-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "current", "sqlite-hub-state.db");
  const legacy = path.join(root, "sqlite-hub-state.db");
  const json = path.join(root, "app-state.json");
  fs.mkdirSync(path.dirname(state));
  function open(check) {
    const store = new AppStateStore(state, { legacyDatabasePaths: [legacy], legacyFilePath: json });
    try {
      check(store);
    } finally {
      store.db.close();
    }
  }
  return { state, legacy, json, open };
}

function seed(file, sql) {
  const db = new Database(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

test("a relocated 0.3.2 registry takes priority over JSON and is imported only once", t => {
  const { legacy, json, open } = fixture(t);
  // Relevant tables from SQLite Hub 0.3.2.
  seed(legacy, `
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE recent_connections (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, path TEXT NOT NULL, lastOpenedAt TEXT NOT NULL,
      lastModifiedAt TEXT, sizeBytes INTEGER, readOnly INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO settings VALUES ('busyTimeoutMs', '7500'), ('maxSqlHistory', '40');
    INSERT INTO app_meta VALUES ('activeConnectionId', 'archive');
    INSERT INTO recent_connections VALUES ('archive', 'Archive', 'archive.db', '2025-01-03', NULL, 4096, 1);
  `);
  const original = fs.readFileSync(legacy);
  fs.writeFileSync(json, JSON.stringify({ settings: { busyTimeoutMs: 2000 } }));

  open(store => {
    assert.equal(store.getSettings().busyTimeoutMs, 7500);
    assert.equal(store.getSettings().maxSqlHistory, undefined);
    assert.equal(store.getActiveConnectionId(), "archive");
    const connection = store.getRecentConnection("archive");
    assert.equal(connection.readOnly, true);
    assert.equal("logoPath" in connection, false);
    assert.equal(connection.sizeBytes, 4096);
    assert.equal(store.getMetaValue("legacyImportSource"), path.join("..", "sqlite-hub-state.db"));
    store.patchSettings({ busyTimeoutMs: 8000 });
    store.removeRecentConnection("archive");
  });
  open(store => {
    assert.equal(store.getSettings().busyTimeoutMs, 8000);
    assert.deepEqual(store.getRecentConnections(), []);
    assert.equal(store.getActiveConnectionId(), null);
  });
  assert.deepEqual(fs.readFileSync(legacy), original);
});

test("existing connections keep labels, tags and user files while retired image metadata stays private", t => {
  const { state, open } = fixture(t);
  const directory = path.join(path.dirname(state), "db_logos");
  const file = path.join(directory, "old.png");
  const saved = { id: "archive", path: "archive.sqlite3", label: "Research archive", lastOpenedAt: "2025-01-03" };

  open(store => {
    assert.equal(fs.existsSync(directory), false);
    assert.ok(!store.db.pragma("table_info(recent_connections)").some(column => column.name === "logoPath"));
    store.upsertRecentConnection(saved, { tags: ["Science"] });
  });
  fs.mkdirSync(directory);
  fs.writeFileSync(file, "existing user file");
  seed(state, `
    ALTER TABLE recent_connections ADD COLUMN logoPath TEXT;
    UPDATE recent_connections SET logoPath = 'old.png';
  `);

  open(store => {
    const connection = store.getRecentConnection(saved.id);
    assert.equal(connection.label, saved.label);
    assert.equal(store.getActiveConnectionId(), saved.id);
    assert.deepEqual(connection.tags.map(tag => tag.name), ["Science"]);
    assert.equal("logoPath" in connection || "logoUrl" in connection, false);

    store.updateRecentConnection(saved.id, current => ({ ...current, label: "Archive" }));
    assert.equal(store.db.prepare("SELECT logoPath FROM recent_connections").pluck().get(), "old.png");
  });
  open(store => {
    assert.equal(store.getRecentConnection(saved.id).label, "Archive");
    assert.deepEqual(store.getConnectionTags(saved.id).map(tag => tag.name), ["Science"]);
    store.removeRecentConnection(saved.id);
    assert.equal(store.getRecentConnection(saved.id), null);
  });
  assert.equal(fs.readFileSync(file, "utf8"), "existing user file");
});

test("an unreadable legacy database falls back to JSON without overwriting later edits", t => {
  const { legacy, json, open } = fixture(t);
  fs.writeFileSync(legacy, "not a database");
  fs.writeFileSync(json, JSON.stringify({
    settings: { defaultPageSize: 75, csvDelimiter: ";" },
    activeConnectionId: "old",
    recentConnections: [{ id: "old", path: "notes.sqlite", lastOpenedAt: "2025-01-02" }],
  }));
  const warn = t.mock.method(console, "warn", () => {});
  open(store => {
    assert.equal(store.getRecentConnection("old").label, "notes.sqlite");
    assert.equal(store.getActiveConnectionId(), "old");
    assert.equal(store.getSettings().csvDelimiter, ";");
    assert.equal(store.getSettings().defaultPageSize, 75);
    assert.equal(store.getMetaValue("legacyImportSource"), path.join("..", "app-state.json"));
    store.setConnectionTags("old", ["Research"]);
    store.patchSettings({ defaultPageSize: 25 });
  });
  open(store => {
    assert.equal(store.getSettings().defaultPageSize, 25);
    assert.deepEqual(store.getConnectionTags("old").map(tag => tag.name), ["Research"]);
  });
  assert.equal(warn.mock.callCount(), 1);
});

test("a late JSON import failure rolls back settings and earlier connections but keeps the new schema usable", t => {
  const { json, open } = fixture(t);
  const invalid = JSON.stringify({
    settings: { defaultPageSize: 123 },
    recentConnections: [{ id: "first", path: "first.db" }, null],
  });
  fs.writeFileSync(json, invalid);
  const warn = t.mock.method(console, "warn", () => {});
  open(store => {
    assert.deepEqual(store.getState(), DEFAULT_STATE);
    assert.equal(store.getMetaValue("legacyImportSource"), null);
    assert.equal(store.db.inTransaction, false);
    store.patchSettings({ defaultPageSize: 30 });
  });
  open(store => {
    assert.equal(store.getSettings().defaultPageSize, 30);
    assert.deepEqual(store.getRecentConnections(), []);
  });
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(fs.readFileSync(json, "utf8"), invalid);
});

test("new registries start and reopen without media tables", t => {
  const { open } = fixture(t);
  const check = store => {
    assert.deepEqual(store.db.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'media_*'").all(), []);
  };
  open(check);
  open(check);
});

test("existing column-based media settings remain untouched across restarts", t => {
  const { state, open } = fixture(t);
  seed(state, `
    CREATE TABLE media_tagging_config (
      database_key TEXT PRIMARY KEY, tag_table TEXT NOT NULL DEFAULT '', media_table TEXT NOT NULL DEFAULT '',
      path_column TEXT NOT NULL DEFAULT '', tagged_column TEXT NOT NULL DEFAULT '', untagged_query TEXT NOT NULL DEFAULT '',
      tagged_query TEXT NOT NULL DEFAULT '', mapping_table TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
    );
    INSERT INTO media_tagging_config VALUES ('photos', 'tags', 'photos', 'path', 'done', '', '', 'links', '2025-01-03');
  `);
  const check = store => {
    assert.deepEqual(store.db.prepare("SELECT * FROM media_tagging_config").raw().all(), [
      ["photos", "tags", "photos", "path", "done", "", "", "links", "2025-01-03"],
    ]);
  };
  open(check);
  open(check);
});

test("in-place migration preserves saved query runs and leaves legacy JSON settings untouched", t => {
  const { state, open } = fixture(t);
  seed(state, `
    CREATE TABLE query_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, database_key TEXT NOT NULL, normalized_sql TEXT NOT NULL,
      raw_sql TEXT NOT NULL, title TEXT, notes TEXT, query_type TEXT NOT NULL DEFAULT 'other',
      tables_detected TEXT NOT NULL DEFAULT '[]', is_favorite INTEGER NOT NULL DEFAULT 0,
      is_saved INTEGER NOT NULL DEFAULT 0, is_destructive INTEGER NOT NULL DEFAULT 0,
      use_count INTEGER NOT NULL DEFAULT 1, first_executed_at TEXT NOT NULL, last_used_at TEXT NOT NULL
    );
    CREATE TABLE query_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, history_id INTEGER NOT NULL, executed_at TEXT NOT NULL,
      duration_ms INTEGER, row_count INTEGER, status TEXT NOT NULL CHECK(status IN ('success', 'error')),
      error_message TEXT, affected_rows INTEGER, FOREIGN KEY (history_id) REFERENCES query_history(id) ON DELETE CASCADE
    );
    INSERT INTO query_history (id, database_key, normalized_sql, raw_sql, title, is_saved, first_executed_at, last_used_at)
      VALUES (7, 'photos', 'select 1', 'SELECT 1', 'Saved', 1, '2025-01-03', '2025-01-03');
    INSERT INTO query_runs (history_id, executed_at, row_count, status) VALUES (7, '2025-01-03', 1, 'success');
    CREATE TABLE media_tagging_config (database_key TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO media_tagging_config VALUES ('photos', '{"mediaTable":"photos","tagTable":"tags"}', '2025-01-03');
  `);
  const checkLegacySettings = store => {
    assert.deepEqual(store.db.prepare("SELECT * FROM media_tagging_config").all(), [
      { database_key: "photos", config_json: '{"mediaTable":"photos","tagTable":"tags"}', updated_at: "2025-01-03" },
    ]);
  };
  open(store => {
    const query = store.getQueryHistoryItemById(7, "photos");
    assert.equal(query.title, "Saved");
    assert.equal(query.isSaved, true);
    assert.equal(query.lastRun.executedBy, "user");
    checkLegacySettings(store);
    const historyId = store.recordQueryExecution({
      databaseKey: "photos", rawSql: "SELECT 1", executedBy: "mcp", executedAt: "2025-01-04", status: "success",
    });
    assert.equal(historyId, 7);
  });
  open(store => {
    const runs = store.getQueryRunsByHistoryId(7, 10, "photos");
    assert.deepEqual(runs.map(run => run.executedBy), ["mcp", "user"]);
    assert.ok(store.db.pragma("index_list(query_runs)").some(index => index.name === "idx_query_runs_activity"));
    const logs = store.listActivityLogs({ databaseKey: "photos", kind: "query" });
    assert.deepEqual(logs.items.map(item => item.occurredAt), ["2025-01-04", "2025-01-03"]);
    checkLegacySettings(store);
    assert.deepEqual(store.db.pragma("foreign_key_check"), []);
  });
});
