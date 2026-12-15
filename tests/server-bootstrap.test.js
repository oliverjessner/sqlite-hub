const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen, parsePortArgument, resolvePort } = require("../server/bootstrap/listen");

test("loading the package and reading startup options leave the state directory untouched", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-import-"));
  const overrides = { HOME: root, APPDATA: root, XDG_STATE_HOME: root, PORT: "4181" };
  const previous = { ...process.env };

  try {
    Object.assign(process.env, overrides);
    assert.ok(require("../server/utils/appPaths").resolveAppStateDirectory().startsWith(root));
    const hub = require("..");
    assert.equal(hub.DEFAULT_PORT, 4173);
    assert.equal(hub.DEFAULT_HOST, "127.0.0.1");
    assert.equal(hub.resolvePort(), 4181);
    assert.equal(typeof hub.startServer, "function");
    assert.throws(() => hub.startServer({ port: -1 }), /Invalid port/);
    assert.deepEqual(fs.readdirSync(root), []);
  } finally {
    for (const key of Object.keys(overrides)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("port parsing accepts CLI syntax, ephemeral ports and valid boundaries", () => {
  assert.equal(parsePortArgument(["--port", "4180"]), "4180");
  assert.equal(parsePortArgument(["--port=0"]), "0");
  assert.equal(parsePortArgument([]), undefined);
  assert.equal(resolvePort(""), 4173);
  assert.equal(resolvePort("0"), 0);
  assert.equal(resolvePort("65535"), 65535);
  for (const invalid of [-1, 0.5, 65536, "bad"]) {
    assert.throws(() => resolvePort(invalid), /Invalid port/);
  }
});

test("independent runtimes close their databases and restore only their own active connection", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-runtime-"));
  const paths = { appStateDbPath: path.join(root, "first", "state.db") };
  const first = createRuntime(paths);
  const second = createRuntime({ appStateDbPath: path.join(root, "second", "state.db") });
  t.after(() => {
    first.close();
    second.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const { connectionManager, appStateStore } = first.services;
  const connection = connectionManager.createConnection({ filePath: path.join(root, "example.sqlite") });
  const activeDb = connectionManager.getActiveDatabase();
  assert.equal(second.services.connectionManager.getActiveConnection(), null);
  assert.notEqual(first.app, second.app);
  first.close();
  assert.equal(activeDb.open, false);
  assert.equal(appStateStore.db.open, false);
  assert.equal(second.services.appStateStore.db.open, true);

  const reopened = createRuntime(paths);
  try {
    assert.equal(reopened.services.connectionManager.getActiveConnection().id, connection.id);
  } finally {
    reopened.close();
  }
});

test("listener binds to loopback and reports a port conflict to the caller", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-listener-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  t.after(() => {
    runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { server, port } = await listen(runtime.app, 0);
  try {
    assert.equal(server.address().address, "127.0.0.1");
    await assert.rejects(listen(runtime.app, port), { code: "EADDRINUSE" });
    assert.equal(server.listening, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
