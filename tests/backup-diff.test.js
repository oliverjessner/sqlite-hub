const assert = require("node:assert/strict");
const test = require("node:test");
const Database = require("better-sqlite3");
const { buildBackupDiff } = require("../server/services/sqlite/backupDiff");

function fixture(t, schema) {
  const backupDb = new Database(":memory:");
  const currentDb = new Database(":memory:");
  t.after(() => {
    backupDb.close();
    currentDb.close();
  });
  backupDb.exec(schema);
  currentDb.exec(schema);
  const compare = (sampleLimit = 25, onProgress) => buildBackupDiff({
    backupDb, currentDb, sampleLimit, onProgress, comparedAt: new Date(0),
    backup: { id: "before", name: "Before", createdAt: new Date(0).toISOString() },
    currentConnection: { id: "after", label: "After" },
  });
  return { backupDb, currentDb, compare };
}

test("composite keys follow declared key order and distinguish SQLite numbers, text, BLOBs and NULL", t => {
  const { backupDb, currentDb, compare } = fixture(t,
    "CREATE TABLE items (part BLOB, bucket BLOB, value BLOB, PRIMARY KEY (bucket, part))");
  for (const db of [backupDb, currentDb]) {
    db.exec("INSERT INTO items VALUES (NULL,1,NULL), (2.5,1,'real'), ('2',1,'text'), (2,'1','other bucket')");
  }
  backupDb.exec("INSERT INTO items VALUES (2,1,'gone'), (10,1,7), (x'32',1,'before')");
  currentDb.exec("INSERT INTO items VALUES (2,2,'new'), (10.0,1,'7'), (x'32',1,'after')");
  const [table] = compare().data.tables;
  assert.deepEqual(table.keyColumns, ["bucket", "part"]);
  assert.deepEqual([table.added, table.changed, table.removed], [1, 2, 1]);
  assert.deepEqual(table.samples.removed[0].values, { bucket: 1, part: 2, value: "gone" });
  assert.deepEqual(table.samples.added[0].values, { bucket: 2, part: 2, value: "new" });
  const numeric = table.samples.changed.find(row => row.identity[1].value === 10);
  assert.deepEqual(numeric.columns, [{ name: "value", backup: 7, current: "7" }]);
  const binary = table.samples.changed.find(row => row.identity[1].value?.__type === "blob");
  assert.equal(binary.identity[1].value.hexPreview, "32");
  assert.deepEqual(binary.columns, [{ name: "value", backup: "before", current: "after" }]);
});

for (const encoding of ["UTF-8", "UTF-16le"]) {
  test(`text keys stay case-sensitive and aligned across NOCASE and Unicode ordering in ${encoding}`, t => {
    const { backupDb, currentDb, compare } = fixture(t, `
      PRAGMA encoding = '${encoding}';
      CREATE TABLE codes (code TEXT COLLATE NOCASE PRIMARY KEY, n INTEGER);`);
    // U+0100 sorts before ASCII in UTF-16LE byte order. U+10000 and U+E000
    // have opposite relative order in UTF-8 bytes and JS UTF-16 code units.
    backupDb.exec("INSERT INTO codes VALUES ('a',1), ('B',2), ('Ā',3), ('é',4), (char(57344),5), (char(65536),6)");
    currentDb.exec("INSERT INTO codes VALUES ('A',1), ('B',20), ('é',4), (char(65536),60)");
    const [table] = compare().data.tables;
    assert.deepEqual([table.added, table.changed, table.removed], [1, 2, 3]);
    const keys = samples => samples.map(row => row.identity[0].value).sort();
    assert.deepEqual(keys(table.samples.added), ["A"]);
    assert.deepEqual(keys(table.samples.removed), ["a", "Ā", "\uE000"]);
    assert.deepEqual(keys(table.samples.changed), ["B", "\u{10000}"]);
  });
}

test("duplicate nullable primary keys on either side discard partial counts and samples", t => {
  const { backupDb, currentDb, compare } = fixture(t, `
    CREATE TABLE entries (group_id INTEGER, code TEXT, n INTEGER, PRIMARY KEY(group_id, code));
    INSERT INTO entries VALUES (1,'x',1), (2,NULL,2);`);
  currentDb.exec("UPDATE entries SET n = 3 WHERE group_id = 1");
  for (const db of [backupDb, currentDb]) {
    db.exec("INSERT INTO entries VALUES (2,NULL,4)");
    const { data, summary } = compare(1);
    const [table] = data.tables;
    assert.equal(table.status, "skipped");
    assert.match(table.reason, /duplicate/i);
    assert.deepEqual([table.added, table.changed, table.removed], [null, null, null]);
    assert.deepEqual(table.samples, { added: [], changed: [], removed: [] });
    assert.equal(summary.skippedTables, 1);
    assert.equal(summary.rowsChanged, 0);
    db.exec("DELETE FROM entries WHERE n = 4");
  }
});

