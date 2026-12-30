const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");
const { AppStateStore } = require("../server/services/storage/appStateStore");

function statePath(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-legacy-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, "state.db");
}

function schema(db) {
  return db.prepare(`
    SELECT type, name, tbl_name, sql FROM sqlite_schema
    WHERE tbl_name IN ('database_documents', 'database_document_folders')
    ORDER BY type, name
  `).all();
}

test("fresh app state does not create document tables or indexes", t => {
  const store = new AppStateStore(statePath(t));
  t.after(() => store.db.close());
  assert.deepEqual(schema(store.db), []);
});

for (const withFolders of [false, true]) {
  test(`opening an older app state preserves document schema and contents (folders: ${withFolders})`, t => {
    const file = statePath(t);
    const legacy = new Database(file);
    legacy.exec(`
      CREATE TABLE database_documents (
        id TEXT PRIMARY KEY, database_key TEXT NOT NULL, title TEXT NOT NULL,
        filename TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(database_key, filename)
      );
      INSERT INTO database_documents VALUES
        ('doc-one', 'one', 'Notes', 'notes.md', '# Notes', '2026-01-01', '2026-01-02'),
        ('doc-two', 'two', 'Other', 'notes.md', '![Totals](/two/chart/7.png)', '2026-05-01', '2026-05-02');
    `);
    if (withFolders) legacy.exec(`
      ALTER TABLE database_documents ADD COLUMN folder_id TEXT;
      CREATE INDEX idx_database_documents_folder_updated
        ON database_documents(database_key, folder_id, updated_at DESC, id ASC);
      CREATE TABLE database_document_folders (
        id TEXT PRIMARY KEY, database_key TEXT NOT NULL, name TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(database_key, name)
      );
      INSERT INTO database_document_folders VALUES ('f', 'two', 'Report', '2026-05-01', '2026-05-01');
      UPDATE database_documents SET folder_id = 'f' WHERE database_key = 'two';
    `);
    const snapshot = db => ({
      schema: schema(db),
      rows: db.prepare("SELECT * FROM database_documents ORDER BY id").all(),
      folders: withFolders && db.prepare("SELECT * FROM database_document_folders").all(),
    });
    const before = snapshot(legacy);
    legacy.close();

    const store = new AppStateStore(file);
    t.after(() => store.db.close());
    assert.deepEqual(snapshot(store.db), before);
    const impact = store.getChartDeletionImpact("two", [{ id: 7 }]);
    assert.deepEqual(Object.keys(impact).sort(), ["chartCount", "token"]);
    store.clearRecentQueryHistoryForDatabase("two");
    assert.deepEqual(snapshot(store.db), before);
  });
}
