const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { AppStateStore } = require("../server/services/storage/appStateStore");

const early = "2026-06-25T09:00:00.000Z";
const middle = "2026-06-25T09:01:00.000Z";
const late = "2026-06-25T09:02:00.000Z";
const ids = page => page.items.map(item => item.id);

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-activity-"));
  const store = new AppStateStore(path.join(directory, "state.db"));
  t.after(() => {
    store.db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const query = overrides => store.recordQueryExecution({
    databaseKey: "one", rawSql: "SELECT 1", executedAt: middle, status: "success", ...overrides,
  });
  const access = overrides => store.recordAccessLog({
    databaseKey: "one", action: "api.database.info", startedAt: middle, source: "api", ...overrides,
  });
  return { store, query, access };
}

test("static pages preserve time and descending text IDs across both activity sources", t => {
  const { store, query, access } = fixture(t);
  for (let i = 0; i < 10; i++) {
    query();
    access();
  }
  query({ executedAt: early });
  access({ startedAt: late });
  const tied = [9, 8, 7, 6, 5, 4, 3, 2, 10, 1];
  const expected = ["access:11", ...tied.map(id => `query:${id}`), ...tied.map(id => `access:${id}`), "query:11"];
  for (let offset = 0; offset <= 25; offset += 5) {
    const page = store.listActivityLogs({ limit: 5, offset });
    assert.deepEqual([page.limit, page.offset, page.total, page.hasMore], [5, offset, 22, offset < 20]);
    assert.deepEqual(ids(page), expected.slice(offset, offset + 5));
  }
});

test("legacy timestamps sort by instant, with invalid text at the Unix epoch", t => {
  const { store, query, access } = fixture(t);
  query({ executedAt: "2026-06-25T10:00:00+01:00" });
  access({ startedAt: "2026-06-25T09:00:00Z" });
  query({ executedAt: "2026-06-25" });
  access({ startedAt: "not a timestamp" });
  query({ executedAt: "1969-12-31T23:59:59Z" });
  access({ startedAt: middle });
  assert.deepEqual(ids(store.listActivityLogs()), ["access:3", "query:1", "access:1", "query:2", "access:2", "query:3"]);
  assert.equal(store.listActivityLogs({ databaseKey: "one", limit: 1 }).items[0].occurredAt, middle);
});

test("filters apply before counting and paging, including searches in errors and metadata", t => {
  const { store, query, access } = fixture(t);
  query({ executedBy: "api", rawSql: "DROP TABLE draft", status: "error", errorMessage: "Conflict" });
  query({ executedBy: "cli", executedAt: early });
  access({ status: "error", metadata: { reason: "Conflict" } });
  access({ status: "error", startedAt: late, errorMessage: "Conflict" });
  access({ status: "success", targetName: "Conflict" });
  access({ status: "error", source: "cli", targetName: "Conflict" });
  access({ status: "error", targetName: "Other" });
  const filters = { actor: "api", status: "error", search: "CONFLICT", from: middle, to: middle, limit: 1 };
  for (const [offset, expected] of [["query:1"], ["access:1"], []].entries()) {
    const page = store.listActivityLogs({ ...filters, offset });
    assert.equal(page.total, 2);
    assert.equal(page.hasMore, offset === 0);
    assert.deepEqual(ids(page), expected);
  }
  const list = options => ids(store.listActivityLogs(options));
  assert.deepEqual(list({ kind: "query", actor: "cli" }), ["query:2"]);
  assert.deepEqual(list({ kind: "access", actor: "cli" }), ["access:4"]);
  assert.deepEqual(list({ queryType: "select" }), ["query:2"]);
  assert.deepEqual(list({ destructive: "yes" }), ["query:1"]);
  assert.deepEqual(list({ destructive: "no" }), ["query:2"]);
  assert.deepEqual(list({ from: middle, kind: "query" }), ["query:1"]);
});

test("database scope includes global MCP events, but not other databases or unscoped API calls", t => {
  const { store, query, access } = fixture(t);
  assert.deepEqual(store.listActivityLogs({ databaseKey: "one", limit: 1 }).items, []);
  query({ executedAt: early });
  query({ databaseKey: "two", executedAt: late });
  access({ databaseKey: null, source: "mcp", action: "mcp.request.error", status: "error" });
  access({ databaseKey: "two", source: "mcp", startedAt: early });
  access({ databaseKey: null, startedAt: late });
  const first = store.listActivityLogs({ databaseKey: "one" });
  assert.deepEqual(ids(first), ["access:1", "query:1"]);
  assert.equal(first.total, 2);
  assert.deepEqual(ids(store.listActivityLogs({ databaseKey: "two" })), ["query:2", "access:1", "access:2"]);
  assert.equal(store.listActivityLogs().total, 5);
  const queries = t.mock.method(store, "decorateQueryRunLogRow");
  const accesses = t.mock.method(store, "decorateAccessLogForActivity");
  assert.equal(store.listActivityLogs({ databaseKey: "one", limit: 1 }).items[0].occurredAt, middle);
  assert.equal(store.listActivityLogs({ databaseKey: "two", limit: 1 }).items[0].occurredAt, late);
  assert.equal(queries.mock.callCount(), 1);
  assert.equal(accesses.mock.callCount(), 1);
});

test("only returned rows are decorated, even on deep or empty pages", t => {
  const { store, query, access } = fixture(t);
  for (let i = 0; i < 50; i++) {
    query();
    access();
  }
  const queries = t.mock.method(store, "decorateQueryRunLogRow");
  const accesses = t.mock.method(store, "decorateAccessLogForActivity");
  const page = store.listActivityLogs({ offset: 49, limit: 2 });
  assert.deepEqual(ids(page), ["query:1", "access:9"]);
  assert.equal(page.total, 100);
  assert.deepEqual(store.listActivityLogs({ offset: 100, limit: 2 }).items, []);
  assert.equal(queries.mock.callCount(), 1);
  assert.equal(accesses.mock.callCount(), 1);
});
