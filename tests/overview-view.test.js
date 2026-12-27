const assert = require("node:assert/strict");
const test = require("node:test");

async function render({ data, ...overview } = {}) {
  const { renderOverviewView } = await import("../frontend/js/views/overview.js");
  return renderOverviewView({
    connections: { active: { id: "conn_demo", label: "Demo", readOnly: true } },
    overview: {
      data: {
        file: { sizeBytes: 4096, walSizeBytes: 2048 },
        sqlite: { journalMode: "wal" },
        estimatedSizeBytes: 8192,
        counts: { tables: 3, views: 1, indexes: 2, triggers: 0 },
        integrity: null,
        ...data,
      },
      ...overview,
    },
  }).main;
}

test("Overview shows storage and the manual check while table statistics load", async () => {
  const html = await render({ detailsLoading: true });
  assert.match(html, /data-overview-storage/);
  assert.match(html, /data-db-main-size\s+data-size-bytes="4096"/);
  assert.match(html, /data-db-wal-size\s+data-size-bytes="2048"/);
  assert.match(html, /data-db-logical-size\s+data-size-bytes="8192"/);
  assert.match(html, /data-action="refresh-database-status"/);
  assert.match(html, /role="status" data-overview-details-loading/);
  assert.doesNotMatch(html, /data-top-tables|Mostly standalone schema|FK Clusters|retry-overview-details/);
  assert.match(html, /data-overview-integrity[\s\S]*SQLite integrity_check/);
  assert.match(html, /status-badge--muted">Not checked</);
  assert.doesNotMatch(html, /QUICK_CHECK|status-badge--success|<time\b/);
  assert.match(html, /data-action="run-integrity-check"[^>]*>Run integrity check</);
  assert.doesNotMatch(html, /data-action="run-integrity-check"[^>]*disabled/);
});

test("a statistics error keeps storage and the manual check available and retries only statistics", async () => {
  const html = await render({ detailsError: { message: "Cannot read <items>" } });
  assert.match(html, /role="alert"[^>]*>\s*Could not load[^<]+Cannot read &lt;items&gt;/);
  assert.match(html, /data-action="retry-overview-details"/);
  assert.match(html, /data-overview-storage/);
  assert.match(html, /data-action="run-integrity-check"/);
  assert.doesNotMatch(html, /data-overview-details-loading|data-top-tables|refresh-view|<items>/);
});

test("loaded statistics distinguish unknown values from actual zeroes", async () => {
  const html = await render({ data: {
    counts: null,
    topTablesByRowCount: [{ name: "items", rowCount: null, indexCount: 0 }],
    topTablesByEstimatedSize: [{ name: "items", sizeBytes: null }],
    warnings: ["No size estimates for <items>"],
    schemaMap: { tableCount: 1, relationshipCount: 0, fkClusters: 0, isolatedTables: 1 },
  } });
  assert.match(html, /USER_VERSION: Unknown/);
  assert.match(html, /SCHEMA_VERSION: Unknown/);
  assert.match(html, /No size estimates for &lt;items&gt;/);
  assert.match(html, /data-top-tables[\s\S]*?<td[^>]*>Unknown<\/td>\s*<td[^>]*>0<\/td>\s*<td[^>]*>Unknown<\/td>/);
  assert.match(html, /Mostly standalone schema/);
  assert.doesNotMatch(html, /data-overview-details-loading|retry-overview-details/);
});

test("integrity results show the local check time, distinguish SQLite findings and escape messages", async () => {
  const { formatDateTime } = await import("../frontend/js/utils/format.js");
  const checkedAt = "2026-03-12T09:52:11.000Z";
  const passed = await render({ data: { integrity: { ok: true, checkedAt, messages: ["ok"] } } });
  assert.match(passed, /status-badge--success">Passed</);
  assert.ok(passed.includes(`<time datetime="${checkedAt}">${formatDateTime(checkedAt)}</time>`));
  const issues = await render({ data: { integrity: { ok: false, checkedAt, messages: ["<bad page>", "Missing A & B"] } } });
  assert.match(issues, /Issues found/);
  assert.match(issues, /&lt;bad page&gt;[\s\S]*Missing A &amp; B/);
  assert.ok(issues.includes(`datetime="${checkedAt}"`));
  assert.doesNotMatch(issues, /<bad page>|status-badge--success|Check failed/);
});

test("a new check suppresses stale success and can be retried after an error", async () => {
  const data = { integrity: { ok: true, checkedAt: "2026-03-12T09:52:11.000Z", messages: ["ok"] } };
  const running = await render({ data, checking: true });
  assert.match(running, /role="status"[^>]*>\s*<span[^>]*>Checking…/);
  assert.match(running, /data-action="run-integrity-check"[^>]*disabled[^>]*>Run integrity check</);
  assert.doesNotMatch(running, /status-badge--success|Passed/);
  const failed = await render({ data, checkError: { message: "Database <locked>" } });
  assert.match(failed, /Check failed/);
  assert.match(failed, /role="alert">Database &lt;locked&gt;/);
  assert.match(failed, /data-action="run-integrity-check"/);
  assert.doesNotMatch(failed, /<locked>|status-badge--success|Passed|data-action="run-integrity-check"[^>]*disabled/);
});

test("Top Tables provides a single Browse link per row and preserves special characters", async () => {
  const { renderOverviewView } = await import("../frontend/js/views/overview.js");
  const { parseHash } = await import("../frontend/js/router.js");
  const names = ['Sales / #1? <EU> & "UK"', "50% #/ Frühjahr", "Asia%2FAfrica"];
  const { main } = renderOverviewView({
    connections: { active: { id: "conn_demo", label: "Demo", path: "/local/demo.db" } },
    overview: { data: { topTablesByRowCount: names.map(name => ({ name, rowCount: 1, indexCount: 0 })) } },
  });
  const table = main.match(/<table data-top-tables[\s\S]*?<\/table>/)[0];
  const links = [...table.matchAll(/<a href="([^"]+)"/g)];
  assert.equal(links.length, names.length);
  assert.doesNotMatch(table, /<EU>|\/local\/demo.db/);
  assert.match(table, /aria-label="Open Sales \/ #1\? &lt;EU&gt; &amp; &quot;UK&quot; in Browse"/);
  for (const [index, [, href]] of links.entries()) {
    const route = parseHash(href);
    assert.equal(route.name, "data");
    assert.equal(route.params.mode, "browse");
    assert.equal(route.params.connectionId, "conn_demo");
    assert.equal(route.params.tableName, names[index]);
    assert.equal(route.params.rowPrimaryKey, null);
  }
});
