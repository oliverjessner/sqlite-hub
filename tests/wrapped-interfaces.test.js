const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const { createApp } = require("../server/bootstrap/createApp");
const { listen } = require("../server/bootstrap/listen");
const { McpToolService } = require("../server/services/mcpToolService");
const { DatabaseDiscoveryService } = require("../server/services/sqlite/databaseDiscoveryService");
const { wrappedFixture, secret } = require("./fixtures/wrapped.cjs");

const cli = ["--require", require.resolve("./fixtures/wrapped-isolation.cjs"), require.resolve("../bin/sqlite-hub")];
const get = "get_sqlite_wrapped";
const cancel = "cancel_sqlite_wrapped";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "wrapped-interfaces-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const data = wrappedFixture(root);
  return {
    ...data,
    run(...args) {
      const child = spawnSync(process.execPath, [...cli, ...args], {
        cwd: data.home, env: data.env, encoding: "utf8", timeout: 10000,
      });
      assert.ifError(child.error);
      assert.doesNotMatch(child.stdout + child.stderr, new RegExp(secret + "|\\x1b|\\.js:\\d+"));
      return child;
    },
  };
}

async function connect(env) {
  const client = new Client({ name: "wrapped-test", version: "1.0.0" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [...cli, "mcp"], env, stderr: "pipe" });
  let diagnostics = "";
  transport.stderr.on("data", chunk => { diagnostics += chunk; });
  await client.connect(transport);
  const { tools } = await client.listTools();
  for (const name of [get, cancel]) {
    const tool = tools.find(item => item.name === name);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(Object.keys(tool.inputSchema.properties), ["scanId"]);
  }
  return {
    async call(args = {}, name = get) {
      const result = await client.callTool({ name, arguments: args });
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
      assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
      return result.structuredContent;
    },
    async close() {
      await client.close();
      assert.doesNotMatch(diagnostics, new RegExp(secret));
    },
  };
}

test("the private HTTP scan, standalone CLI and official MCP STDIO client agree exactly", { timeout: 20000 }, async t => {
  const { options, files, home, run, env, expected } = fixture(t);
  const connectionManager = { listRecentConnections: () => [{ id: secret, path: files[0] }] };
  const discovery = new DatabaseDiscoveryService({ ...options, connectionManager });
  const app = createApp({ connectionManager, databaseDiscoveryService: discovery, appStateStore: { logoDirectory: path.join(home, "logos") } });
  const { server, url } = await listen(app, 0);
  try {
    const route = url + "/api/connections/discovery/scan";
    const started = await fetch(route, { method: "POST" });
    assert.equal(started.status, 202);
    const { data: { id } } = await started.json();
    await discovery.waitForScan(id);
    const { data } = await (await fetch(route + "/" + id + "?offset=0&limit=1")).json();
    assert.equal(data.progress.alreadyConnectedCount, 1);
    assert.equal(data.resultCount, 1);
    assert.deepEqual(data.wrapped, expected);

    for (const command of ["wrapped", "scan"]) {
      const { status, stdout, stderr } = run(command, "--json");
      assert.equal(status, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), expected);
    }
    assert.equal(fs.existsSync(path.join(home, "registry.db")), false);

    const client = await connect(env);
    try {
      await assert.rejects(() => client.call({ scanId: id }), /not found or has expired/);
      assert.deepEqual(await client.call(), expected);
      assert.deepEqual(await client.call({}, "list_connections"), { items: [] });
    } finally {
      await client.close();
    }
  } finally {
    discovery.dispose();
    await new Promise(resolve => server.close(resolve));
  }
});

test("CLI selection replaces defaults, validates every directory and keeps errors on stderr", t => {
  const { run, files, home, expected } = fixture(t);
  const other = path.join(home, "other");
  fs.mkdirSync(other);
  fs.copyFileSync(files[0], path.join(other, secret));
  const selected = run("scan", "--directory", "./other", "--json", "--directory=./other");
  assert.equal(selected.status, 0, selected.stderr);
  assert.deepEqual(JSON.parse(selected.stdout), {
    ...expected, profile: "custom", databaseCount: 1, totalSizeBytes: 8192, largestDatabaseBytes: 8192, scannedFileCount: 1,
  });
  fs.mkdirSync(path.join(home, "second"));
  fs.copyFileSync(files[1], path.join(home, "second", "app.sqlite"));
  const repeated = run("wrapped", "--directory", "./other", "--directory", "./second", "--json");
  assert.deepEqual(JSON.parse(repeated.stdout), { ...expected, profile: "custom", scannedFileCount: 2 });
  assert.match(run("wrapped").stdout, /SQLite files: 2 · Without extension: 1/);
  assert.match(run("wrapped", "--help").stdout, /--directory/);
  assert.match(run("scan", "--help").stdout, /sqlite-hub wrapped/);
  for (const args of [
    ["--directory"], ["--directory="], ["--directory", "   "], ["--directory", secret],
    ["--directory", "./other "], ["--directory", files[1]], ["--directory", "./other", "--directory", secret],
    Array(9).fill("--directory=./other"), ["--" + secret], [secret],
  ]) {
    const child = run("wrapped", "--json", ...args);
    assert.equal(child.status, 1);
    assert.equal(child.stdout, "");
    assert.equal(JSON.parse(child.stderr).error.code, "CLI_USAGE");
  }
  assert.equal(JSON.parse(run("scan", "--directory", "--json").stderr).error.code, "CLI_USAGE");
  assert.equal(fs.existsSync(path.join(home, "registry.db")), false);
});

