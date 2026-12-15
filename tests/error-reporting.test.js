const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");
const { AppError, ValidationError, errorMiddleware, errorResponse } = require("../server/utils/errors");

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-errors-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  const { connectionManager } = runtime.services;
  connectionManager.createConnection({ filePath: path.join(root, "sample.db") });
  const { server, url } = await listen(runtime.app, 0);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function failure(route, statusCode, code, body) {
    const response = await fetch(url + route, body === undefined ? {} : {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, statusCode);
    assert.equal(data.success, false);
    assert.equal(data.message, data.error.message);
    assert.equal(data.error.code, code);
    const { diagnostics } = data.error;
    assert.equal(diagnostics.statusCode, statusCode);
    assert.match(diagnostics.requestId, /^[0-9a-f-]{36}$/);
    assert.equal(diagnostics.requestId, response.headers.get("x-request-id"));
    return data.error;
  }
  return { root, runtime, url, failure };
}

test("HTTP parsing, unknown endpoints and invalid exports share public errors and independent references", async t => {
  const { failure } = await fixture(t);
  const a = await failure("/api/sql/execute", 400, "INVALID_JSON", '{"secret":"never-echo"');
  assert.doesNotMatch(JSON.stringify(a), /never-echo|stack|SyntaxError/);
  const b = await failure("/api/unknown", 404, "API_ROUTE_NOT_FOUND");
  assert.notEqual(a.diagnostics.requestId, b.diagnostics.requestId);
  await failure("/api/connections/open", 400, "VALIDATION_ERROR", "");
  await failure("/api/export/query", 400, "UNSUPPORTED_EXPORT_FORMAT", { sql: "SELECT 1", format: "constructor" });
});

test("SQL worker and import report the failing statement without disclosing the batch", async t => {
  const { root, failure } = await fixture(t);
  const sql = "CREATE TABLE items(id INTEGER PRIMARY KEY); INSERT INTO items VALUES(1); INSERT INTO items VALUES(1); SELECT 'never-echo'";
  const problem = await failure("/api/sql/execute", 400, "SQLITE_CONSTRAINT_PRIMARYKEY", { sql });
  assert.equal(problem.sqliteCode, "SQLITE_CONSTRAINT_PRIMARYKEY");
  assert.equal(problem.diagnostics.category, "sqlite");
  assert.equal(problem.diagnostics.statementIndex, 3);
  assert.equal(problem.diagnostics.statementCount, 4);
  assert.match(problem.diagnostics.hint, /primary key/);
  assert.doesNotMatch(JSON.stringify(problem), /never-echo|CREATE TABLE|stack/);

  const sqlFilePath = path.join(root, "dump.sql");
  fs.writeFileSync(sqlFilePath, "PRAGMA foreign_keys=OFF; BEGIN; SELECT * FROM absent; END;");
  const dump = await failure("/api/connections/import-sql", 400, "SQLITE_ERROR", { sqlFilePath });
  assert.equal(dump.diagnostics.statementIndex, 3);
  assert.equal(dump.diagnostics.statementCount, 4);
});

test("untrusted runtime errors and non-public application errors never expose their messages, fields or stack", () => {
  const secret = "never-echo";
  for (const error of [
    Object.assign(new Error(secret), { code: 127, stderr: secret, cmd: secret }),
    Object.assign(new Error(secret), { code: "private-code", path: secret }),
    new AppError(secret, 500, { expose: false, code: secret, sqliteCode: secret, warnings: [secret], details: { secret } }),
    null,
  ]) {
    const result = errorResponse(error);
    assert.equal(result.error.code, "INTERNAL_ERROR");
    assert.equal(result.error.details, null);
    assert.doesNotMatch(JSON.stringify(result), /never-echo|private-code|stack/);
  }
  const real = new ValidationError("Check the value.", { details: { maxBytes: 123 }, warnings: ["Too long"] });
  assert.deepEqual(errorResponse(real).error.details, { maxBytes: 123 });
  assert.deepEqual(errorResponse(real).warnings, ["Too long"]);
  errorMiddleware(real, {}, { headersSent: true }, error => assert.equal(error, real));
});

test("storage, lock and request errors preserve status and never include raw paths or request data", () => {
  for (const [source, code, status] of [
    [{ code: "SQLITE_LOCKED_SHAREDCACHE" }, "SQLITE_BUSY", 423],
    [{ code: "SQLITE_READONLY_DBMOVED" }, "SQLITE_READONLY", 403],
    [{ code: "SQLITE_CANTOPEN" }, "SQLITE_CANTOPEN", 400],
    [{ code: "SQLITE_IOERR_READ" }, "SQLITE_IOERR", 500],
    [{ code: "SQLITE_CORRUPT" }, "SQLITE_CORRUPT", 422],
    [{ code: "ENOENT" }, "FILE_NOT_FOUND", 404],
    [{ code: "EACCES" }, "FILE_ACCESS_DENIED", 403],
    [{ code: "ENOSPC" }, "STORAGE_FULL", 507],
    [{ type: "entity.too.large" }, "PAYLOAD_TOO_LARGE", 413],
  ]) {
    const { error } = errorResponse({ ...source, body: "private", path: "private", message: "private" });
    assert.equal(error.code, code);
    assert.equal(error.diagnostics.statusCode, status);
    assert.doesNotMatch(JSON.stringify(error), /private/);
  }
});

test("unexpected failures produce a safe diagnostic log correlated with the HTTP error", async t => {
  const { runtime, failure } = await fixture(t);
  const log = t.mock.method(console, "error", () => {});
  t.mock.method(runtime.services.connectionManager, "getActiveConnection", () => {
    throw Object.assign(new Error("secret-contents"), { code: 77, path: "/private/path" });
  });
  const error = await failure("/api/health", 500, "INTERNAL_ERROR");
  const entry = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.equal(entry.requestId, error.diagnostics.requestId);
  assert.equal(entry.code, "INTERNAL_ERROR");
  assert.doesNotMatch(JSON.stringify([entry, error]), /private|secret-contents/);
});
