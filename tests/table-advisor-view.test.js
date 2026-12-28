const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

let tableAdvisorViewModulePromise = null;

function loadTableAdvisorViewModule() {
  if (!tableAdvisorViewModulePromise) {
    tableAdvisorViewModulePromise = import(
      pathToFileURL(path.resolve(__dirname, "../frontend/js/views/tableAdvisor.js")).href
    );
  }

  return tableAdvisorViewModulePromise;
}

async function renderAdvisor({ result, ...advisor } = {}) {
  const { renderTableAdvisorView } = await loadTableAdvisorViewModule();
  return renderTableAdvisorView({
    tableAdvisor: {
      tables: [{ name: "notes", columnCount: 2 }],
      selectedTableName: "notes",
      result: {
        tableName: "notes", scope: "schema", canAnalyze: true, analyzedAt: null,
        score: null, rowCount: null, issues: [], issueCount: 0,
        ...result,
      },
      ...advisor,
    },
  }).main;
}

test("schema checks show no data metrics and keep the last data analysis separate", async () => {
  const initial = await renderAdvisor();
  assert.match(initial, /data-advisor-scope="schema"[^>]*>\s*<span[^>]*>Schema only</);
  assert.match(initial, /No schema issues found/);
  assert.match(initial, /data-action="refresh-view"[^>]*>[\s\S]*?Refresh schema/);
  assert.match(initial, /data-action="analyze-table-data"[^>]*>Analyze data</);
  assert.match(initial, /class="standard-checkbox">\s*<input type="checkbox" data-bind="advisor-sample"/);
  assert.doesNotMatch(initial, /data-bind="advisor-sample"[^>]*(checked|disabled)|data-action="analyze-table-data"[^>]*disabled/);
  assert.doesNotMatch(initial, /data-advisor-last-analysis|data-advisor-progress|data-advisor-rows|data-advisor-score/);

  const analyzedAt = "2026-03-15T10:42:00.000Z";
  const refreshed = await renderAdvisor({ lastAnalysis: { scope: "sample", analyzedAt } });
  assert.match(refreshed, /data-advisor-scope="schema"/);
  assert.match(refreshed, /data-advisor-last-analysis>\s*Last data analysis · Sample/);
  assert.ok(refreshed.includes(`<time datetime="${analyzedAt}">`));
  assert.doesNotMatch(refreshed, /data-advisor-rows|data-advisor-score/);
});

test("protected tables cannot start a scan or select a sample", async () => {
  const html = await renderAdvisor({ result: { canAnalyze: false } });
  assert.match(html, /unavailable for this protected table/);
  assert.match(html, /data-bind="advisor-sample"[^>]*disabled/);
  assert.match(html, /data-action="analyze-table-data"[^>]*disabled/);
});

test("sample results label the actual sample size and do not claim a whole-table score", async () => {
  const html = await renderAdvisor({
    sample: true,
    result: { scope: "sample", rowCount: 73, analyzedAt: "2026-03-15T10:42:00.000Z" },
  });
  assert.match(html, /data-advisor-scope="sample"/);
  assert.match(html, /data-bind="advisor-sample"[^>]*checked/);
  assert.match(html, /first 1,000 rows/);
  assert.match(html, /data-advisor-rows>[\s\S]*?Sample rows[\s\S]*?>\s*73\s*</);
  assert.match(html, /may miss issues in other rows/);
  assert.match(html, /No issues found in this sample/);
  assert.doesNotMatch(html, /data-advisor-score|No table advisor issues found for this table/);
});

test("full analysis explains the score and separates issue severity from the risk of a change", async () => {
  const html = await renderAdvisor({ result: {
    scope: "full", rowCount: 12, score: 98, issueCount: 1,
    issues: [{
      category: "constraints", severity: "info", risk: "high", title: "status has enum-like values",
      recommendation: "Consider a CHECK constraint in the next schema rebuild.",
    }],
  } });
  const score = html.match(/data-advisor-score>([\s\S]*?)<\/p>/)?.[1] ?? "";
  assert.match(score, /Table health score[\s\S]*?>98<[\s\S]*?\b100\b/);
  assert.match(score, /\b20\D+critical/i);
  assert.match(score, /\b8\D+warning/i);
  assert.match(score, /\b2\D+info/i);
  assert.match(score, /minimum\D+0\b/i);
  const [finding, recommendation] = html.split("<article")[1].split("Recommendation");
  assert.match(finding, /Issue severity: Info[\s\S]*status has enum-like values/);
  assert.doesNotMatch(finding, /\brisk\b/i);
  assert.match(recommendation, /Change risk: High/);
});

test("column progress begins indeterminate and reports only completed columns", async () => {
  const { renderAdvisorProgress } = await loadTableAdvisorViewModule();
  assert.equal(renderAdvisorProgress({ running: false }), "");
  const start = await renderAdvisor({ running: true });
  assert.match(start, /data-advisor-controls[\s\S]*data-action="cancel-table-analysis"[^>]*>Cancel<[\s\S]*data-advisor-progress/);
  assert.match(start, /data-action="analyze-table-data"[^>]*disabled/);
  assert.match(start, /data-bind="advisor-sample"[^>]*disabled/);
  assert.match(start, /<progress\b/);
  assert.doesNotMatch(start, /<progress\b[^>]*value=/);
  const progress = completed => renderAdvisorProgress({
    running: true, sample: true, progress: { completed, total: 2, columnName: "id <A>" },
  });
  assert.match(progress(0), /0 of 2 columns[\s\S]*First column/);
  assert.match(progress(1), /role="status"[\s\S]*Analyzing sample[\s\S]*1 of 2 columns[\s\S]*Last completed/);
  assert.match(progress(1), /id &lt;A&gt;[\s\S]*<progress[^>]*value="1" max="2"/);
});

