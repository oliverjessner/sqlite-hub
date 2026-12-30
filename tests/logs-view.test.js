const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

let logsViewModulePromise = null;

function loadLogsViewModule() {
  if (!logsViewModulePromise) {
    logsViewModulePromise = import(
      pathToFileURL(path.resolve(__dirname, "../frontend/js/views/logs.js")).href
    );
  }

  return logsViewModulePromise;
}

test("logs view renders top-right route content with useful filters", async () => {
  const { renderLogsView } = await loadLogsViewModule();
  const rendered = renderLogsView({
    logs: {
      loading: false,
      error: null,
      total: 1,
      hasMore: false,
      filters: {
        kind: "all",
        actor: "cli",
        status: "all",
        queryType: "all",
        destructive: "all",
        searchInput: "companies",
      },
      metadata: {
        activeDatabase: {
          label: "Database One",
        },
      },
      items: [
        {
          id: "query:1",
          kind: "query",
          source: "query_history",
          action: "query.execute",
          databaseKey: "db-one",
          targetType: "query",
          targetName: "Company List",
          status: "success",
          occurredAt: "2026-06-25T09:00:00.000Z",
          durationMs: 5,
          executedBy: "cli",
          queryType: "select",
          destructive: false,
          rowCount: 2,
          affectedRows: 0,
          rawSql: "SELECT * FROM companies",
          preview: "SELECT * FROM companies",
          metadata: {},
        },
      ],
    },
  });

  assert.doesNotMatch(rendered.main, /System \/\/ Query and access history/);
  assert.doesNotMatch(rendered.main, /Query history plus CLI\/API access log/);
  assert.match(rendered.main, /data-logs-view/);
  assert.match(rendered.main, /data-logs-active-database-id=""/);
  assert.match(rendered.main, /data-logs-table/);
  assert.match(rendered.main, /data-logs-table-scroll/);
  assert.match(rendered.main, /shell-section flex min-h-0 flex-1 flex-col overflow-hidden/);
  assert.match(rendered.main, /custom-scrollbar min-h-0 flex-1 overflow-auto/);
  assert.match(rendered.main, /data-logs-meta="visible"/);
  assert.match(rendered.main, /data-form="logs-search"/);
  assert.match(rendered.main, /data-bind="logs-search"/);
  assert.match(rendered.main, /<h1>Logs<\/h1>/);
  assert.match(rendered.main, /data-logs-meta="matched" title="1">1<\/span> event\b/);
  assert.match(rendered.main, /data-logs-meta="scope" title="Database One"/);
  assert.match(rendered.main, /data-bind="log-filter" data-field="range"/);
  assert.match(rendered.main, /data-bind="log-filter" data-field="status"/);
  assert.match(rendered.main, /aria-expanded="false" aria-controls="extra-log-filters"/);
  assert.match(rendered.main, /id="extra-log-filters" hidden/);
  assert.match(rendered.main, /data-field="kind"/);
  assert.match(rendered.main, /data-field="actor"[\s\S]*value="cli" selected>CLI/);
  assert.match(rendered.main, /value="mcp"\s*>MCP/);
  assert.match(rendered.main, /data-active-log-filters>Executed by: CLI/);
  assert.match(rendered.main, /data-action="reset-log-filters"/);
  assert.match(rendered.main, /data-bind="group-log-errors"\s*>/);
  assert.match(rendered.main, /<th scope="col">Executed by<\/th>/);
  assert.match(rendered.main, /data-field="queryType"/);
  assert.doesNotMatch(rendered.main, /data-field="destructive"/);
  assert.doesNotMatch(rendered.main, /data-field="databaseScope"/);
  assert.doesNotMatch(rendered.main, /All DBs/);
  assert.match(rendered.main, /query-history-badge-row query-history-badge-row--compact logs-detail-badge-row/);
  assert.doesNotMatch(rendered.main, /status-badge[^<]*>query</i);
  assert.doesNotMatch(rendered.main, /status-badge[^<]*>cli</i);
  assert.doesNotMatch(rendered.main, /status-badge[^<]*>success</i);
  assert.match(rendered.main, /text-primary-container">\s*cli\s*<\/td>/i);
  assert.match(rendered.main, /Company List/);
  assert.match(rendered.main, /SELECT \* FROM companies/);
  assert.equal(rendered.panel, "");
});

test("log groups keep snapshot order, escape the summary and reveal every request", async () => {
  const { renderLogTable } = await loadLogsViewModule();
  const error = {
    kind: "access", source: "mcp", status: "error", action: "mcp.request.error",
    errorMessage: "Unsupported <method>", targetName: "server/<discover>",
  };
  const items = [
    { ...error, id: "access:3", occurredAt: "2026-07-14T14:34:12Z", metadata: { requestId: 3 } },
    { id: "access:2", status: "success", action: "notes.view" },
    { ...error, id: "access:1", occurredAt: "2026-07-14T14:21:09Z", metadata: { requestId: 1 }, durationMs: 42 },
  ];
  assert.doesNotMatch(renderLogTable({ items }), /toggle-log-group/);
  const grouped = renderLogTable({ items, groupErrors: true });
  assert.match(grouped, /data-group-id="access:3"\s+aria-expanded="false"/);
  assert.match(grouped, /2 events[\s\S]*Unsupported &lt;method&gt;[\s\S]*server\/&lt;discover&gt;[\s\S]*notes.view/);
  assert.doesNotMatch(grouped, /<method>|<discover>|Request \d/);
  const times = new Intl.DateTimeFormat("en-GB", { dateStyle: "short", timeStyle: "medium" });
  assert.ok(grouped.includes(times.formatRange(Date.parse(items[2].occurredAt), Date.parse(items[0].occurredAt))));
  const open = renderLogTable({ items, groupErrors: true, expandedGroups: new Set(["access:3"]) });
  assert.match(open, /aria-expanded="true"[\s\S]*Request 3[\s\S]*Request 1[\s\S]*notes.view/);
  assert.equal(open.match(/Request \d/g).length, 2);
});

test("grouping keeps distinct errors, successes and missing error messages separate", async () => {
  const { renderLogTable } = await loadLogsViewModule();
  const error = {
    id: "query:1", kind: "query", databaseKey: "one", source: "query_history",
    executedBy: "cli", action: "query.execute", rawSql: "SELECT * FROM books",
    status: "error", errorMessage: "Database is locked",
  };
  for (const change of [
    { databaseKey: "two" }, { executedBy: "user" }, { source: "api" }, { targetName: "books" },
    { action: "query.cancel" }, { rawSql: "SELECT * FROM users" }, { errorMessage: "Timeout" },
    { metadata: { method: "tools/call" } }, { metadata: { path: "/other" } },
  ]) {
    const items = [error, { ...error, ...change, id: "query:2" }];
    assert.doesNotMatch(renderLogTable({ items, groupErrors: true }), /toggle-log-group/);
  }
  for (const change of [{ status: "success" }, { errorMessage: null }]) {
    const items = [1, 2].map(id => ({ ...error, ...change, id: String(id) }));
    assert.doesNotMatch(renderLogTable({ items, groupErrors: true }), /toggle-log-group/);
  }
  const items = [error, { ...error, id: "query:2" }];
  assert.match(renderLogTable({ items, groupErrors: true }), /Time unavailable/);
});
