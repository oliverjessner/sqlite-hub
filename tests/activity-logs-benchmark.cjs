// node tests/activity-logs-benchmark.cjs [server/services/storage/appStateStore.base.cjs]
// Keep the optional baseline beside appStateStore.js so its relative imports resolve.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const CURRENT = require.resolve("../server/services/storage/appStateStore.js");
const LIMIT = 80;
const EPOCH = 1767225600;

function seed(file, implementation, size) {
  const { AppStateStore } = require(implementation);
  const { db } = new AppStateStore(file);
  const runs = size / 2;
  const timestamp = seconds => `strftime('%Y-%m-%dT%H:%M:%fZ', ${EPOCH} + ${seconds}, 'unixepoch')`;
  try {
    // Paired timestamps exercise the cross-source tie break. Every tenth pair
    // belongs to another database. Unscoped MCP failures stay in the results.
    db.exec(`
      WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<1000)
      INSERT INTO query_history (id, database_key, normalized_sql, raw_sql, title, query_type,
        tables_detected, is_saved, use_count, first_executed_at, last_used_at)
      SELECT i, CASE WHEN i%10=0 THEN 'other' ELSE 'shop' END,
        'select amount from orders where customer_id = ' || i,
        'SELECT amount FROM orders WHERE customer_id = ' || i,
        CASE WHEN i%4=0 THEN 'Customer orders' END, 'select', '["orders"]', i%4=0,
        ${runs / 1000}, ${timestamp("i")}, ${timestamp(`${runs - 1000} + i`)} FROM ids;

      WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<${runs})
      INSERT INTO query_runs (id, history_id, executed_at, executed_by, duration_ms, row_count, status, error_message)
      SELECT i, (i-1)%1000+1, ${timestamp("i")}, CASE WHEN i%3=0 THEN 'cli' ELSE 'user' END,
        i%37, CASE WHEN i%41!=0 THEN i%12 END, CASE WHEN i%41=0 THEN 'error' ELSE 'success' END,
        CASE WHEN i%41=0 THEN 'Database busy' END FROM ids;

      INSERT INTO access_log (id, source, action, database_key, target_type, target_name, status,
        started_at, duration_ms, error_message, metadata_json)
      SELECT id, CASE WHEN id%20=9 THEN 'mcp' WHEN id%3=0 THEN 'api' ELSE 'user' END,
        CASE WHEN id%20=9 THEN 'mcp.request' WHEN id%3=0 THEN 'api.tables.list' ELSE 'data.row.update' END,
        CASE WHEN id%20=9 THEN NULL WHEN id%10=0 THEN 'other' ELSE 'shop' END,
        'table', 'orders', CASE WHEN id%20=9 THEN 'error' ELSE 'success' END,
        executed_at, id%23, CASE WHEN id%20=9 THEN 'Invalid request' END,
        json_object('requestId', id) FROM query_runs;
    `);
  } finally {
    db.close();
  }
}

function measure(implementation, file, offset, previousSnapshot) {
  const { AppStateStore } = require(implementation);
  const store = new AppStateStore(file, { alreadyInitialized: true });
  try {
    const [query, access] = previousSnapshot?.split(":").map(Number) ?? [];
    const start = performance.now();
    const page = store.listActivityLogs({
      databaseKey: "shop", limit: LIMIT, offset: Number(offset), includeSnapshot: true,
      snapshot: previousSnapshot ? { query, access } : null,
    });
    const elapsedMs = performance.now() - start;
    const { maxRSS } = process.resourceUsage();
    if (implementation === CURRENT) assert.ok(page.snapshot);
    process.stdout.write(JSON.stringify({ page, elapsedMs, maxRSS }));
  } finally {
    store.db.close();
  }
}

function benchmark(file, size, baseline) {
  seed(file, baseline ?? CURRENT, size);
  const total = size * 9 / 10;
  let snapshot;
  function read(version, implementation, offset = 0) {
    // Each child has its own lifetime RSS peak. Run only one at a time.
    const args = [__filename, "--measure", implementation, file, String(offset)];
    if (offset) args.push(snapshot);
    const { page, elapsedMs, maxRSS } = JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8" }));
    if (offset) assert.equal(page.snapshot, snapshot);
    snapshot = page.snapshot;
    delete page.snapshot;
    assert.deepEqual([page.total, page.offset, page.limit, page.items.length, page.hasMore],
      [total, offset, LIMIT, LIMIT, offset + LIMIT < total]);
    page.items.forEach((item, index) => {
      const pair = Math.floor((offset + index) / 2);
      const id = size / 2 - 1 - pair - Math.floor(pair / 9);
      assert.equal(item.id, `${index % 2 ? "access" : "query"}:${id}`);
      assert.equal(item.databaseKey, index % 2 && id % 20 === 9 ? null : "shop");
      assert.equal(item.occurredAt, new Date((EPOCH + id) * 1000).toISOString());
    });
    console.log(`activity-logs benchmark rows=${size} ${version} offset=${offset} total=${page.total} ` +
      `elapsedMs=${elapsedMs.toFixed(1)} maxRSSMiB=${(maxRSS / 1024).toFixed(1)}`);
    return page;
  }

  if (baseline) {
    const original = read("original", baseline);
    const { AppStateStore } = require(CURRENT);
    const before = fs.statSync(file).size;
    const start = performance.now();
    new AppStateStore(file).db.close();
    const elapsedMs = performance.now() - start;
    const growth = fs.statSync(file).size - before;
    console.log(`activity-logs benchmark rows=${size} migrationMs=${elapsedMs.toFixed(1)} growthMiB=${(growth / 1048576).toFixed(1)}`);
    assert.deepEqual(read("current", CURRENT), original);
  } else {
    read("current", CURRENT);
  }
  read("current", CURRENT, Math.floor(total / 2 / LIMIT) * LIMIT);
  read("current", CURRENT, total - LIMIT);
}

if (process.argv[2] === "--measure") {
  measure(...process.argv.slice(3));
} else {
  const baseline = process.argv[2] && path.resolve(process.argv[2]);
  for (const size of [100_000, 1_000_000]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-logs-"));
    try {
      benchmark(path.join(root, "state.db"), size, baseline);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
}