test("row samples retain side-specific columns but shared rows compare only common columns", t => {
  const { backupDb, currentDb, compare } = fixture(t, "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT)");
  backupDb.exec("ALTER TABLE items ADD COLUMN old TEXT; INSERT INTO items VALUES (1,'same','a'), (2,'gone','b')");
  currentDb.exec("ALTER TABLE items ADD COLUMN fresh TEXT; INSERT INTO items VALUES (1,'same','c'), (3,'new','d')");
  const [table] = compare().data.tables;
  assert.deepEqual([table.added, table.changed, table.removed], [1, 0, 1]);
  assert.deepEqual(table.samples.removed[0].values, { id: 2, label: "gone", old: "b" });
  assert.deepEqual(table.samples.added[0].values, { id: 3, label: "new", fresh: "d" });
});

test("BLOB keys and values compare all bytes even when their displayed previews match", t => {
  const { backupDb, currentDb, compare } = fixture(t,
    "CREATE TABLE files (k BLOB PRIMARY KEY, bytes BLOB) WITHOUT ROWID");
  const original = Buffer.alloc(64, 0xaa);
  const edited = Buffer.from(original);
  edited[63] = 0xbb;
  for (const [db, bytes] of [[backupDb, original], [currentDb, edited]]) {
    db.prepare("INSERT INTO files VALUES (x'01',?), (x'02',?), (?,NULL)").run(original, bytes, bytes);
  }
  const [table] = compare().data.tables;
  assert.deepEqual([table.added, table.changed, table.removed], [1, 1, 1]);
  assert.equal(table.samples.changed[0].identity[0].value.hexPreview, "02");
  const [change] = table.samples.changed[0].columns;
  assert.equal(change.name, "bytes");
  assert.deepEqual(change.backup, { __type: "blob", sizeBytes: 64, hexPreview: "aa".repeat(16) });
  assert.deepEqual(change.current, change.backup);
});

test("adjacent signed 64-bit keys and values remain exact while safe integers stay numeric", t => {
  const { backupDb, currentDb, compare } = fixture(t, "CREATE TABLE amounts (id INTEGER PRIMARY KEY, n INTEGER)");
  backupDb.exec(`INSERT INTO amounts VALUES (-9223372036854775808,42), (1,9223372036854775806),
    (9223372036854775806,3), (9223372036854775807,4)`);
  currentDb.exec("INSERT INTO amounts VALUES (1,9223372036854775807), (9007199254740991,2), (9223372036854775807,4)");
  const diff = compare();
  assert.doesNotThrow(() => JSON.stringify(diff));
  const [table] = diff.data.tables;
  const integer = value => ({ __type: "integer", value });
  assert.deepEqual([table.added, table.changed, table.removed], [1, 1, 2]);
  assert.deepEqual(table.samples.added[0].values, { id: Number.MAX_SAFE_INTEGER, n: 2 });
  assert.deepEqual(table.samples.removed.map(row => row.identity[0].value),
    [integer("-9223372036854775808"), integer("9223372036854775806")]);
  assert.deepEqual(table.samples.changed[0].identity, [{ column: "id", value: 1 }]);
  assert.deepEqual(table.samples.changed[0].columns, [{
    name: "n", backup: integer("9223372036854775806"), current: integer("9223372036854775807"),
  }]);
});

test("sample limits apply independently to each change type without cutting off totals", t => {
  const { backupDb, currentDb, compare } = fixture(t, "CREATE TABLE items (id INTEGER PRIMARY KEY, value TEXT)");
  const fill = db => db.prepare(`WITH RECURSIVE seq(id) AS (SELECT ? UNION ALL SELECT id+1 FROM seq WHERE id < ?)
    INSERT INTO items SELECT id, ? FROM seq`);
  fill(backupDb).run(1, 500, "old");
  fill(currentDb).run(201, 1900, "new");
  currentDb.exec("CREATE TABLE extra(n INTEGER); INSERT INTO extra SELECT 9223372036854775807 FROM items LIMIT 3");
  const progress = [];
  const { summary, data } = compare(2, update => progress.push(update));
  assert.deepEqual(progress.filter(event => event.tableName === "items").map(event => event.rowsCompared),
    [0, 1024, 1900]);
  const items = data.tables.find(table => table.name === "items");
  assert.deepEqual([items.added, items.changed, items.removed], [1400, 300, 200]);
  for (const samples of Object.values(items.samples)) assert.equal(samples.length, 2);
  assert.deepEqual([summary.rowsAdded, summary.rowsChanged, summary.rowsRemoved], [1403, 300, 200]);
  const extra = data.tables.find(table => table.name === "extra");
  assert.equal(extra.samples.added.length, 2);
  for (const row of extra.samples.added) {
    assert.deepEqual(row.values.n, { __type: "integer", value: "9223372036854775807" });
  }
});
