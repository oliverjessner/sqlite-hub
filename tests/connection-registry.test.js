const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

let registryModulePromise = null;

function loadRegistryModule() {
  if (!registryModulePromise) {
    registryModulePromise = import(
      pathToFileURL(path.resolve(__dirname, "../frontend/js/utils/connectionRegistry.js")).href
    );
  }

  return registryModulePromise;
}

function createConnections() {
  return [
    {
      id: "conn_trump",
      label: "TRUMP LIVE INTERVIEWS",
      path: "/Users/oli/database/project_trump/trump.sqlite",
      tags: [
        { id: 1, name: "Journalism" },
        { id: 2, name: "Research" },
      ],
    },
    {
      id: "conn_client",
      label: "Client Ledger",
      path: "/Users/oli/database/client.sqlite",
      tags: [{ id: 3, name: "Client" }],
    },
    {
      id: "conn_stocks",
      label: "Market Notes",
      path: "/Users/oli/database/stocks.sqlite",
      tags: [{ id: 4, name: "Stocks" }],
    },
  ];
}

test("connection registry search matches name, filename, path, and tags", async () => {
  const { filterConnections } = await loadRegistryModule();
  const connections = createConnections();

  assert.deepEqual(
    filterConnections(connections, { searchQuery: "trump" }).map(connection => connection.id),
    ["conn_trump"]
  );
  assert.deepEqual(
    filterConnections(connections, { searchQuery: "CLIENT.SQLITE" }).map(connection => connection.id),
    ["conn_client"]
  );
  assert.deepEqual(
    filterConnections(connections, { searchQuery: "project_trump" }).map(connection => connection.id),
    ["conn_trump"]
  );
  assert.deepEqual(
    filterConnections(connections, { searchQuery: "journalism" }).map(connection => connection.id),
    ["conn_trump"]
  );
  assert.equal(filterConnections(connections, { searchQuery: "   " }).length, 3);
});

test("search includes directories hidden by path shortening on cards", async () => {
  const { filterConnections } = await loadRegistryModule();
  const connections = createConnections();
  connections[1].path = "C:\\Users\\Archive\\Reports\\Invoices\\client.sqlite";
  assert.deepEqual(filterConnections(connections, { searchQuery: "/users/oli/database/project" }), [connections[0]]);
  assert.deepEqual(filterConnections(connections, { searchQuery: "archive\\reports" }), [connections[1]]);
});

test("connection registry tag filters use OR and combine with search by AND", async () => {
  const { filterConnections } = await loadRegistryModule();
  const connections = createConnections();

  assert.deepEqual(
    filterConnections(connections, { selectedTagIds: [1] }).map(connection => connection.id),
    ["conn_trump"]
  );
  assert.deepEqual(
    filterConnections(connections, { selectedTagIds: [1, 3] }).map(connection => connection.id),
    ["conn_trump", "conn_client"]
  );
  assert.deepEqual(
    filterConnections(connections, { searchQuery: "trump", selectedTagIds: [3, 4] }).map(
      connection => connection.id
    ),
    []
  );
  assert.deepEqual(
    filterConnections(connections, { searchQuery: "trump", selectedTagIds: [1, 3] }).map(
      connection => connection.id
    ),
    ["conn_trump"]
  );
});

test("pinning the active connection preserves usage order, tags and the original registry", async () => {
  const { getOrderedConnections } = await loadRegistryModule();
  const recent = createConnections();
  const [first, active, imported] = recent;
  first.lastOpenedAt = "2026-01-01";
  imported.lastOpenedAt = "2026-02-01";
  active.sizeBytes = 512;
  active.lastModifiedAt = "2026-02-02";
  const ordered = getOrderedConnections(recent, { id: active.id }, {
    sizeBytes: 0,
    lastModifiedAt: "2026-03-01",
  });

  assert.deepEqual(ordered, [
    { ...active, sizeBytes: 0, lastModifiedAt: "2026-03-01" },
    first,
    imported,
  ]);
  assert.equal(active.sizeBytes, 512);
  assert.deepEqual(recent, [first, active, imported]);
  assert.deepEqual(getOrderedConnections(recent, null), recent);
});

test("an active file remains available when the registry has not loaded", async () => {
  const { getOrderedConnections } = await loadRegistryModule();
  const [active] = createConnections();
  active.sizeBytes = 2048;
  active.lastModifiedAt = "2026-03-01";
  assert.deepEqual(getOrderedConnections([], active, { sizeBytes: null }), [active]);
});
