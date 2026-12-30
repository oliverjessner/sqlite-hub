const assert = require("node:assert/strict");
const test = require("node:test");
const Database = require("better-sqlite3");
const { getOverviewDetails, checkIntegrity } = require("../server/services/sqlite/overviewDetails");

test("overview counts composite mappings, clusters and both kinds of index without loading table details", t => {
  const statements = [];
  const db = new Database(":memory:", { verbose: sql => statements.push(sql) });
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE "p""arent" (a, b, PRIMARY KEY (a, b)) WITHOUT ROWID;
    CREATE TABLE child (code TEXT UNIQUE, a, b, FOREIGN KEY (a, b) REFERENCES "p""arent");
    CREATE INDEX child_a ON child(a);
    CREATE TABLE tree (id INTEGER PRIMARY KEY, parent REFERENCES tree);
    CREATE TABLE orphan (id INTEGER REFERENCES missing);
    CREATE VIEW child_view AS SELECT code FROM child;
    INSERT INTO "p""arent" VALUES (1, 1), (2, 2), (3, 3);
    INSERT INTO child VALUES ('one', 1, 1), ('two', 2, 2);
    INSERT INTO tree VALUES (1, NULL);
    CREATE TEMP TABLE child (other TEXT);
    PRAGMA query_only = ON;
  `);
  statements.length = 0;
  const details = getOverviewDetails(db);
  assert.deepEqual(details.schemaMap, {
    tableCount: 4, indexCount: 1, relationshipCount: 3, fkClusters: 2, isolatedTables: 1,
  });
  const reads = statements.splice(0);
  const named = getOverviewDetails(db, { includeIsolatedTableNames: true });
  assert.deepEqual(named.schemaMap, { ...details.schemaMap, isolatedTableNames: ["orphan"] });
  assert.deepEqual(statements, reads, "The list should reuse the existing schema analysis");
  assert.deepEqual(details.topTablesByRowCount, [
    { name: 'p"arent', rowCount: 3, indexCount: 1 },
    { name: "child", rowCount: 2, indexCount: 2 },
    { name: "tree", rowCount: 1, indexCount: 0 },
    { name: "orphan", rowCount: 0, indexCount: 0 },
  ]);
  assert.doesNotMatch(statements.join("\n"), /table_x?info|index_x?info|table_list|integrity_check|quick_check/i);
  if (db.pragma("compile_options").some(row => row.compile_options === "ENABLE_DBSTAT_VTAB")) {
    assert.deepEqual(details.warnings, []);
    const sizes = db.prepare(`
      SELECT name, SUM(pgsize) AS sizeBytes FROM dbstat
      WHERE name NOT LIKE 'sqlite_%' GROUP BY name ORDER BY name
    `).all();
    assert.deepEqual(details.topTablesByEstimatedSize.sort((a, b) => a.name < b.name ? -1 : 1), sizes);
  }
});

test("overview limits the rankings while counting all tables and retaining alphabetical ties", t => {
  const db = new Database(":memory:");
  t.after(() => db.close());
  for (let n = 11; n >= 0; n--) db.exec(`CREATE TABLE t${n} (data BLOB)`);
  db.exec("INSERT INTO t9 VALUES (zeroblob(65536))");
  const details = getOverviewDetails(db, { includeIsolatedTableNames: true });
  assert.equal(details.schemaMap.tableCount, 12);
  assert.equal(details.schemaMap.isolatedTables, 12);
  assert.deepEqual(details.schemaMap.isolatedTableNames,
    ["t0", "t1", "t10", "t11", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9"]);
  assert.deepEqual(details.topTablesByRowCount.map(row => row.name),
    ["t9", "t0", "t1", "t10", "t11", "t2", "t3", "t4", "t5", "t6"]);
  if (!details.warnings.length) {
    assert.equal(details.topTablesByEstimatedSize.length, 10);
    assert.equal(details.topTablesByEstimatedSize[0].name, "t9");
  }
});

test("an unreadable table and unavailable dbstat preserve the rest of the overview", t => {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE broken (id); CREATE TABLE ready (id); INSERT INTO ready VALUES (1)");
  const details = getOverviewDetails({
    prepare(sql) {
      if (/FROM main\."broken"|FROM dbstat/i.test(sql)) throw new Error("Unavailable");
      return db.prepare(sql);
    },
  });
  assert.deepEqual(details.topTablesByRowCount, [
    { name: "ready", rowCount: 1, indexCount: 0 },
    { name: "broken", rowCount: null, indexCount: 0 },
  ]);
  assert.deepEqual(details.topTablesByEstimatedSize, []);
  assert.match(details.warnings[0], /dbstat/);
});

test("each integrity check runs once and includes every diagnostic from SQLite", t => {
  const statements = [];
  const db = new Database(":memory:", { verbose: sql => statements.push(sql) });
  t.after(() => db.close());
  const result = checkIntegrity(db);
  assert.equal(result.ok, true);
  assert.deepEqual(result.messages, ["ok"]);
  assert.equal(new Date(result.checkedAt).toISOString(), result.checkedAt);

  db.exec(`
    CREATE TABLE invalid (n INTEGER CHECK (n > 0));
    PRAGMA ignore_check_constraints = ON;
    INSERT INTO invalid VALUES (-1), (-2);
    PRAGMA ignore_check_constraints = OFF;
  `);
  const failure = checkIntegrity(db);
  assert.equal(failure.ok, false);
  assert.equal(failure.messages.length, 2);
  for (const message of failure.messages) assert.match(message, /CHECK constraint failed in invalid/);
  assert.equal(statements.filter(sql => /integrity_check/i.test(sql)).length, 2);
  assert.doesNotMatch(statements.join("\n"), /quick_check/i);
});

test("only a single exact ok row passes the integrity check", () => {
  for (const messages of [[], ["OK"], ["ok", "error"]]) {
    const result = checkIntegrity({ pragma: () => messages.map(integrity_check => ({ integrity_check })) });
    assert.equal(result.ok, false);
    assert.deepEqual(result.messages, messages);
  }
});
