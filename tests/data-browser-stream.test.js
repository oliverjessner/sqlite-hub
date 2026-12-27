const assert = require("node:assert/strict");
const test = require("node:test");
const Database = require("better-sqlite3");
const { DataBrowserService, getTableData } = require("../server/services/sqlite/dataBrowserService");

const name = 'items" log';
const filter = { filterColumn: "title", filterOperator: "=", filterValue: "o'ne%_" };

function fixture(t) {
  const statements = [];
  const db = new Database(":memory:", { verbose: sql => statements.push(sql) });
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (region TEXT, code INTEGER, PRIMARY KEY (region, code)) WITHOUT ROWID;
    INSERT INTO accounts VALUES ('EU', 7);
    CREATE TABLE "items"" log" (
      id INTEGER PRIMARY KEY, title TEXT, score INTEGER, payload BLOB,
      region TEXT DEFAULT 'EU', code INTEGER DEFAULT 7,
      FOREIGN KEY (region, code) REFERENCES accounts
    );
    INSERT INTO "items"" log" (title, score, payload) VALUES
      ('O''Ne%_ first', 3, NULL), ('O''Ne%_ second', 5, X'00FF'),
      ('third o''ne%_', 5, NULL), ('O''Ne%_', 1, NULL),
      ('O''NeXX', 10, NULL), (NULL, 11, NULL);
    CREATE TABLE events (body TEXT);
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq WHERE n < 251)
    INSERT INTO events SELECT n FROM seq;
    PRAGMA query_only = ON;
    BEGIN;
  `);
  statements.length = 0;
  const service = new DataBrowserService({ connectionManager: { getActiveDatabase: () => db } });
  const counts = () => statements.filter(sql => /\bCOUNT\s*\(/i.test(sql));
  return { db, statements, service, counts };
}

test("the filtered page and foreign keys reach the transport before either count starts", async t => {
  const { db, statements, service, counts } = fixture(t);
  const options = { ...filter, sortColumn: "score", sortDirection: "desc", limit: 2 };
  let page, flush;
  const flushing = new Promise(resolve => { flush = resolve; });
  const pending = getTableData(db, name, options, value => {
    page = Object.freeze(value);
    return flushing;
  });
  assert.deepEqual(page.rows.map(row => row.id), [2, 3]);
  assert.equal(page.rows[0].payload.hexPreview, "00ff");
  assert.deepEqual(page.foreignKeys[0].mappings.map(mapping => mapping.resolvedTo), ["region", "code"]);
  assert.equal(page.hasMore, true);
  assert.equal(page.rowCount, null);
  assert.equal(page.totalRowCount, null);
  assert.equal(page.pageCount, null);
  assert.ok(statements.some(sql => /FROM "items"" log" WHERE .* LIMIT /i.test(sql)));
  await Promise.resolve();
  assert.deepEqual(counts(), []);
  flush();
  const result = await pending;
  assert.deepEqual(result, { rowCount: 4, totalRowCount: 6, pageCount: 2 });
  assert.equal(counts().length, 2);
  const legacy = service.getTableData(name, options);
  assert.equal("hasMore" in legacy, false);
  assert.deepEqual({ ...page, ...result }, { ...legacy, hasMore: true });
});

test("only a known final page skips the filtered count, including an exact page boundary", async t => {
  const { db, statements, service, counts } = fixture(t);
  for (const [limit, offset, expectedRows, expectedCounts] of [
    [2, 2, 2, 1],
    [3, 3, 1, 1],
    [2, 4, 0, 2],
    [2, 8, 0, 2],
  ]) {
    const options = { ...filter, limit, offset };
    statements.length = 0;
    let page;
    const result = await getTableData(db, name, options, value => { page = value; });
    assert.equal(page.hasMore, false);
    assert.equal(page.rows.length, expectedRows);
    assert.equal(counts().length, expectedCounts);
    assert.equal(result.rowCount, 4);
    assert.deepEqual({ ...page, ...result }, { ...service.getTableData(name, options), hasMore: false });
  }
  statements.length = 0;
  const result = await getTableData(db, name, { ...filter, filterValue: "absent" }, page => {
    assert.equal(page.hasMore, false);
    assert.deepEqual(page.rows, []);
  });
  assert.deepEqual(result, { rowCount: 0, totalRowCount: 6, pageCount: 1 });
  assert.equal(counts().length, 1);
});

test("unfiltered lookahead works at the maximum page size and preserves rowid identities", async t => {
  const { db, counts, service } = fixture(t);
  let page;
  const result = await getTableData(db, "events", { limit: 250 }, value => { page = value; });
  assert.equal(page.hasMore, true);
  assert.equal(page.rows.length, 250);
  assert.deepEqual(page.rows.at(-1).__identity, { kind: "rowid", values: { rowid: 250 } });
  assert.deepEqual(result, { rowCount: 251, totalRowCount: 251, pageCount: 2 });
  assert.equal(counts().length, 1);
  assert.deepEqual({ ...page, ...result }, { ...service.getTableData("events", { limit: 250 }), hasMore: true });
});

test("a failed page transfer prevents both counts and preserves the transport error", async t => {
  const { db, counts } = fixture(t);
  const disconnected = new Error("Disconnected");
  await assert.rejects(getTableData(db, name, { ...filter, limit: 1 }, async () => {
    throw disconnected;
  }), error => error === disconnected);
  assert.deepEqual(counts(), []);
});