test("SIGINT drains a CLI scan and exits 130 without partial JSON", { timeout: 10000 }, async t => {
  const { home, env } = fixture(t);
  fs.writeFileSync(path.join(home, "hold"), "");
  const child = spawn(process.execPath, [...cli, "wrapped", "--json"], { env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const closed = once(child, "close");
  await once(child, "message");
  if (process.platform !== "win32") child.kill("SIGINT");
  assert.deepEqual(await closed, [130, null]);
  assert.equal(stdout, "");
  assert.equal(JSON.parse(stderr).error.code, "SCAN_INTERRUPTED");
  assert.doesNotMatch(stderr, new RegExp(secret));
});

test("MCP explicit start, safe progress, polling, cancellation, argument rejection and shutdown", { timeout: 20000 }, async t => {
  const { home, env, expected } = fixture(t);
  const hold = path.join(home, "hold");
  const started = path.join(home, "started");
  fs.writeFileSync(hold, "");
  const client = await connect(env);
  try {
    for (const args of [{ databaseId: secret }, { directory: secret }, { sql: secret }, { output: secret },
      { scanId: secret }, { scanId: null }, { scanId: "" }, { scanId: randomUUID() }]) {
      await assert.rejects(() => client.call(args), error => {
        assert.doesNotMatch(error.message + JSON.stringify(error.data), new RegExp(secret));
        return /scanId|expired/.test(error.message);
      });
    }
    await assert.rejects(() => client.call({}, cancel), /scanId/);
    assert.equal(fs.existsSync(started), false);

    const running = await client.call();
    assert.equal(fs.existsSync(started), true);
    assert.deepEqual(running, {
      status: "running", scanId: running.scanId, retryAfterMs: 1000, databaseCount: 0,
      scannedFileCount: 1, inaccessibleCount: 0,
    });
    assert.deepEqual(await client.call(), running);
    const first = { scanId: running.scanId };
    assert.deepEqual(await client.call(first), running);
    assert.deepEqual(await client.call(first, cancel), { status: "cancelled" });
    assert.deepEqual(await client.call(first), { status: "cancelled" });
    await assert.rejects(() => client.call(first, cancel), /already stopped/);

    const next = await client.call();
    assert.notEqual(next.scanId, first.scanId);
    fs.unlinkSync(hold);
    await delay(next.retryAfterMs);
    assert.deepEqual(await client.call({ scanId: next.scanId }), expected);

    fs.writeFileSync(hold, "");
    assert.equal((await client.call()).status, "running");
  } finally {
    await client.close();
  }
});

test("MCP isolates jobs per server, bounds retained sessions and expires IDs without rescanning", async t => {
  const { options, expected } = fixture(t);
  const a = new McpToolService({ wrappedOptions: options });
  const b = new McpToolService({ wrappedOptions: options });
  const service = a.wrappedJobs.discovery;
  t.after(() => { a.dispose(); b.dispose(); });
  assert.deepEqual(await a.callTool(get), expected);
  const [id] = service.sessions.keys();
  await assert.rejects(() => b.callTool(get, { scanId: id }), /expired/);
  await assert.rejects(() => b.callTool(cancel, { scanId: id }), /expired/);
  assert.equal(b.wrappedJobs.discovery.sessions.size, 0);
  for (let i = 0; i < 3; i++) await a.callTool(get);
  assert.equal(service.sessions.size, 3);
  await assert.rejects(() => a.callTool(get, { scanId: id }), /expired/);
  const [expired] = service.sessions.keys();
  service.getSession(expired).expiresAt = Date.now() - 1;
  await assert.rejects(() => a.callTool(get, { scanId: expired }), /expired/);
  assert.equal(service.sessions.size, 2);
  service.runScan = async () => { throw new Error(secret); };
  assert.deepEqual(await a.callTool(get), { status: "failed" });
  a.dispose();
  assert.equal(service.sessions.size, 0);
});
