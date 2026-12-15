const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const Database = require("better-sqlite3");

const { main } = require("../bin/sqlite-hub");
const { startMcpStdioServer } = require("../server/mcp/stdioServer");
const { McpStatusService } = require("../server/services/mcpStatusService");
const { McpToolService } = require("../server/services/mcpToolService");
const { AppStateStore } = require("../server/services/storage/appStateStore");

function isolatedCli(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-cli-errors-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateRoot = process.platform === "darwin" ? path.join(root, "Library", "Application Support") : root;
  const store = new AppStateStore(path.join(stateRoot, "sqlite-hub", "sqlite-hub-state.db"));
  const file = path.join(root, "test.sqlite");
  new Database(file).exec("CREATE TABLE sample(id INTEGER PRIMARY KEY)").close();
  store.upsertRecentConnection({ id: "local", label: "Local", path: file, lastOpenedAt: new Date().toISOString() });
  store.db.close();

  return (...args) => {
    const child = spawnSync(process.execPath, [
      "--require", require.resolve("./fixtures/mcp-isolation.cjs"), require.resolve("../bin/sqlite-hub"), ...args,
    ], {
      env: { ...process.env, SQLITE_HUB_TEST_STATE_ROOT: root, XDG_STATE_HOME: root, APPDATA: root },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 1, child.stderr);
    assert.equal(child.stdout, "");
    return child.stderr;
  };
}

test("CLI failures keep stderr machine readable in JSON mode and preserve normal usage instructions", (t) => {
  const run = isolatedCli(t);
  const stderr = run("query", "run", "SELECT 1");
  assert.match(stderr, /requires --db[\s\S]*Usage:\s+sqlite-hub query run/);
  const usage = JSON.parse(run("query", "run", "SELECT 1", "--json"));
  assert.equal(usage.error.code, "CLI_USAGE");
  assert.match(usage.error.message, /requires --db/);
  const lookup = JSON.parse(run("row", "get", "people", "1", "--db", "missing"));
  assert.equal(lookup.error.code, "NOT_FOUND");
});

test("CLI shows the failed statement and remediation without echoing the SQL batch", (t) => {
  const run = isolatedCli(t);
  const args = ["query", "run", "SELECT 'private-value'; SELECT * FROM absent_table", "--db", "local"];
  const output = run(...args, "--json");
  const { success, error } = JSON.parse(output);
  assert.equal(success, false);
  assert.equal(error.sqliteCode, "SQLITE_ERROR", output);
  assert.equal(error.diagnostics.statementIndex, 2);
  assert.equal(error.diagnostics.statementCount, 2);
  assert.ok(error.diagnostics.hint);
  const text = run(...args);
  assert.match(text, /Statement 2 of 2/);
  assert.ok(text.includes(error.diagnostics.hint));
  assert.doesNotMatch(output + text, /private-value|\bat .*\.js:\d+/);
});

test("CLI access logs omit internal exceptions and positional SQL that resembles an option", async () => {
  const entries = [];
  const failure = new Error("private-path");
  await assert.rejects(() => main(["query", "run", "--db", "local", "--", "-- private-query\nSELECT 1"], {
    appStateStore: { recordAccessLog(entry) { entries.push(entry); } },
    databaseService: { getDatabase() { throw failure; } },
  }), error => error === failure);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, "error");
  assert.doesNotMatch(JSON.stringify(entries), /private-path|private-query/);
});

test("MCP returns public diagnostics in JSON-RPC error data and redacts status and stderr", { timeout: 10000 }, async t => {
  const input = new PassThrough();
  const output = new PassThrough();
  const diagnostics = new PassThrough();
  const statusUpdates = [];
  const statusService = new McpStatusService({
    appStateStore: {
      patchMcpStatus(patch) { statusUpdates.push(patch); return patch; },
      recordAccessLog(entry) { statusUpdates.push(entry); },
    },
  });
  const toolService = new McpToolService({
    statusService,
    databaseService: {
      listDatabases() { throw new Error("private-path"); },
      listTables() { throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }); },
    },
  });
  const server = await startMcpStdioServer({ input, output, diagnostics, services: { statusService, toolService } });
  t.after(() => { input.destroy(); output.destroy(); diagnostics.destroy(); });
  let messages = "";
  let stderr = "";
  output.on("data", chunk => { messages += chunk; });
  diagnostics.on("data", chunk => { stderr += chunk; });
  for (const [id, name] of ["list_connections", "list_tables", "unknown_tool"].entries()) {
    const params = { name, arguments: { databaseId: "local", sql: "private-query" } };
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "tools/call", id, params })}\n`);
  }
  input.end();
  await server.closed;
  const replies = new Map(messages.trim().split("\n").map(line => {
    const { id, error } = JSON.parse(line);
    return [id, error];
  }));
  assert.equal(replies.get(0).code, -32603);
  assert.equal(replies.get(0).data.code, "INTERNAL_ERROR");
  assert.equal(replies.get(1).data.sqliteCode, "SQLITE_BUSY");
  assert.equal(replies.get(1).data.diagnostics.retryable, true);
  assert.ok(replies.get(1).data.diagnostics.hint);
  assert.equal(replies.get(2).code, -32601);
  assert.equal(replies.get(2).data.code, "MCP_TOOL_NOT_FOUND");
  assert.match(stderr, /SQLITE_BUSY/);
  assert.doesNotMatch(messages + stderr + JSON.stringify(statusUpdates), /private-path|private-query/);
});
