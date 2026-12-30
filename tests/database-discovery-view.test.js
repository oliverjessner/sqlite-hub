const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

function fixtureResult(overrides = {}) {
  return {
    id: "db-1",
    name: "History",
    path: "/Users/test/Library/Application Support/Arc/History",
    normalizedPath: "/users/test/library/application support/arc/history",
    sizeBytes: 1024 * 1024,
    modifiedAt: "2026-07-13T12:00:00.000Z",
    extension: null,
    isReadable: true,
    isWritable: true,
    hasWal: true,
    hasShm: true,
    likelyInUse: true,
    applicationName: "Arc",
    bundleIdentifier: "company.thebrowser.Browser",
    sourceDirectory: "Application Support",
    tableCount: 2,
    tableNames: ["urls", "visits"],
    sqliteVersion: "3.50.0",
    previewStatus: "loaded",
    previewError: null,
    isAlreadyConnected: false,
    existingConnectionId: null,
    ...overrides,
  };
}

test("Connections exposes Find Installed Databases with and without saved connections", async () => {
  const { renderConnectionsView } = await import(
    pathToFileURL(path.resolve(__dirname, "../frontend/js/views/connections.js")).href
  );
  const baseConnections = {
    recent: [], active: null, loading: false, error: null, searchQuery: "", selectedTagIds: [], tags: [], highlightedConnectionIds: [],
  };
  const empty = renderConnectionsView({ connections: baseConnections });
  const populated = renderConnectionsView({
    connections: {
      ...baseConnections,
      recent: [{ id: "one", label: "One", path: "/tmp/one.db", sizeBytes: 1, tags: [] }],
    },
  });

  assert.match(empty.main, /Find Installed Databases/);
  assert.match(empty.main, /data-action="open-database-discovery"/);
  assert.match(populated.main, /Find Installed Databases/);
});

test("Discover renders settings, filters, disabled connected rows and private details", async () => {
  const view = await import("../frontend/js/components/discoveryResults.js");
  const { createResults, appendResults } = await import("../frontend/js/lib/discovery.js");
  const { main, panel } = view.renderDiscoveryView();
  assert.equal(panel, "");
  assert.match(main, /<h1[^>]*>Find SQLite databases<\/h1>/);
  assert.match(main, /Scan local folders\. Nothing is imported until you confirm\./);
  assert.doesNotMatch(main, /Workspace \/\/ Discover|Start scan|More locations/);
  assert.match(main, /id="scan-scope"[\s\S]*Add custom folder[\s\S]*data-discover="start" disabled>Scan folders/);
  assert.match(main, /class="discovery-switch"[^>]* hidden>/);
  assert.match(main, /class="discovery-side"[^>]* hidden>/);
  assert.match(main, /data-filter="search"/);
  assert.match(main, /data-filter="sourceDirectory"/);
  const list = createResults();
  list.filters.showAlreadyConnected = true;
  appendResults(list, [fixtureResult({ isAlreadyConnected: true, name: "<user input>" })]);
  const markup = view.renderRows(list);
  assert.match(markup, /Already connected/);
  assert.match(markup, /data-select[^>]*disabled/);
  assert.match(markup, /&lt;user input&gt;/);
  const details = view.renderDetails(fixtureResult(), "darwin");
  assert.match(details, /Reveal in Finder/);
  assert.match(details, /Copy path/);
  assert.match(details, /Tables \(2\)/);
});

test("discovery preserves selected matches across pages and filters, excluding connected files", async () => {
  const { createResults, appendResults, selectResults, filterResults } = await import("../frontend/js/lib/discovery.js");
  const list = createResults();
  const items = [
    fixtureResult(),
    fixtureResult({ id: "db-2", name: "Cookies", path: "/tmp/Cookies", sizeBytes: 512, hasWal: false }),
    fixtureResult({ id: "db-3", name: "Known", path: "/tmp/Known", isAlreadyConnected: true }),
  ];
  appendResults(list, items);
  appendResults(list, items);
  assert.equal(list.visible.length, 2);
  selectResults(list, items, true);
  assert.deepEqual([...list.selected].sort(), ["db-1", "db-2"]);
  Object.assign(list.filters, { minSizeMb: "1", walOnly: true });
  filterResults(list);
  assert.deepEqual(list.visible, [items[0]]);
  Object.assign(list.filters, { minSizeMb: "", walOnly: false, showAlreadyConnected: true, sortBy: "sizeBytes", sortDirection: "asc" });
  filterResults(list);
  assert.equal(list.visible[0], items[1]);
  selectResults(list, list.visible, false);
  selectResults(list, list.visible, true);
  assert.deepEqual([...list.selected].sort(), ["db-1", "db-2"]);
});

test("a stale poll cannot replace a new scan, even if the request ignores abort", async t => {
  const { createScanSession } = await import("../frontend/js/lib/discovery.js");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const result = (id, status, results = []) => ({ data: { id, status, results, nextOffset: results.length, resultCount: results.length } });
  let calls = 0, polls = 0, resolve;
  const session = createScanSession({
    async startDatabaseDiscovery() { return result(++calls, "running"); },
    getDatabaseDiscoveryScan() {
      polls++;
      return new Promise(done => { resolve = done; });
    },
    async cancelDatabaseDiscoveryScan(id) { return result(id, "cancelled"); },
  });
  const leave = session.mount(() => {});
  await Promise.all([session.start(["one"], []), session.start(["two"], [])]);
  assert.equal(calls, 1);
  t.mock.timers.tick(500);
  assert.equal(polls, 1);
  await session.cancel();
  await session.start(["two"], []);
  resolve(result(1, "completed", [fixtureResult()]));
  await Promise.resolve();
  assert.equal(session.snapshot.id, 2);
  assert.equal(session.snapshot.list.items.size, 0);
  leave();
  t.mock.timers.tick(5000);
  assert.equal(polls, 1);
});
