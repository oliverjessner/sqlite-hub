const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");
const { MediaTaggingService } = require("../server/services/sqlite/mediaTaggingService");
const { AppStateStore } = require("../server/services/storage/appStateStore");
const { ConflictError, ReadOnlyError, ValidationError } = require("../server/utils/errors");

const config = { mediaTable: "media_assets", pathColumn: "path", taggedColumn: "tagged" };

function fixture(t) {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE media_assets (id INTEGER PRIMARY KEY, path TEXT, tagged INTEGER DEFAULT 0);
    INSERT INTO media_assets (path) VALUES ('first.jpg');
  `);
  const connection = { id: "media", readOnly: false };
  const service = new MediaTaggingService({
    connectionManager: {
      getActiveConnection: () => connection,
      getActiveDatabase: () => db,
      assertWritable() {
        if (connection.readOnly) throw new ReadOnlyError("Read-only media");
      },
    },
    appStateStore: { getMediaTaggingConfig: () => null },
  });
  return { db, service, connection };
}

test("media suggestions ignore arbitrary text, blobs and the tag and mapping tables", (t) => {
  const { db, service } = fixture(t);
  service.createDefaultTagTable({ config });
  service.createDefaultMappingTable({ config });
  const { mediaTable, pathColumn, taggedColumn } = service.getViewState().suggestedConfig;
  assert.deepEqual({ mediaTable, pathColumn, taggedColumn }, config);

  db.exec(`
    ALTER TABLE media_assets RENAME TO notes;
    ALTER TABLE notes RENAME COLUMN path TO title;
    ALTER TABLE notes ADD COLUMN contents BLOB;
  `);
  const state = service.getViewState();
  for (const candidate of [state.suggestedConfig, state.config]) {
    assert.equal(candidate.mediaTable, "");
    assert.equal(candidate.pathColumn, "");
    assert.equal(candidate.taggedColumn, "");
  }
  assert.equal(state.workflow.ready, false);
});

test("explicit media columns work without name hints but must exist", (t) => {
  const { db, service } = fixture(t);
  service.createDefaultTagTable({ config });
  service.createDefaultMappingTable({ config });
  db.exec(`
    ALTER TABLE media_assets RENAME COLUMN path TO location;
    ALTER TABLE media_assets RENAME COLUMN tagged TO state;
  `);
  const manual = { ...config, pathColumn: "location", taggedColumn: "state" };
  const state = service.getViewState({ config: manual });
  assert.equal(state.workflow.ready, true);
  assert.equal(state.workflow.currentItem.path, "first.jpg");
  assert.equal(state.issues.some(issue => issue.severity === "alert" &&
    ["PATH_COLUMN_NOT_DETECTED", "BOOLEAN_COLUMN_NOT_DETECTED"].includes(issue.code)), false);
  for (const [field, code] of [["pathColumn", "PATH_COLUMN_INVALID"], ["taggedColumn", "BOOLEAN_COLUMN_INVALID"]]) {
    const invalid = service.getViewState({ config: { ...manual, [field]: "missing" } });
    assert.equal(invalid.workflow.ready, false);
    assert.ok(invalid.issues.some(issue => issue.code === code && issue.severity === "alert"));
  }
});

test("the join template requires a unique id on both sides and rechecks before writing", (t) => {
  const { db, service } = fixture(t);
  db.exec(`
    DROP TABLE media_assets;
    CREATE TABLE media_assets (id INTEGER, path TEXT, tagged INTEGER, PRIMARY KEY (id, path));
    CREATE UNIQUE INDEX some_ids ON media_assets(id) WHERE tagged = 1;
    CREATE TABLE media_tags (id INTEGER, name TEXT, UNIQUE(id, name));
  `);
  const warning = () => service.getViewState({ config }).mappingSelection.defaultSqlWarning;
  assert.match(warning(), /unique id column in media_assets/);
  db.exec("CREATE UNIQUE INDEX asset_ids ON media_assets(id)");
  assert.match(warning(), /unique id column in media_tags/);
  db.exec("CREATE UNIQUE INDEX tag_ids ON media_tags(id)");
  assert.equal(warning(), "");
  db.exec("DROP INDEX tag_ids");
  assert.throws(() => service.createDefaultMappingTable({ config }), ValidationError);
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'media_asset_tags'").get(), undefined);
  db.exec("CREATE UNIQUE INDEX tag_ids ON media_tags(id)");
  assert.equal(service.createDefaultMappingTable({ config }).mappingCandidates.length, 1);
});

test("media table setup rolls back DDL when the updated view cannot be loaded", (t) => {
  const { db, service } = fixture(t);
  const refresh = service.getViewState.bind(service);
  for (const [table, create] of [
    ["media_tags", () => service.createDefaultTagTable({ config })],
    ["media_asset_tags", () => service.createDefaultMappingTable({ config })],
  ]) {
    service.getViewState = (options) => {
      assert.ok(refresh(options).schemaTables.some(({ name }) => name === table));
      throw new Error("Refresh failed");
    };
    assert.throws(create, /Refresh failed/);
    assert.equal(db.inTransaction, false);
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = ?").get(table), undefined);
    service.getViewState = refresh;
    assert.ok(create().schemaTables.some(({ name }) => name === table));
    assert.throws(create, ConflictError);
  }
});

test("media config rolls back on the app state connection and respects read-only media", (t) => {
  const { db, service, connection } = fixture(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-media-"));
  const store = new AppStateStore(path.join(root, "state.db"));
  t.after(() => {
    store.db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  service.appStateStore = store;
  connection.readOnly = true;
  db.pragma("query_only = ON");
  assert.throws(() => service.createDefaultTagTable(), ReadOnlyError);
  const original = service.saveConfig(config).persistedConfig;
  service.getViewState = () => { throw new Error("Refresh failed"); };
  assert.throws(() => service.saveConfig({ ...config, pathColumn: "other" }), /Refresh failed/);
  assert.deepEqual(store.getMediaTaggingConfig(connection.id).config, original);
  assert.equal(store.db.inTransaction, false);
});

test("tag creation rolls back an insert on key backfill failure inside a caller transaction", (t) => {
  const { db, service } = fixture(t);
  db.exec(`
    CREATE TABLE media_tags (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TRIGGER reject_key BEFORE UPDATE OF id ON media_tags
      BEGIN SELECT RAISE(FAIL, 'Invalid key'); END;
    BEGIN;
    INSERT INTO media_tags VALUES ('kept', 'existing');
  `);
  assert.throws(() => service.createTag({ config, values: { name: "another" } }), /Invalid key/);
  assert.equal(db.inTransaction, true);
  assert.deepEqual(db.prepare("SELECT id FROM media_tags").pluck().all(), ["kept"]);
  db.exec("COMMIT");

  db.exec(`
    DROP TRIGGER reject_key;
    CREATE TRIGGER ignore_key BEFORE UPDATE OF id ON media_tags
      BEGIN SELECT RAISE(IGNORE); END;
  `);
  assert.throws(() => service.createTag({ config, values: { name: "another" } }), ConflictError);
  assert.deepEqual(db.prepare("SELECT id FROM media_tags").pluck().all(), ["kept"]);
});

test("failed tagging and deletion preserve mappings and flags, successful operations return the new view", (t) => {
  const { db, service } = fixture(t);
  service.createDefaultTagTable({ config });
  service.createDefaultMappingTable({ config });
  service.createTag({ config, values: { name: "A" } });
  const state = service.createTag({ config, values: { name: "B" } });
  const selectedTagKeys = state.tags.map(({ key }) => key);
  const payload = { config, selectedTagKeys, currentItemKey: state.workflow.currentItem.key };
  const mappings = db.prepare("SELECT media_tag_id FROM media_asset_tags ORDER BY media_tag_id").pluck();
  assert.throws(() => service.applyTagging({ ...payload, currentItemKey: "[2]" }), /media item changed/);
  db.exec(`
    CREATE TRIGGER ignore_second BEFORE INSERT ON media_asset_tags WHEN NEW.media_tag_id = 2
      BEGIN SELECT RAISE(IGNORE); END;
  `);
  assert.throws(() => service.applyTagging(payload), ConflictError);
  assert.deepEqual(mappings.all(), []);
  db.exec(`
    DROP TRIGGER ignore_second;
    CREATE TRIGGER ignore_flag BEFORE UPDATE OF tagged ON media_assets
      BEGIN SELECT RAISE(IGNORE); END;
  `);
  assert.throws(() => service.applyTagging(payload), ConflictError);
  assert.deepEqual(mappings.all(), []);
  assert.equal(db.prepare("SELECT tagged FROM media_assets").pluck().get(), 0);
  assert.throws(() => service.skipCurrentMedia(payload), ConflictError);
  db.exec("DROP TRIGGER ignore_flag");
  assert.equal(service.applyTagging({ ...payload, markTagged: false }).workflow.status.taggedCount, 0);
  assert.deepEqual(mappings.all(), [1, 2]);
  db.exec(`
    CREATE TRIGGER reject_delete BEFORE DELETE ON media_tags
      BEGIN SELECT RAISE(ABORT, 'Tag in use'); END;
  `);
  assert.throws(() => service.deleteTag({ config, tagKey: selectedTagKeys[0] }), /Tag in use/);
  assert.deepEqual(mappings.all(), [1, 2]);
  assert.equal(service.skipCurrentMedia(payload).workflow.status.taggedCount, 1);
  assert.equal(db.inTransaction, false);
});
