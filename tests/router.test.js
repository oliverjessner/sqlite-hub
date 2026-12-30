const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

let routerModulePromise = null;

function loadRouterModule() {
  if (!routerModulePromise) {
    routerModulePromise = import(
      pathToFileURL(path.resolve(__dirname, "../frontend/js/router.js")).href
    );
  }

  return routerModulePromise;
}

test("data route reads a row primary key from the second hash", async () => {
  const { parseHash } = await loadRouterModule();
  const route = parseHash("#/data#14a06a1ffa23e08ae86becec0c5d8b38");

  assert.equal(route.name, "data");
  assert.equal(route.path, "/browse");
  assert.equal(route.params.tableName, null);
  assert.equal(route.params.rowPrimaryKey, "14a06a1ffa23e08ae86becec0c5d8b38");
});

test("data table route keeps table name and row primary key separate", async () => {
  const { parseHash } = await loadRouterModule();
  const route = parseHash("#/data/companies#abc%20123");

  assert.equal(route.name, "data");
  assert.equal(route.path, "/browse/companies");
  assert.equal(route.params.tableName, "companies");
  assert.equal(route.params.rowPrimaryKey, "abc 123");
});

test("table advisor route supports an optional table name", async () => {
  const { parseHash } = await loadRouterModule();
  const route = parseHash("#/table-advisor/users");

  assert.equal(route.name, "tableAdvisor");
  assert.equal(route.path, "/table-advisor/users");
  assert.equal(route.params.tableName, "users");
});

test('Browse and Sheets use distinct top-level routes while legacy Data links remain readable', async () => {
  const { parseHash } = await loadRouterModule();
  const browse = parseHash('#/browse');
  const sheets = parseHash('#/sheets');
  assert.equal(browse.params.mode, 'browse');
  assert.equal(sheets.params.mode, 'sheets');
  assert.equal(browse.path, '/browse');
  assert.equal(sheets.path, '/sheets');
  assert.equal(browse.params.tableName, null);
  assert.equal(sheets.params.tableName, null);
  assert.equal(parseHash('#/data').params.mode, 'browse');
  assert.equal(parseHash('#/data/items#row%201').params.rowPrimaryKey, 'row 1');
});

test('table links round-trip identifiers without storing filters, paths or row keys', async () => {
  const { dataTablePath, parseHash } = await loadRouterModule();
  for (const mode of ['browse', 'sheets']) {
    const tableName = ' Café #1 / 50% ?& + %2F ';
    const id = 'conn_x+y&z';
    const path = dataTablePath(mode, tableName, id);
    assert.equal(path, `/${mode}/${encodeURIComponent(tableName)}?connection=conn_x%2By%26z`);
    const route = parseHash(`#${path}&filter=secret&path=/tmp/private.db#row`);
    assert.equal(route.path, path);
    assert.deepEqual(route.params, { mode, tableName, connectionId: id, rowPrimaryKey: null });
  }
});

test('the router replaces a legacy Data URL with the canonical Browse URL', async () => {
  const { createRouter } = await loadRouterModule();
  const originalWindow = global.window;
  const routes = [];
  let listener = null;
  global.window = {
    location: { hash: '#/data/companies' },
    history: {
      replaceState(_state, _title, hash) {
        global.window.location.hash = hash;
      },
    },
    addEventListener(event, callback) {
      if (event === 'hashchange') listener = callback;
    },
  };

  try {
    createRouter(route => routes.push(route)).start();
    assert.equal(typeof listener, 'function');
    assert.equal(global.window.location.hash, '#/browse/companies');
    assert.equal(routes[0].path, '/browse/companies');
    assert.equal(routes[0].params.tableName, 'companies');
  } finally {
    global.window = originalWindow;
  }
});

test('a table selection updates the current entry and Logs return target without racing navigation', async t => {
  const { createRouter, parseHash } = await loadRouterModule();
  const previousWindow = global.window;
  t.after(() => { global.window = previousWindow; });
  const location = { hash: '#/sheets' };
  const visits = [];
  let change;
  global.window = {
    location,
    history: { replaceState(_state, _title, hash) { location.hash = hash; } },
    addEventListener(_event, listener) { change = listener; },
  };
  const router = createRouter(route => visits.push(route.path));
  router.start();
  const target = '#/sheets/orders?connection=conn_test';
  router.syncDataRoute(parseHash(target));
  assert.equal(location.hash, target);
  assert.deepEqual(visits, ['/sheets']);
  router.toggleLogs();
  await change();
  router.toggleLogs();
  assert.equal(location.hash, target);
  await change();
  location.hash = '#/editor';
  router.syncDataRoute(parseHash('#/sheets/users?connection=conn_test'));
  assert.equal(location.hash, '#/editor');
});

test("empty, root and old Documents links open Connections in the same history entry", async t => {
  const { createRouter } = await loadRouterModule();
  const previousWindow = global.window;
  t.after(() => { global.window = previousWindow; });
  const location = { hash: "" };
  let change;
  const visits = [];
  const replacements = [];
  global.window = {
    location,
    history: { replaceState(_state, _title, hash) { replacements.push(hash); location.hash = hash; } },
    addEventListener(_event, listener) { change = listener; },
  };
  const router = createRouter(route => visits.push(route));
  const connections = { name: "connections", path: "/connections", params: {} };
  router.start();
  assert.deepEqual(visits.splice(0), [connections]);
  assert.deepEqual(replacements.splice(0), ["#/connections"]);
  for (const hash of ["", "#", "#/", "#/documents/first", "#/documents"]) {
    location.hash = hash;
    await change();
    assert.equal(location.hash, "#/connections");
    assert.deepEqual(visits.splice(0), [connections]);
    assert.deepEqual(replacements.splice(0), ["#/connections"]);
  }
});

test("direct links keep their destination and Logs defaults back to Connections", async t => {
  const { createRouter } = await loadRouterModule();
  const previousWindow = global.window;
  t.after(() => { global.window = previousWindow; });
  const location = { hash: "#/logs" };
  let change;
  global.window = {
    location,
    history: { replaceState() { assert.fail("Unexpected redirect"); } },
    addEventListener(_event, listener) { change = listener; },
  };
  const router = createRouter(route => route.name);
  assert.equal(router.start(), "logs");
  router.toggleLogs();
  assert.equal(location.hash, "#/connections");
  for (const [hash, name] of [
    ["#/connections", "connections"], ["#/connections#saved", "connections"],
    ["#/charts/17", "charts"], ["#/structure/Caf%C3%A9", "structure"],
    ["#/sheets/books?connection=conn_1", "data"], ["#/editor/results", "editorResults"],
    ["#/backups", "backups"], ["#/discovery", "discovery"], ["#/unknown", "notFound"],
  ]) {
    location.hash = hash;
    assert.equal(change(), name);
    assert.equal(location.hash, hash);
  }
});
