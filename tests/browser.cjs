const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { chromium } = require("playwright");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

let browser;
test.before(async () => {
  browser = await chromium.launch({ headless: true });
});
test.after(() => browser?.close());

async function openEditor(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-browser-"));
  const errors = [];
  let runtime, server, page;
  t.after(async () => {
    await page?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await runtime?.close();
    fs.rmSync(root, { recursive: true, force: true });
    assert.deepEqual(errors, [], "Uncaught browser errors");
  });

  runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  runtime.services.connectionManager.createConnection({
    filePath: path.join(root, "sample.db"),
    initialize: db => db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT UNIQUE)"),
  });
  const listening = await listen(runtime.app, 0);
  server = listening.server;
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${listening.url}/#/editor`);

  const editor = page.locator('textarea[data-bind="current-query"]');
  const results = page.locator('[data-action="set-editor-tab"][data-tab="results"]');
  async function execute(sql) {
    await editor.fill(sql);
    await page.locator('[data-action="execute-query"]').click();
  }
  return { page, editor, results, execute };
}

test("the SQL editor preserves drafts and history on reload and shows committed rows in Browse", async t => {
  const { page, editor, results, execute } = await openEditor(t);
  await execute("INSERT INTO notes (title) VALUES ('Morning walk'); SELECT title FROM notes;");
  await results.click();
  await page.getByRole("cell", { name: "Morning walk", exact: true }).waitFor();
  await page.waitForURL("**/#/editor/results");

  const draft = "SELECT title FROM notes ORDER BY title;";
  await editor.fill(draft);
  await page.reload();
  assert.equal(await editor.inputValue(), draft);
  await page.locator(".query-history-sql-preview").filter({ hasText: "Morning walk" }).waitFor();
  await page.locator('nav a[data-group="data"]').click();
  await page.waitForURL("**/#/browse");
  await page.locator('[data-action="select-data-row"]').getByText("Morning walk", { exact: true }).waitFor();
  await page.locator('nav a[href="#/editor"]').click();
  assert.equal(await editor.inputValue(), draft);
});

test("Sheets keeps NULL when moving between untouched cells with the keyboard", async t => {
  const { page, execute } = await openEditor(t);
  const [response] = await Promise.all([
    page.waitForResponse("**/api/sql/execute"),
    execute("INSERT INTO notes (title) VALUES (NULL), (NULL)"),
  ]);
  assert.equal(response.status(), 200);
  await page.locator('nav a[data-group="data"]').click();
  await page.locator('nav a[href="#/sheets"]').click();

  const patches = [];
  page.on("request", request => {
    if (request.method() === "PATCH") patches.push(request.url());
  });
  const titles = page.locator('[data-sheet-cell][data-column-name="title"]');
  await titles.first().click();
  await titles.first().locator("input").press("Tab");
  await titles.nth(1).locator("input").press("Shift+Tab");
  await titles.first().locator("input").press("Enter");
  await titles.first().locator("input").waitFor({ state: "detached" });
  assert.deepEqual(patches, []);
  await page.reload();
  await titles.nth(1).waitFor();
  assert.deepEqual((await titles.allInnerTexts()).map(value => value.trim()), ["NULL", "NULL"]);
});

