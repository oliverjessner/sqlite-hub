// node tests/backup-diff-benchmark.cjs [server/services/sqlite/backupDiff.base.cjs]
// Put the optional baseline alongside backupDiff.js so its relative imports resolve.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const Database = require("better-sqlite3");

const ROWS = 100_000;
const SHIFT = ROWS / 10;
const SAMPLE_LIMIT = 25;

function createFixture(file, shift) {
  const db = new Database(file);
  try {
    // Overlapping IDs alternate between a text change and a change to the
    // last BLOB byte, beyond the identical 16-byte previews.
    const changedBlob = Buffer.alloc(256);
    changedBlob[255] = 1;
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT, payload BLOB)");
    db.prepare(`
      WITH RECURSIVE ids(id) AS (
        VALUES (1 + @shift) UNION ALL SELECT id + 1 FROM ids WHERE id < @rows + @shift
      )
      INSERT INTO items
      SELECT id, printf('%0512d', id + CASE WHEN id % 2 = 0 THEN @shift ELSE 0 END),
             CASE WHEN @shift > 0 AND id % 2 = 1 THEN @changedBlob ELSE zeroblob(256) END
      FROM ids
    `).run({ rows: ROWS, shift, changedBlob });
  } finally {
    db.close();
  }
}

function measure(implementation, backupPath, currentPath) {
  const { buildBackupDiff } = require(implementation);
  const backupDb = new Database(backupPath, { readonly: true });
  const currentDb = new Database(currentPath, { readonly: true });
  try {
    const input = {
      backupDb, currentDb, sampleLimit: SAMPLE_LIMIT, comparedAt: new Date(0),
      backup: { id: 1, name: "Original", createdAt: new Date(0).toISOString() },
      currentConnection: { id: "benchmark", label: "Current" },
    };
    const start = performance.now();
    const { summary, data } = buildBackupDiff(input);
    const elapsedMs = performance.now() - start;
    const { maxRSS } = process.resourceUsage();
    process.stdout.write(JSON.stringify({ elapsedMs, maxRSS, summary, data }));
  } finally {
    currentDb.close();
    backupDb.close();
  }
}

function benchmark(root, baseline) {
  const versions = [["current", require.resolve("../server/services/sqlite/backupDiff.js")]];
  if (baseline) versions.unshift(["original", path.resolve(baseline)]);
  const backup = path.join(root, "backup.db");
  createFixture(backup, 0);
  for (const [scenario, shift] of [["unchanged", 0], ["high-churn", SHIFT]]) {
    const current = path.join(root, scenario + ".db");
    if (shift) createFixture(current, shift);
    else fs.copyFileSync(backup, current);
    let reference;
    for (const [version, file] of versions) {
      // maxRSS is a lifetime peak. Never mix fixture generation or a prior diff into it.
      const { elapsedMs, maxRSS, summary, data } = JSON.parse(execFileSync(process.execPath,
        [__filename, "--measure", file, backup, current], { encoding: "utf8" }));
      const [table] = data.tables;
      assert.equal(table.status, "comparable", table.reason);
      assert.equal(summary.schemaChanges, 0);
      const counts = { added: shift, changed: shift ? ROWS - shift : 0, removed: shift };
      assert.deepEqual([summary.rowsAdded, summary.rowsChanged, summary.rowsRemoved],
        [counts.added, counts.changed, counts.removed]);
      for (const [kind, count] of Object.entries(counts)) {
        assert.equal(table[kind], count);
        const firstId = { added: ROWS + 1, changed: shift + 1, removed: 1 }[kind];
        assert.deepEqual(table.samples[kind].map(row => row.identity[0].value),
          Array.from({ length: Math.min(count, SAMPLE_LIMIT) }, (_, i) => firstId + i));
      }
      for (const row of table.samples.changed) {
        assert.deepEqual(row.columns.map(column => column.name), [row.identity[0].value % 2 ? "payload" : "body"]);
      }
      if (reference) assert.deepEqual({ summary, data }, reference);
      else reference = { summary, data };
      console.log(`backup-diff benchmark ${scenario} ${version} rows=${ROWS} text=512B blob=256B ` +
        `elapsedMs=${elapsedMs.toFixed(1)} maxRSSMiB=${(maxRSS / 1024).toFixed(1)} ` +
        `added=${table.added} changed=${table.changed} removed=${table.removed}`);
    }
    fs.unlinkSync(current);
  }
}

if (process.argv[2] === "--measure") {
  measure(...process.argv.slice(3));
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-diff-"));
  try {
    benchmark(root, process.argv[2]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