test("a running, cancelled or failed scan keeps previous findings and SQL actions available", async () => {
  const result = {
    scope: "full", rowCount: 1001, score: 0, analyzedAt: "2026-03-15T10:42:00.000Z", issueCount: 1,
    issues: [{ category: "schema", title: "Missing key", id: "key", sql: "SELECT 1;", fixAvailable: true }],
  };
  const running = await renderAdvisor({ result, running: true, sample: true });
  const cancelled = await renderAdvisor({ result, cancelled: true });
  const failed = await renderAdvisor({ result, analysisError: { message: "Failed <scan>" } });
  assert.match(running, /Analyzing sample/);
  assert.match(cancelled, /data-advisor-cancelled>Analysis cancelled/);
  assert.match(failed, /role="alert"[\s\S]*Failed &lt;scan&gt;/);
  for (const html of [running, cancelled, failed]) {
    assert.match(html, /data-advisor-scope="full"/);
    assert.match(html, /Table health score<[\s\S]*?>0<\/div>/);
    assert.match(html, /data-advisor-rows>[\s\S]*?Rows analyzed[\s\S]*?1,001/);
    assert.match(html, /Missing key[\s\S]*copy-table-advisor-sql[\s\S]*insert-table-advisor-sql/);
  }
  for (const html of [cancelled, failed]) {
    assert.doesNotMatch(html, /data-advisor-progress|cancel-table-analysis|data-action="analyze-table-data"[^>]*disabled/);
  }
});

test("table advisor view renders table list, score, grouped issues, and copy SQL", async () => {
  const { renderTableAdvisorView } = await loadTableAdvisorViewModule();
  const rendered = renderTableAdvisorView({
    tableAdvisor: {
      tables: [
        { name: "users", columnCount: 3 },
        { name: "posts", columnCount: 5 },
      ],
      selectedTableName: "users",
      loading: false,
      analysisLoading: false,
      error: null,
      analysisError: null,
      result: {
        tableName: "users",
        score: 84,
        issueCount: 1,
        rowCount: 12,
        analyzedAt: "2026-06-28T10:00:00.000Z",
        issues: [
          {
            id: "constraints:email:missing-unique-index",
            severity: "warning",
            category: "constraints",
            title: "email looks unique but is not enforced",
            explanation: "No unique index exists.",
            evidence: "12 distinct values across 12 rows.",
            recommendation: "Add a UNIQUE index after review.",
            sql: 'CREATE UNIQUE INDEX IF NOT EXISTS "idx_users_email_unique" ON "users"("email");',
            fixAvailable: true,
            queryOrigin: "Generated by Advisor",
            affectedObjects: {
              tables: ["users"],
              columns: ["email"],
              indexes: ["idx_users_email_unique"],
            },
            warnings: ["This query changes the database schema."],
            backupRecommended: true,
            destructive: false,
            risk: "medium",
          },
        ],
      },
    },
  });

  assert.match(rendered.main, /Table Advisor/);
  assert.match(rendered.main, /href="#\/table-advisor\/users"/);
  assert.match(rendered.main, /href="#\/table-advisor\/posts"/);
  assert.match(rendered.main, /Table health score/);
  assert.match(rendered.main, />84<\/div>/);
  assert.match(rendered.main, /Constraints/);
  assert.match(rendered.main, /email looks unique but is not enforced/);
  assert.match(rendered.main, /data-action="copy-table-advisor-sql"/);
  assert.match(rendered.main, /data-action="insert-table-advisor-sql"/);
  assert.match(rendered.main, /Show SQL/);
  assert.match(rendered.main, /Generated by Advisor/);
  assert.match(rendered.main, /Possible impact/);
  assert.doesNotMatch(rendered.main, /Affected database objects/);
  assert.doesNotMatch(rendered.main, /Column: email/);
  assert.doesNotMatch(rendered.main, /title="constraints:email:missing-unique-index"/);
  assert.match(rendered.main, /idx_users_email_unique/);
});

test("table advisor view explains unavailable fixes instead of rendering editor actions", async () => {
  const { renderTableAdvisorView } = await loadTableAdvisorViewModule();
  const rendered = renderTableAdvisorView({
    tableAdvisor: {
      tables: [{ name: "events", columnCount: 1 }],
      selectedTableName: "events",
      loading: false,
      analysisLoading: false,
      error: null,
      analysisError: null,
      result: {
        tableName: "events",
        score: 80,
        issueCount: 1,
        issues: [
          {
            id: "schema:missing-primary-key",
            severity: "critical",
            category: "schema",
            title: "Table has no primary key",
            explanation: "Rows are not uniquely identifiable.",
            evidence: "No primary key columns.",
            recommendation: "Choose a key.",
            fixAvailable: false,
            fixUnavailableReason: "The Advisor must not invent key values.",
            affectedObjects: { tables: ["events"], columns: [], indexes: [] },
            warnings: [],
            risk: "high",
          },
        ],
      },
    },
  });

  assert.match(rendered.main, /No automatic SQL fix/);
  assert.match(rendered.main, /must not invent key values/);
  assert.doesNotMatch(rendered.main, /data-action="insert-table-advisor-sql"/);
});