test("the Row Editor previews SQL NULL, literal NULL and empty text in SQL results and Browse", async t => {
  const { page, execute, results } = await openEditor(t);
  await execute("INSERT INTO notes (title) VALUES ('NULL'); SELECT id, title AS label FROM notes;");
  await results.click();
  const result = page.locator('[data-action="select-editor-row"]');
  await result.getByText("NULL", { exact: true }).click();
  const field = page.locator('[data-row-editor-column-name="title"]');
  const toggle = field.locator("[data-row-editor-null-toggle]");
  const input = field.locator("[data-row-editor-value-source]");
  const preview = page.locator('[data-form="apply-row-update-preview"]');
  const oldValue = preview.locator("tbody td").nth(1);
  const newValue = preview.locator("tbody td").nth(2);
  const apply = preview.locator('button[type="submit"]');
  const patches = [];
  page.on("request", request => {
    if (request.method() === "PATCH") patches.push(request.postDataJSON().values);
  });

  await toggle.check();
  assert.equal(await input.isDisabled(), true);
  await toggle.uncheck();
  assert.equal(await input.inputValue(), "NULL");
  await toggle.check();
  await page.locator('button[form="save-editor-row-panel-form"]').click();
  await newValue.locator('[data-value-state="null"]').waitFor();
  assert.equal(await oldValue.innerText(), "NULL");
  assert.equal(await oldValue.locator("[data-value-state]").count(), 0);
  assert.deepEqual(patches, []);
  await apply.click();
  await result.locator('[data-value-state="null"]').waitFor();
  assert.deepEqual(patches, [{ title: null }]);

  await page.locator('nav a[data-group="data"]').click();
  const row = page.locator('[data-action="select-data-row"]');
  await row.locator('[data-value-state="null"]').click();
  assert.equal(await toggle.isChecked(), true);
  await toggle.uncheck();
  await field.locator('[data-value-state="empty"]').waitFor();
  await page.locator('button[form="save-data-row-panel-form"]').click();
  await oldValue.locator('[data-value-state="null"]').waitFor();
  await newValue.locator('[data-value-state="empty"]').waitFor();
  await apply.click();
  await row.locator('[data-value-state="empty"]').waitFor();
  assert.deepEqual(patches, [{ title: null }, { title: "" }]);
  await page.reload();
  await row.locator('[data-value-state="empty"]').waitFor();
});

test("Sheets sets SQL NULL explicitly by button and keyboard, preserving literal text otherwise", async t => {
  const { page, execute } = await openEditor(t);
  await Promise.all([
    page.waitForResponse("**/api/sql/execute"),
    execute("INSERT INTO notes (title) VALUES ('')"),
  ]);
  await page.locator('nav a[data-group="data"]').click();
  await page.locator('nav a[href="#/sheets"]').click();
  const cell = page.locator('[data-sheet-cell][data-column-name="title"]');
  const input = cell.locator("input");
  const nullBadge = cell.locator('[data-value-state="null"]');
  await cell.locator('[data-value-state="empty"]').click();
  await input.fill("NULL");
  await input.press("Enter");
  await cell.getByText("NULL", { exact: true }).waitFor();
  assert.equal(await nullBadge.count(), 0);
  await cell.click();
  await cell.locator('[data-action="set-data-cell-null"]').click();
  await nullBadge.waitFor();
  await cell.click();
  await input.fill("0");
  await input.press("Enter");
  await cell.getByText("0", { exact: true }).click();
  await input.press("Alt+Shift+Enter");
  assert.equal(await input.inputValue(), "0");
  await input.press("Alt+Enter");
  await nullBadge.waitFor();
  await page.reload();
  await nullBadge.waitFor();
});

test("a failed batch shows its statement and request ID, rolls back and lets the user retry", async t => {
  const { page, editor, results, execute } = await openEditor(t);
  const insert = "INSERT INTO notes (title) VALUES ('duplicate');";
  const sql = `${insert} ${insert}`;
  const [response] = await Promise.all([page.waitForResponse("**/api/sql/execute"), execute(sql)]);
  assert.equal(response.status(), 400);
  const requestId = await response.headerValue("x-request-id");
  assert.ok(requestId);
  const alert = page.getByRole("alert").filter({ hasText: "SQLITE_CONSTRAINT_UNIQUE" });
  await alert.waitFor();
  const message = await alert.innerText();
  assert.match(message, /Statement 2 of 2/i);
  assert.match(message, /choose a unique value/i);
  assert.ok(message.includes(`Request ID ${requestId}`));
  assert.equal(await editor.inputValue(), sql);

  await execute("SELECT COUNT(*) AS remaining FROM notes;");
  await results.click();
  await page.getByRole("cell", { name: "0", exact: true }).waitFor();
  assert.equal(await alert.count(), 0);
});
