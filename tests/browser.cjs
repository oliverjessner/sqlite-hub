const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");
const { ParquetReader } = require("parquetjs-lite");
const { chromium } = require("playwright");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

let browser;
test.before(async () => {
  browser = await chromium.launch({ headless: true });
});
test.after(() => browser?.close());

async function createBrowserSession(t, { withSecondConnection = false, sampleFile = "sample.db", hasTouch = false } = {}) {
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
  // Never allow any browser test, including direct route tests, to scan user folders.
  runtime.services.databaseDiscoveryService.scanLocations = {
    fixture: { label: "App folders", absolutePath: path.join(root, "apps") },
    extra: { label: "Extra folders", absolutePath: path.join(root, "extra"), optional: true },
  };
  const { connectionManager, queryWorker } = runtime.services;
  const sample = sampleFile && connectionManager.createConnection({
    filePath: path.join(root, sampleFile),
    initialize: db => db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT UNIQUE)"),
  });
  const other = withSecondConnection && connectionManager.createConnection({
    filePath: path.join(root, "other.db"),
    makeActive: false,
    initialize: db => db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO notes VALUES (1, 'Other database')"),
  });
  const listening = await listen(runtime.app, 0);
  server = listening.server;
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, hasTouch });
  page.on("pageerror", error => errors.push(error.message));
  async function changePort() {
    const previous = server;
    const next = await listen(runtime.app, 0);
    server = next.server;
    await new Promise(resolve => previous.close(resolve));
    return next.url;
  }
  return {
    page, url: listening.url, sample, other, connectionManager, queryWorker,
    root, services: runtime.services, changePort,
  };
}

test("Load More keeps a log snapshot until the filters are applied again", async t => {
  const { page, url, sample, services } = await createBrowserSession(t);
  const time = Date.now() - 300_000;
  const record = (targetName, at = time) => services.appStateStore.recordAccessLog({
    databaseKey: sample.id, source: "user", action: "notes.view", targetName,
    status: "success", startedAt: new Date(at).toISOString(),
  });
  const names = Array.from({ length: 85 }, (_, i) => `Note ${i + 1}`);
  for (const name of names) record(name);

  async function requestLogs(selector, option) {
    const control = page.locator(selector);
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === "/api/logs"),
      option ? control.selectOption(option) : control.click(),
    ]);
    assert.equal(response.status(), 200);
    const params = new URL(response.url()).searchParams;
    assert.equal(params.get("connectionId"), sample.id);
    assert.equal(params.get("range"), "1h");
    return { params, metadata: (await response.json()).metadata };
  }
  await page.goto(url + "/#/logs");
  const more = '[data-action="load-more-logs"]';
  await page.locator(more).waitFor();
  const first = await requestLogs('select[data-field="range"]', "1h");
  assert.ok(first.metadata.snapshot && first.metadata.from && first.metadata.to);
  assert.equal(first.params.has("snapshot"), false);
  await page.locator('[data-logs-meta="visible"][title="80"]').waitFor();

  // The new entry sorts first and is inside the original time window.
  record("New arrival", time + 60_000);
  const next = await requestLogs(more);
  for (const key of ["snapshot", "from", "to"]) assert.equal(next.params.get(key), first.metadata[key]);
  assert.equal(next.params.get("offset"), "80");
  await page.locator('[data-logs-meta="visible"][title="85"]').waitFor();
  assert.equal(await page.locator('[data-logs-meta="matched"]').innerText(), "85");
  const targets = page.locator("[data-logs-table] tbody td:nth-child(5)");
  assert.deepEqual((await targets.allTextContents()).map(text => text.trim()).sort(), names.sort());
  assert.equal(await page.locator(more).count(), 0);

  const fresh = await requestLogs('[data-form="logs-search"] button[type="submit"]');
  for (const key of ["snapshot", "from", "to"]) assert.equal(fresh.params.has(key), false);
  assert.equal(fresh.params.get("offset"), "0");
  await page.locator('[data-logs-meta="matched"][title="86"]').waitFor();
  assert.equal((await targets.first().textContent()).trim(), "New arrival");

  // Removing query history cascades to query runs and shifts the offset.
  const historyId = services.appStateStore.recordQueryExecution({
    databaseKey: sample.id, rawSql: "SELECT 42", status: "success",
    executedAt: new Date(time + 90_000).toISOString(),
  });
  await requestLogs('[data-form="logs-search"] button[type="submit"]');
  await page.locator('[data-logs-meta="matched"][title="87"]').waitFor();
  services.appStateStore.deleteQueryHistoryItem(historyId, sample.id);
  await requestLogs(more);
  await page.locator('[data-logs-meta="matched"][title="86"]').waitFor();
  assert.equal(await targets.count(), 80);
  assert.equal((await targets.first().textContent()).trim(), "New arrival");
  await requestLogs(more);
  await page.locator('[data-logs-meta="visible"][title="86"]').waitFor();
  assert.deepEqual((await targets.allTextContents()).map(text => text.trim()).sort(), [...names, "New arrival"].sort());
});

test("Logs keep active filters visible and group repeated errors locally across pages", async t => {
  const { page, url, sample, services } = await createBrowserSession(t);
  const store = services.appStateStore;
  const time = Date.now() - 300_000;
  for (let requestId = 1; requestId <= 82; requestId++) {
    store.recordAccessLog({
      databaseKey: sample.id, source: "mcp", action: "mcp.request.error", targetName: "notes",
      status: "error", errorMessage: "Database is locked", startedAt: new Date(time + requestId * 1000).toISOString(),
      metadata: { method: "tools/call", toolName: "read_table", requestId },
    });
  }
  store.recordAccessLog({ databaseKey: sample.id, source: "user", action: "notes.view", status: "success" });
  const requests = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/logs") requests.push(request);
  });
  await page.goto(url + "/#/logs");
  await page.locator('[data-logs-meta="matched"][title="83"]').waitFor();
  const toggle = page.locator('[data-action="toggle-log-filters"]');
  const actor = page.locator('select[data-field="actor"]');
  const summary = page.locator("[data-active-log-filters]").filter({ hasText: /Executed by: MCP/i });
  assert.equal(await actor.isVisible(), false);
  await toggle.click();
  assert.ok(await page.locator('select[data-field="kind"]').isVisible());
  assert.ok(await page.locator('select[data-field="queryType"]').isVisible());
  await actor.selectOption("mcp");
  await page.locator('[data-logs-meta="matched"][title="82"]').waitFor();
  await toggle.click();
  assert.equal(await actor.isVisible(), false);
  await summary.waitFor();
  const response = await requests.at(-1).response();
  const { metadata } = await response.json();
  assert.ok(metadata.snapshot);

  const grouping = page.locator('input[data-bind="group-log-errors"]');
  const group = page.locator('[data-action="toggle-log-group"]');
  const rows = page.locator("[data-logs-table] tbody tr");
  assert.equal(await grouping.isChecked(), false);
  assert.equal(await rows.count(), 80);
  await grouping.check();
  await group.filter({ hasText: "80 events" }).waitFor();
  assert.equal(await rows.count(), 1);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 568 });
  const list = page.locator("[data-logs-table-scroll]");
  assert.ok(await list.evaluate(node => node.scrollWidth <= node.clientWidth));
  assert.ok(await group.isVisible());
  assert.ok(await list.locator(".logs-group-time").evaluate(node => node.scrollWidth <= node.clientWidth));
  await page.setViewportSize(viewport);
  await group.press("Enter");
  assert.equal(await group.getAttribute("aria-expanded"), "true");
  assert.ok(await group.evaluate(button => button === document.activeElement));
  assert.equal(await rows.count(), 81);
  assert.equal(requests.length, 2);

  await page.locator('[data-action="load-more-logs"]').click();
  await group.filter({ hasText: "82 events" }).waitFor();
  assert.equal(requests.length, 3);
  const params = new URL(requests.at(-1).url()).searchParams;
  assert.equal(params.get("actor"), "mcp");
  assert.equal(params.get("snapshot"), metadata.snapshot);
  assert.equal(params.get("offset"), "80");
  assert.equal(await group.getAttribute("aria-expanded"), "true");
  assert.equal(await rows.count(), 83);
  assert.match(await rows.last().innerText(), /Request 1\b/i);

  const search = page.locator('[data-bind="logs-search"]');
  await search.fill("pending search");
  await page.locator('[data-action="reset-log-filters"]').click();
  await page.locator('[data-logs-meta="matched"][title="83"]').waitFor();
  assert.equal(await search.inputValue(), "");
  assert.ok(await grouping.isChecked());
  assert.equal(await summary.isVisible(), false);
});

test("backup creation suggests an editable local timestamp and only saves on confirmation", async t => {
  const { page, url, sample, services } = await createBrowserSession(t, { sampleFile: "CustomerLedger.db" });
  const writes = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url() === url + "/api/backups") writes.push(request.postDataJSON());
  });
  await page.goto(url + "/#/backups");
  await page.getByText("No backups yet", { exact: true }).waitFor();
  const trigger = page.locator('[data-action="open-create-backup-modal"]').first();
  const dialog = page.locator('[data-modal-kind="create-backup"]');
  const name = dialog.getByLabel("Name", { exact: true });
  const notes = dialog.getByLabel("Notes (optional)", { exact: true });
  const time = await page.evaluate(() => new Date(2027, 0, 1, 17, 45).getTime());
  for (const [index, action] of ["Escape", "Cancel", "Create backup"].entries()) {
    await page.clock.setFixedTime(time + index * 60_000);
    await trigger.click();
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes(sample.label));
    assert.doesNotMatch(await dialog.textContent(), /Managed SQLite snapshot/);
    assert.ok(await name.evaluate(input => document.activeElement === input));
    assert.equal(await name.inputValue(), `Manual backup · 1 Jan 2027, 17:${45 + index}`);
    assert.equal(await notes.inputValue(), "");
    assert.equal(await notes.getAttribute("placeholder"), null);
    await name.fill("Before invoice import");
    assert.deepEqual(writes, []);
    assert.equal(services.backupService.listBackups().length, 0);
    if (action === "Escape") {
      await page.keyboard.press("Escape");
      assert.equal(await name.inputValue(), "");
      assert.deepEqual(writes, []);
      await page.keyboard.press("Escape");
    } else {
      await dialog.getByRole("button", { name: action }).click();
    }
    await dialog.waitFor({ state: "hidden" });
    if (action !== "Create backup") assert.ok(await trigger.evaluate(button => button === document.activeElement));
  }
  assert.equal(writes.length, 1);
  const backups = services.backupService.listBackups();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].name, "Before invoice import");
  assert.equal(backups[0].notes, null);
  assert.equal(backups[0].status, "verified");
});

test("backup deletion defaults to Cancel and removes only the confirmed file among similar backups", async t => {
  const { page, url, services: { backupService } } = await createBrowserSession(t);
  // Backup filenames have second precision.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() - 60_000 });
  const selected = await backupService.createActiveBackup({ name: "Before import 1" });
  t.mock.timers.reset();
  const other = await backupService.createActiveBackup({ name: "Before import 10" });
  const deletes = [];
  page.on("request", request => {
    if (request.method() === "DELETE") deletes.push(request.url());
  });

  await page.goto(url + "/#/backups");
  const trigger = page.locator(`[data-action="open-delete-backup-modal"][data-backup-id="${selected.id}"]`);
  const dialog = page.getByRole("dialog", { name: "Delete this backup?", exact: true });
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  for (const action of ["Escape", "Cancel", "Delete backup"]) {
    await trigger.click();
    await dialog.waitFor();
    assert.ok(await cancel.evaluate(button => button === document.activeElement));
    assert.ok(await dialog.getByText(selected.name, { exact: true }).isVisible());
    assert.equal(await dialog.locator("time").getAttribute("datetime"), selected.createdAt);
    assert.equal(await dialog.locator("code").innerText(), selected.fileName);
    assert.deepEqual(deletes, []);
    assert.ok(fs.existsSync(selected.path) && fs.existsSync(other.path));
    if (action === "Escape") await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: action }).click();
    await dialog.waitFor({ state: "hidden" });
    if (action !== "Delete backup") assert.ok(await trigger.evaluate(button => button === document.activeElement));
  }
  assert.deepEqual(deletes, [url + "/api/backups/" + selected.id]);
  assert.equal(fs.existsSync(selected.path), false);
  assert.ok(fs.existsSync(other.path));
  assert.deepEqual(backupService.listBackups().map(backup => backup.id), [other.id]);
});

test("backup comparison cancels a locked reader, restores focus and can be reopened", async t => {
  const { page, url, connectionManager, services, sample } = await createBrowserSession(t);
  const db = connectionManager.getActiveDatabase();
  db.exec("PRAGMA journal_mode = DELETE; INSERT INTO notes VALUES (1, 'Old title')");
  const backup = await services.backupService.createActiveBackup({ name: "Original" });
  db.exec("UPDATE notes SET title = 'New title'");
  await page.goto(url + "/#/backups");
  const trigger = '[data-action="open-compare-backup-drawer"]';
  const cancel = '[data-action="cancel-backup-diff"]';
  await page.locator(trigger).waitFor();
  db.exec("BEGIN EXCLUSIVE");
  try {
    for (const action of ["cancel", "escape"]) {
      const [response] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === `/api/backups/${backup.id}/diff`),
        page.locator(trigger).click(),
      ]);
      assert.equal(new URL(response.url()).searchParams.get("connectionId"), sample.id);
      assert.match(response.headers()["content-type"], /application\/x-ndjson/);
      const job = services.backupService.diffJobs.job;
      await page.locator("[data-backup-diff-progress]").getByText(/Checking backup/).waitFor();
      await page.locator(cancel + ":focus").waitFor();
      if (action === "cancel") await page.locator(cancel).click();
      else await page.keyboard.press("Escape");
      await page.locator(trigger + ":focus").waitFor();
      await job.closed;
      assert.ok(job.cancelled);
    }
  } finally {
    db.exec("ROLLBACK");
  }
  await page.locator(trigger).click();
  await page.locator('[data-action="set-backup-diff-tab"][data-tab="data"]').click();
  await page.locator("#app-panel details summary").click();
  const cells = page.locator("#app-panel details tbody td");
  assert.deepEqual(await cells.allTextContents(), ["title", "Old title", "New title"]);
  await page.locator('[data-action="close-backup-diff-drawer"]').click();
  await page.locator(trigger + ":focus").waitFor();
});

test("backup comparison and restore preview show opposite row totals on both tabs without writes", async t => {
  const { page, url, connectionManager, services, sample } = await createBrowserSession(t);
  const db = connectionManager.getActiveDatabase();
  db.exec(`
    INSERT INTO notes VALUES (1, 'Original'), (2, 'Backup only');
    CREATE TABLE logs (message TEXT);
    INSERT INTO logs VALUES ('Before');
  `);
  const source = await services.backupService.createActiveBackup({ name: "Original copy" });
  db.exec(`
    UPDATE notes SET title = 'Current' WHERE id = 1;
    DELETE FROM notes WHERE id = 2;
    INSERT INTO notes VALUES (3, 'Live first'), (4, 'Live second');
    UPDATE logs SET message = 'After';
    CREATE TABLE current_only (id INTEGER PRIMARY KEY);
  `);

  const writes = [];
  await page.route(url => url.pathname.startsWith("/api/backups"), route => {
    const request = route.request();
    if (request.method() === "GET") return route.continue();
    writes.push(request.url());
    return route.abort();
  });
  async function checkDiff(root, heading, totals, schemaChange, added, removed) {
    const summary = root.locator("dl.backup-diff-summary");
    const warning = root.locator("[data-backup-diff-skipped]");
    await root.getByText(schemaChange).waitFor();
    for (const tab of ["schema", "data"]) {
      const button = root.locator(`[data-action="set-backup-diff-tab"][data-tab="${tab}"]`);
      if (tab === "data") {
        await button.press("Enter");
        assert.ok(await button.evaluate(element => document.activeElement === element));
      }
      await root.locator(`[data-tab="${tab}"][aria-pressed="true"]`).waitFor();
      await root.getByRole("heading", { name: heading, exact: true }).waitFor();
      const values = await summary.locator("dd").allTextContents();
      assert.deepEqual(values.map(value => value.trim()), totals);
      await warning.waitFor();
      assert.match(await warning.textContent(), /skipped/i);
    }
    await root.getByText("logs", { exact: true }).waitFor();
    await root.getByText("No stable key", { exact: true }).waitFor();
    await root.locator("details summary").filter({ hasText: "notes" }).click();
    const groups = root.locator("details section");
    await groups.filter({ hasText: "Rows added" }).getByText(added, { exact: true }).waitFor();
    await groups.filter({ hasText: "Rows removed" }).getByText(removed, { exact: true }).waitFor();
    const changed = groups.filter({ hasText: "Rows changed" }).locator("tbody td");
    assert.deepEqual(await changed.allTextContents(), ["title", "Original", "Current"]);
  }

  await page.goto(url + "/#/backups");
  await page.locator('[data-action="open-compare-backup-drawer"]').click();
  await checkDiff(page.locator("#app-panel"), "Since backup", ["1", "+2", "1", "−1", "1"],
    /Added\s+table: current_only/, "Live first", "Backup only");
  await page.locator('[data-action="close-backup-diff-drawer"]').click();
  await page.locator('[data-action="open-restore-backup-modal"]').click();
  const safety = page.locator('[data-modal-kind="backup-safety"]');
  await safety.locator('[data-action="preview-restore-backup"]').click();
  const preview = page.locator('[data-modal-kind="backup-restore-preview"]');
  await checkDiff(preview, "After restore", ["1", "+1", "1", "−2", "1"],
    /Removed\s+table: current_only/, "Backup only", "Live first");
  await page.keyboard.press("Escape");
  await safety.locator('[data-action="backup-safety-cancel"]').click();
  await safety.waitFor({ state: "hidden" });
  assert.deepEqual(writes, []);
  assert.ok(!services.backupService.getBackup(source.id).lastRestoredAt);
  assert.deepEqual(committedTitles(sample), ["Current", "Live first", "Live second"]);
  assert.equal(db.prepare("SELECT message FROM logs").pluck().get(), "After");
});

test("backup comparison reloads the same backup after a stale session or interrupted preview without writes", async t => {
  const { page, url, connectionManager, services, sample, other } = await createBrowserSession(t, { withSecondConnection: true });
  const db = connectionManager.getActiveDatabase();
  db.exec("PRAGMA journal_mode = DELETE; INSERT INTO notes VALUES (1, 'Original')");
  const backup = await services.backupService.createActiveBackup({ name: "Original copy" });
  db.exec("INSERT INTO notes VALUES (2, 'Live only')");
  const endpoint = `/api/backups/${backup.id}/diff`;
  const sessions = [];
  const writes = [];
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: {
    async writeText(text) { window.copiedCode = text; },
  } }));
  await page.route(url => url.pathname.startsWith("/api/backups"), route => {
    const request = route.request();
    if (new URL(request.url()).pathname === endpoint) sessions.push(request.headers()["x-database-session"]);
    if (request.method() === "GET") return route.continue();
    writes.push(request.url());
    return route.abort();
  });
  function reopen() {
    connectionManager.selectActiveConnection(other.id);
    connectionManager.selectActiveConnection(sample.id);
    return connectionManager.activeSession.id;
  }
  async function reload(root, code, heading, totals) {
    const button = root.locator('[data-action="reload-backup-diff"]');
    await button.waitFor();
    assert.match(await button.textContent(), /Reload comparison/);
    const details = root.locator("details").filter({ hasText: "Technical details" });
    const copy = details.locator('[data-action="copy-backup-diff-error"]');
    assert.equal(await copy.isVisible(), false);
    await details.locator("summary").press("Enter");
    assert.ok((await details.innerText()).includes(code));
    await copy.press("Enter");
    assert.equal(await page.evaluate(() => window.copiedCode), code);
    await button.press("Enter");
    await root.getByRole("heading", { name: heading, exact: true }).waitFor();
    assert.deepEqual(await root.locator(".backup-diff-summary dd").allTextContents(), totals);
    assert.equal(await button.count(), 0);
  }

  const first = connectionManager.activeSession.id;
  await page.goto(url + "/#/backups");
  const compare = page.locator('[data-action="open-compare-backup-drawer"]');
  await compare.waitFor();
  const second = reopen();
  await compare.click();
  await reload(page.locator("#app-panel"), "BACKUP_DATABASE_CHANGED", "Since backup", ["0", "+1", "0", "0", "0"]);
  await page.keyboard.press("Escape");

  // Hold the reader until the stream has started, then invalidate its session.
  await page.locator('[data-action="open-restore-backup-modal"]').click();
  const safety = page.locator('[data-modal-kind="backup-safety"]');
  const trigger = '[data-action="preview-restore-backup"]';
  await safety.locator("[data-latest-verified-backup] time").waitFor();
  connectionManager.getActiveDatabase().exec("BEGIN EXCLUSIVE");
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === endpoint),
    safety.locator(trigger).click(),
  ]);
  assert.equal(response.status(), 200);
  const third = reopen();
  const preview = page.locator('[data-modal-kind="backup-restore-preview"]');
  await reload(preview, "BACKUP_DIFF_DATABASE_CHANGED", "After restore", ["0", "0", "0", "−1", "0"]);
  await page.keyboard.press("Escape");
  await safety.locator(trigger + ":focus").waitFor();
  await safety.locator('[data-action="backup-safety-cancel"]').click();
  assert.deepEqual(sessions, [first, second, second, third]);
  assert.deepEqual(writes, []);
  assert.deepEqual(committedTitles(sample), ["Original", "Live only"]);
});

test("restore preview compares the selected backup and returns to confirmation without writes", async t => {
  const { page, url, connectionManager, services, sample } = await createBrowserSession(t);
  const db = connectionManager.getActiveDatabase();
  const { backupService } = services;
  // Backup filenames have second precision. Separate both creation dates from re-verification.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() - 120_000 });
  db.exec("INSERT INTO notes VALUES (1, 'Original')");
  const selected = await backupService.createActiveBackup({ name: "Earlier copy" });
  t.mock.timers.tick(60_000);
  db.exec("UPDATE notes SET title = 'Current'; CREATE TABLE current_only (id INTEGER PRIMARY KEY)");
  const latest = await backupService.createActiveBackup({ name: "Latest copy" });
  t.mock.timers.reset();
  backupService.verifyBackupRecord(latest.id);
  db.exec("INSERT INTO notes VALUES (2, 'Only in live database')");

  const writes = [];
  const sessions = [];
  await page.route(url => url.pathname.startsWith("/api/backups"), route => {
    const request = route.request();
    if (/\/(latest-verified|diff)$/.test(new URL(request.url()).pathname)) {
      sessions.push(request.headers()["x-database-session"]);
    }
    if (request.method() === "GET") return route.continue();
    writes.push(`${request.method()} ${request.url()}`);
    return route.abort();
  });
  await page.goto(url + "/#/backups");
  await page.locator(`[data-action="open-restore-backup-modal"][data-backup-id="${selected.id}"]`).click();
  const safety = page.locator('[data-modal-kind="backup-safety"]');
  const preview = page.locator('[data-modal-kind="backup-restore-preview"]');
  const trigger = '[data-action="preview-restore-backup"]';
  const confirm = '[data-action="backup-safety-continue"]';
  const latestTime = safety.locator("[data-latest-verified-backup] time[datetime]");
  assert.equal(await latestTime.getAttribute("datetime"), latest.createdAt);
  assert.match(await safety.locator(trigger).textContent(), /Preview changes/);

  for (const action of ["back", "escape"]) {
    await safety.locator(trigger).click();
    const dataTab = preview.locator('[data-action="set-backup-diff-tab"][data-tab="data"]');
    await dataTab.waitFor();
    assert.equal(await preview.locator(confirm).count(), 0);
    if (action === "back") {
      await preview.getByText("current_only", { exact: true }).waitFor();
      await dataTab.click();
      await preview.locator("details summary").click();
      const groups = preview.locator("details section");
      const changed = groups.filter({ hasText: "Rows changed" }).locator("tbody td");
      assert.deepEqual(await changed.allTextContents(), ["title", "Original", "Current"]);
      await groups.filter({ hasText: "Rows removed" }).getByText("Only in live database").waitFor();
      await preview.locator('[data-action="close-modal"]').filter({ hasText: "Back to restore" }).click();
    } else {
      await page.keyboard.press("Escape");
    }
    await safety.locator(trigger + ":focus").waitFor();
    assert.ok(await safety.locator(confirm).isEnabled());
    assert.ok((await safety.textContent()).includes(selected.name));
  }
  await safety.locator('[data-action="backup-safety-cancel"]').click();
  await safety.waitFor({ state: "hidden" });
  assert.deepEqual(writes, []);
  assert.ok(sessions.length >= 3 && sessions.every(id => id === connectionManager.activeSession.id));
  assert.deepEqual(committedTitles(sample), ["Current", "Only in live database"]);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'current_only'").get());
});

test("restore keeps the selected source and keyboard focus when the last backup lookup fails on mobile", async t => {
  const { page, url, services, sample } = await createBrowserSession(t);
  const source = await services.backupService.createActiveBackup({ name: "Weekly <snapshot>" });
  const lookup = Promise.withResolvers();
  await page.route(url => url.pathname === "/api/backups/latest-verified", route => lookup.resolve(route));
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(url + "/#/backups");
  const trigger = page.locator(`[data-action="open-restore-backup-modal"][data-backup-id="${source.id}"]`);
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: `Restore ${sample.label}?`, exact: true });
  await dialog.locator('[data-action="backup-safety-cancel"]:focus').waitFor();
  await page.keyboard.press("Shift+Tab");
  const preview = dialog.getByRole("button", { name: "Preview changes" });
  assert.ok(await preview.evaluate(button => button === document.activeElement));
  await (await lookup.promise).fulfill({ status: 503, json: { success: false, message: "Unavailable" } });
  const warning = dialog.getByRole("alert");
  await warning.waitFor();
  assert.match(await warning.innerText(), /Could not check.*verified backup/);
  assert.ok(await preview.evaluate(button => button === document.activeElement));
  assert.ok(await dialog.getByText(source.name, { exact: true }).isVisible());
  assert.equal(await dialog.locator(".restore-source time").getAttribute("datetime"), source.createdAt);
  assert.ok(await dialog.locator(".backup-safety-actions").evaluate(row => row.scrollWidth <= row.clientWidth));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await trigger.evaluate(button => button === document.activeElement));
});

async function openRestoreChoice(t) {
  const { page, url, connectionManager, services, sample } = await createBrowserSession(t);
  const { backupService } = services;
  const db = connectionManager.getActiveDatabase();
  db.exec("INSERT INTO notes VALUES (1, 'Original')");
  // Keep the source and safety backup in distinct second-resolution files.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() - 60_000 });
  const source = await backupService.createActiveBackup({ name: "Original copy" });
  t.mock.timers.reset();
  db.exec("UPDATE notes SET title = 'Current'");

  const posts = [];
  page.on("request", request => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "POST" && pathname.startsWith("/api/backups")) posts.push(pathname);
  });
  await page.goto(url + "/#/backups");
  await page.locator(`[data-action="open-restore-backup-modal"][data-backup-id="${source.id}"]`).click();
  const dialog = page.locator('[data-modal-kind="backup-safety"]');
  const create = dialog.locator('[data-action="backup-safety-create"]');
  const skip = dialog.locator('[data-action="backup-safety-continue"]');
  assert.match(await create.textContent(), /Back up & restore/);
  assert.match(await skip.textContent(), /Restore without backup/);
  return { page, sample, backupService, source, posts, dialog, create, skip };
}

for (const withBackup of [true, false]) {
  test(`restore replaces the active database ${withBackup ? "with" : "without"} a safety backup`, async t => {
    const { page, sample, backupService, source, posts, dialog, create, skip } = await openRestoreChoice(t);
    const restore = `/api/backups/${source.id}/restore`;
    await Promise.all([waitForSuccessfulPost(page, restore), (withBackup ? create : skip).click()]);
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(posts, withBackup ? ["/api/backups", restore] : [restore]);
    assert.deepEqual(committedTitles(sample), ["Original"]);
    assert.ok(backupService.getBackup(source.id).lastRestoredAt);
    const copies = backupService.listBackups().filter(backup => backup.id !== source.id);
    assert.equal(copies.length, withBackup ? 1 : 0);
    if (withBackup) {
      assert.equal(copies[0].type, "pre_restore");
      assert.equal(copies[0].status, "verified");
      assert.deepEqual(committedTitles(copies[0]), ["Current"]);
    }
  });
}

for (const status of [500, 200]) {
  test(`failed safety backup (HTTP ${status}) never submits a restore`, async t => {
    const { page, sample, backupService, source, posts, dialog, create } = await openRestoreChoice(t);
    const message = status === 500 ? "Could not write backup." : "Backup verification failed.";
    // A verification failure can arrive as a successful request with a failed backup record.
    const json = status === 500 ? { success: false, message }
      : { success: true, data: { status: "failed", errorMessage: message } };
    await page.route("**/api/backups", route => route.request().method() === "POST"
      ? route.fulfill({ status, json }) : route.continue());
    await create.click();
    const error = dialog.getByRole("alert").filter({ hasText: message });
    await error.waitFor();
    if (status === 200) assert.match(await error.innerText(), /Nothing was restored/);
    assert.ok(await create.isEnabled());
    assert.deepEqual(posts, ["/api/backups"]);
    assert.ok(!backupService.getBackup(source.id).lastRestoredAt);
    assert.deepEqual(committedTitles(sample), ["Current"]);
  });
}

async function openEditor(t, options = {}) {
  const session = await createBrowserSession(t, options);
  const { page, url, connectionManager } = session;
  await options.beforeOpen?.(page, connectionManager.getActiveDatabase());
  await page.goto(`${url}/#/editor`);
  const editor = page.locator('textarea[data-bind="current-query"]');
  const results = page.locator('[data-action="set-editor-tab"][data-tab="results"]');
  async function execute(sql) {
    await editor.fill(sql);
    await page.locator('[data-action="execute-query"]').click();
  }
  return { ...session, editor, results, execute };
}

function committedTitles(connection) {
  const db = new Database(connection.path, { readonly: true });
  try {
    return db.prepare("SELECT title FROM notes ORDER BY id").pluck().all();
  } finally {
    db.close();
  }
}

function tableHash(connection, name = "notes", mode = "browse") {
  return `#/${mode}/${encodeURIComponent(name)}?connection=${encodeURIComponent(connection.id)}`;
}

function waitForTableUrl(page, connection, name, mode) {
  const hash = tableHash(connection, name, mode);
  return page.waitForURL(url => url.pathname === "/" && !url.search && url.hash === hash);
}

async function waitForSuccessfulPost(page, pathname) {
  const response = await page.waitForResponse(r =>
    r.request().method() === "POST" && new URL(r.url()).pathname === pathname);
  assert.equal(response.status(), 200, `POST ${pathname}`);
  return response;
}

async function checkMenuEscape(page, menu) {
  await menu.locator("summary").click();
  await page.keyboard.press("Tab");
  await menu.locator("button:focus").waitFor();
  await page.keyboard.press("Escape");
  await menu.locator("summary:focus").waitFor();
  assert.equal(await menu.getAttribute("open"), null);
}

async function openQueryResults(t, sql) {
  const { page, editor, results, execute, sample } = await openEditor(t);
  await Promise.all([waitForSuccessfulPost(page, "/api/sql/execute"), execute(sql)]);
  await page.locator('[data-action="execute-query"]:enabled').waitFor();
  await results.click();
  await page.waitForURL("**/#/editor/results");
  await page.locator("table.data-table tbody td").first().waitFor();
  const posts = [];
  page.on("request", request => {
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
  });
  return { page, editor, posts, sample };
}

async function checkExportSource(page, selected) {
  for (const source of ["displayed", "run"]) {
    await page.locator(
      `[data-action="set-query-export-source"][data-source="${source}"][aria-pressed="${source === selected}"]`
    ).waitFor();
  }
}

async function downloadCsv(page, source = "query") {
  const action = `[data-form="${source}-export"] button[type="submit"]`;
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(action).click(),
  ]);
  assert.match(download.suggestedFilename(), /\.csv$/i);
  const csv = fs.readFileSync(await download.path(), "utf8");
  await page.locator("[data-export-modal]").waitFor({ state: "detached" });
  return csv.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\n$/, "");
}

async function downloadDraftCsv(page, draft) {
  const [response, csv] = await Promise.all([
    waitForSuccessfulPost(page, "/api/export/query.csv"),
    downloadCsv(page),
  ]);
  assert.equal(response.request().postDataJSON().sql, draft);
  return csv;
}

async function beginTransaction({ page, execute, queryWorker, sample }) {
  const [response] = await Promise.all([
    waitForSuccessfulPost(page, "/api/sql/execute"),
    execute("BEGIN; INSERT INTO notes (title) VALUES ('pending');"),
  ]);
  const { transactionId } = (await response.json()).metadata;
  assert.equal(typeof transactionId, "string");
  assert.equal(queryWorker.transactionId, transactionId);
  await page.locator('[data-transaction-status][aria-busy="false"]').filter({ hasText: /transaction open/i }).waitFor();
  assert.deepEqual(committedTitles(sample), []);
  return transactionId;
}

async function resolveTransaction({ page, queryWorker }, resolution) {
  await Promise.all([
    waitForSuccessfulPost(page, "/api/sql/transaction"),
    page.locator(`[data-action="resolve-transaction"][data-resolution="${resolution}"]`).click(),
  ]);
  await page.locator("[data-transaction-status]").waitFor({ state: "detached" });
  await page.locator('[data-action="execute-query"]:enabled').waitFor();
  assert.equal(queryWorker.transactionId, null);
}

for (const mode of ["DELETE", "WAL"]) {
  test(`the editor shows live database sizes without loading Overview (${mode})`, async t => {
    const { formatBytes } = await import("../frontend/js/utils/format.js");
    let overviewRequests = 0;
    const { page, editor, execute, sample, connectionManager } = await openEditor(t, {
      beforeOpen(page, db) {
        assert.equal(db.pragma(`journal_mode = ${mode}`, { simple: true }).toUpperCase(), mode);
        page.on("request", request => {
          if (new URL(request.url()).pathname === "/api/db/overview") overviewRequests++;
        });
      },
    });
    const db = connectionManager.getActiveDatabase();
    const status = page.locator("#status-bar");
    const storage = page.locator("[data-overview-storage]");
    async function checkSize(area, kind, bytes) {
      await area.locator(`[data-db-${kind}-size][data-size-bytes="${bytes}"]`)
        .filter({ hasText: formatBytes(bytes) }).waitFor();
    }

    await editor.waitFor();
    const initial = fs.statSync(sample.path).size;
    const journal = status.locator("[data-db-journal]").filter({ hasText: mode });
    await journal.waitFor();
    await checkSize(status, "main", initial);
    assert.equal(overviewRequests, 0);

    await Promise.all([
      waitForSuccessfulPost(page, "/api/sql/execute"),
      execute("INSERT INTO notes (title) VALUES (hex(zeroblob(65536)));"),
    ]);
    await page.locator('[data-action="execute-query"]:enabled').waitFor();
    const main = fs.statSync(sample.path).size;
    const logical = db.pragma("page_size", { simple: true }) * db.pragma("page_count", { simple: true });
    assert.ok(logical > initial);
    if (mode === "DELETE") assert.ok(main > initial);
    await checkSize(status, "main", main);
    if (mode === "WAL") {
      await checkSize(status, "logical", logical);
      await checkSize(status, "wal", fs.statSync(`${sample.path}-wal`).size);
    }
    await journal.waitFor();
    assert.equal(overviewRequests, 0);

    await page.goto(new URL("#/overview", page.url()).href);
    await checkSize(storage, "main", main);
    await checkSize(storage, "logical", logical);
    if (mode === "WAL") {
      const wal = fs.statSync(`${sample.path}-wal`, { throwIfNoEntry: false })?.size ?? 0;
      await checkSize(storage, "wal", wal);
    }
    assert.ok(overviewRequests > 0);

    // A write outside the editor must be visible without repeating the full Overview.
    const previousRequests = overviewRequests;
    db.exec("INSERT INTO notes (title) VALUES (hex(zeroblob(131072)))");
    const updated = db.pragma("page_size", { simple: true }) * db.pragma("page_count", { simple: true });
    assert.ok(updated > logical);
    await page.getByRole("button", { name: "Refresh sizes" }).click();
    await checkSize(storage, "logical", updated);
    await checkSize(storage, "main", fs.statSync(sample.path).size);
    if (mode === "WAL") {
      await checkSize(status, "logical", updated);
      await checkSize(storage, "wal", fs.statSync(`${sample.path}-wal`).size);
    } else {
      await checkSize(status, "main", updated);
    }
    assert.equal(overviewRequests, previousRequests);
  });
}

test("Overview shows storage before statistics and remembers manual integrity checks per database", async t => {
  const overviewPath = "/api/db/overview";
  const detailsPath = `${overviewPath}/details`;
  const integrityPath = `${overviewPath}/integrity`;
  let checks = 0;
  const { page, editor, sample, other } = await openEditor(t, {
    withSecondConnection: true,
    beforeOpen(page, db) {
      db.exec("INSERT INTO notes (title) VALUES ('One'), ('Two'), ('Three')");
      page.on("request", request => {
        if (request.method() === "POST" && new URL(request.url()).pathname === integrityPath) checks++;
      });
    },
  });
  const status = page.locator("[data-overview-integrity]");
  const run = page.getByRole("button", { name: "Run integrity check" });
  const notes = page.locator("[data-top-tables] tbody tr").filter({ hasText: "notes" });
  const count = notes.getByRole("cell", { name: "3", exact: true });
  async function waitForOverview() {
    const response = await page.waitForResponse(r =>
      r.request().method() === "GET" && new URL(r.url()).pathname === overviewPath);
    assert.equal(response.status(), 200);
    return (await response.json()).data;
  }
  async function checkPassed(checkedAt) {
    await status.getByText(/^Passed$/i).waitFor();
    assert.equal(await status.locator("time").getAttribute("datetime"), checkedAt);
  }

  await editor.waitFor();
  const release = Promise.withResolvers();
  await page.route(url => url.pathname === detailsPath, async route => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  let overviewId;
  try {
    await page.locator('nav button[data-group="insights"]').click();
    const [base, details] = await Promise.all([
      waitForOverview(),
      page.waitForRequest(r => r.method() === "GET" && new URL(r.url()).pathname === detailsPath),
      page.locator('nav .sidebar-sublink[href="#/overview"]').click(),
    ]);
    overviewId = base.overviewId;
    assert.ok(overviewId);
    assert.equal(new URL(details.url()).searchParams.get("overviewId"), String(overviewId));
    const bytes = fs.statSync(sample.path).size;
    await page.locator(`[data-overview-storage] [data-db-main-size][data-size-bytes="${bytes}"]`).waitFor();
    await status.getByText(/^Not checked$/i).waitFor();
    await run.waitFor();
    await page.locator("[data-overview-details-loading]").waitFor();
    await run.focus();
    assert.equal(await count.isVisible(), false);
    assert.equal(checks, 0);
  } finally {
    release.resolve();
  }
  await count.waitFor();
  assert.equal(checks, 0);
  assert.ok(await run.evaluate(button => button === document.activeElement));
  const [response] = await Promise.all([waitForSuccessfulPost(page, integrityPath), run.click()]);
  assert.deepEqual(response.request().postDataJSON(), { overviewId });
  const { data } = await response.json();
  assert.equal(data.overviewId, overviewId);
  const { checkedAt } = data.integrity;
  assert.equal(new Date(checkedAt).toISOString(), checkedAt);
  assert.deepEqual(data.integrity, { ok: true, checkedAt, messages: ["ok"] });
  await checkPassed(checkedAt);
  assert.ok(await run.evaluate(button => button === document.activeElement));

  const [reloaded] = await Promise.all([waitForOverview(), page.reload()]);
  assert.equal(reloaded.integrity.checkedAt, checkedAt);
  await checkPassed(checkedAt);
  await count.waitFor();
  await page.locator(".sidebar-db-picker summary").click();
  await Promise.all([
    waitForSuccessfulPost(page, "/api/connections/select-active"),
    page.locator(`.sidebar-db-picker [data-connection-id="${other.id}"]`).click(),
  ]);
  await page.locator("#status-bar .status-bar-text").filter({ hasText: other.label }).waitFor();
  await notes.locator(`a[href="${tableHash(other)}"]`).waitFor();
  await status.getByText(/^Not checked$/i).waitFor();
  assert.equal(await status.locator("time").count(), 0);
  assert.equal(checks, 1);
});

test("Overview fits long database names on mobile and links isolated tables to Structure by keyboard", async t => {
  const { page, url, root, connectionManager } = await createBrowserSession(t);
  connectionManager.getActiveDatabase().exec("CREATE TABLE edits (note_id INTEGER REFERENCES notes(id))");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url + "/#/overview");
  const overview = page.locator(".overview-view");
  const isolated = overview.locator("[data-isolated-tables]");
  await overview.locator("[data-top-tables] tbody tr").filter({ hasText: "edits" }).waitFor();
  assert.equal(await isolated.count(), 0);

  const label = "QuarterlyReportsForInternationalCustomerAccountsAndRegionalSales_2026.sqlite";
  const table = "Zürich / R&D #1? <archive>";
  connectionManager.createConnection({
    filePath: path.join(root, "reports.sqlite"), label,
    initialize: db => db.exec(`CREATE TABLE sales (id INTEGER PRIMARY KEY); CREATE TABLE "${table}" (amount INTEGER)`),
  });
  await page.reload();
  const link = isolated.locator("a").filter({ hasText: table });
  await link.waitFor();
  assert.equal(await isolated.locator("a").count(), 2);
  assert.equal((await overview.locator("h1").textContent()).trim(), label);
  assert.ok(await overview.evaluate(view => [view, view.querySelector("h1")].every(el =>
    el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)));

  const hash = "#/structure/" + encodeURIComponent(table);
  assert.equal(await link.getAttribute("href"), hash);
  assert.equal(await link.evaluate(el => el.tabIndex), 0);
  await link.focus();
  await page.keyboard.press("Enter");
  await page.locator("[data-structure-graph-inspector] .structure-graph__title").filter({ hasText: table }).waitFor({ state: "attached" });
  assert.equal(new URL(page.url()).hash, hash);
});

test("Structure counts a composite foreign key once and keeps both column pairs visible after selection", async t => {
  const { page, url, connectionManager } = await createBrowserSession(t);
  connectionManager.getActiveDatabase().exec(`
    CREATE TABLE markets (country TEXT, code TEXT, PRIMARY KEY (country, code));
    CREATE TABLE listings (country TEXT, market TEXT, FOREIGN KEY (country, market) REFERENCES markets);
    CREATE TABLE receipts (id INTEGER PRIMARY KEY, invoice_id INTEGER REFERENCES invoices(id));
    CREATE TABLE invoices (id INTEGER PRIMARY KEY, receipt_id INTEGER REFERENCES receipts(id));
  `);
  await page.goto(url + "/#/structure/listings");
  const graph = page.locator("[data-structure-graph-canvas]");
  const inspector = page.locator("[data-structure-graph-inspector]");
  const readout = page.locator("[data-structure-graph-edge-readout]");
  async function checkRelationships(table, references, referencedBy) {
    await inspector.locator(".structure-graph__title").filter({ hasText: table }).waitFor();
    for (const [label, expected] of [["References", references], ["Referenced by", referencedBy]]) {
      const card = inspector.locator(".structure-graph__summary-card").filter({
        has: page.locator(".structure-graph__summary-label").filter({ hasText: label }),
      });
      assert.equal(await card.locator(".structure-graph__summary-value").innerText(), String(expected), table + " " + label);
    }
  }
  await graph.locator("canvas").first().waitFor();
  await checkRelationships("listings", 1, 0);

  // Read only the geometry from Cytoscape so Playwright exercises the real canvas hit testing.
  const { count, midpoint, target, visible } = await graph.evaluate(el => {
    const cy = el._cyreg.cy;
    const edges = cy.edges().filter(edge => edge.data("sourceTable") === "listings");
    const visible = cy.nodes().every(node => {
      const { x, y } = node.renderedPosition();
      return x >= 0 && x <= cy.width() && y >= 0 && y <= cy.height();
    });
    return {
      count: edges.length, visible,
      midpoint: edges.first().renderedMidpoint(),
      target: edges.first().target().renderedPosition(),
    };
  });
  assert.ok(visible, "a cycle must not push the other tables out of the viewport");
  assert.equal(count, 1);
  await graph.click({ position: midpoint });
  const sql = inspector.locator("[data-structure-graph-join-sql]");
  await sql.waitFor();
  assert.equal((await sql.textContent()).trim().replace(/\s+/g, " "),
    'SELECT * FROM "listings" JOIN "markets" ON "listings"."country" = "markets"."country" AND "listings"."market" = "markets"."code";');

  const other = await graph.evaluate(el =>
    el._cyreg.cy.edges().filter(edge => edge.data("sourceTable") === "invoices").first().renderedMidpoint());
  await graph.hover({ position: other });
  await readout.getByText("invoices.receipt_id", { exact: true }).waitFor();
  await page.mouse.move(1, 1);
  await readout.getByText("listings.market", { exact: true }).waitFor();
  assert.deepEqual(await readout.locator(".structure-graph__edge-readout-path").allTextContents(), [
    "listings.country → markets.country",
    "listings.market → markets.code",
  ]);
  await graph.click({ position: target });
  await checkRelationships("markets", 0, 1);
  await readout.waitFor({ state: "hidden" });
});

test("Structure distinguishes both sides of a self-reference in the join preview", async t => {
  const { page, url, connectionManager } = await createBrowserSession(t);
  const db = connectionManager.getActiveDatabase();
  db.exec("CREATE TABLE folders (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES folders(id))");
  await page.goto(url + "/#/structure/folders");
  const graph = page.locator("[data-structure-graph-canvas]");
  await graph.locator("canvas").first().waitFor();
  const position = await graph.evaluate(el => el._cyreg.cy.edges().first().renderedMidpoint());
  await graph.click({ position });
  const preview = await page.locator("[data-structure-graph-join-sql]").textContent();
  assert.match(preview, /"source"\."parent_id" = "target"\."id"/);
  assert.doesNotThrow(() => db.prepare(preview));
});

const advisorPath = "/api/data/notes/advisor";

async function openAdvisor(t) {
  const { page, editor, connectionManager } = await openEditor(t);
  connectionManager.getActiveDatabase().exec(`
    WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM seq WHERE id < 1000)
    INSERT INTO notes (title) SELECT 'Title ' || id FROM seq;
    INSERT INTO notes (title) VALUES ('');
  `);
  const posts = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === advisorPath) posts.push(request.postDataJSON());
  });
  async function waitForSchema() {
    const response = await page.waitForResponse(r =>
      r.request().method() === "GET" && new URL(r.url()).pathname === advisorPath);
    assert.equal(response.status(), 200);
    await page.locator('[data-advisor-scope="schema"]').waitFor();
    return (await response.json()).data;
  }
  await editor.waitFor();
  const [schema] = await Promise.all([waitForSchema(), page.goto(new URL("#/table-advisor/notes", page.url()).href)]);
  const analyze = page.locator('[data-action="analyze-table-data"]').filter({ hasText: /Analyze data/i });
  await analyze.waitFor();
  assert.deepEqual(posts, []);
  return { page, analyze, posts, schema, waitForSchema };
}

test("Table Advisor analyzes only on request and reloads the last analysis time without rerunning", async t => {
  const { page, analyze, posts, schema, waitForSchema } = await openAdvisor(t);
  const sample = page.locator('[data-bind="advisor-sample"]');
  const last = page.locator("[data-advisor-last-analysis] time");
  const empty = page.locator("h4").filter({ hasText: /title contains empty strings/i });
  const rows = page.locator("[data-advisor-rows]");
  const score = page.locator("[data-advisor-score]");
  assert.equal(schema.lastAnalysis, null);
  assert.equal(await score.count(), 0);
  assert.equal(await last.count(), 0);
  assert.equal(await empty.count(), 0);
  await sample.uncheck();
  await Promise.all([waitForSuccessfulPost(page, advisorPath), analyze.click()]);
  await page.locator('[data-advisor-scope="full"]').waitFor();
  await rows.filter({ hasText: /1\D?001\b/ }).waitFor();
  await empty.waitFor();
  assert.ok(await score.getByText("Table health score", { exact: true }).isVisible());
  const finding = page.getByRole("article").filter({ hasText: "title is nullable but currently always filled" });
  assert.ok(await finding.getByText("Issue severity: Info", { exact: true }).isVisible());
  const recommendation = finding.locator("[data-advisor-recommendation]");
  assert.ok(await recommendation.getByText("Change risk: High", { exact: true }).isVisible());
  const analyzedAt = await last.getAttribute("datetime");
  assert.equal(new Date(analyzedAt).toISOString(), analyzedAt);
  assert.deepEqual(posts, [{ sessionId: schema.sessionId, schemaVersion: schema.schemaVersion, sample: false }]);

  const [reloaded] = await Promise.all([waitForSchema(), page.reload()]);
  assert.equal(reloaded.lastAnalysis.analyzedAt, analyzedAt);
  assert.equal(reloaded.lastAnalysis.scope, "full");
  assert.equal(await last.getAttribute("datetime"), analyzedAt);
  assert.equal(await empty.count(), 0);
  assert.equal(posts.length, 1);
  await sample.check();
  await Promise.all([waitForSuccessfulPost(page, advisorPath), analyze.click()]);
  await page.locator('[data-advisor-scope="sample"]').waitFor();
  await rows.filter({ hasText: /1\D?000\b/ }).waitFor();
  assert.equal(await score.count(), 0);
  assert.equal(await page.locator("h4").filter({ hasText: /is nullable but currently always filled/i }).count(), 0);
  assert.deepEqual(posts[1], { sessionId: reloaded.sessionId, schemaVersion: reloaded.schemaVersion, sample: true });
  assert.equal(posts.length, 2);
});

test("cancelling Table Advisor returns to the schema without a late result", async t => {
  const { page, analyze } = await openAdvisor(t);
  const release = Promise.withResolvers();
  await page.route(url => url.pathname === advisorPath, async route => {
    if (route.request().method() !== "POST") return route.continue();
    await release.promise;
    await route.abort();
  });
  try {
    await Promise.all([
      page.waitForRequest(r => r.method() === "POST" && new URL(r.url()).pathname === advisorPath),
      analyze.click(),
    ]);
    await page.locator("[data-advisor-progress]").waitFor();
    await page.locator('[data-action="cancel-table-analysis"]').click();
    await page.locator("[data-advisor-cancelled]").waitFor();
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
  await page.locator('[data-advisor-scope="schema"]').waitFor();
  assert.ok(await analyze.isEnabled());
  assert.equal(await page.locator("[data-advisor-progress], [data-advisor-last-analysis] time").count(), 0);
});

test("sidebar navigation keeps the connection and Top Tables opens Browse by mouse or keyboard", async t => {
  const { page, editor, connectionManager, sample } = await openEditor(t);
  const name = "sales #2 / EU & UK";
  connectionManager.getActiveDatabase().exec(`
    INSERT INTO notes (title) VALUES ('Other table');
    CREATE TABLE "${name}" (title TEXT);
    INSERT INTO "${name}" VALUES ('First sale'), ('Second sale');
  `);
  const switches = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (request.method() === "POST" && /^\/api\/connections\/(select-active|open)$/.test(pathname)) switches.push(pathname);
  });
  const overview = page.locator('nav .sidebar-sublink[href="#/overview"]');
  const row = page.locator("[data-top-tables] tbody tr").filter({ hasText: name });
  const records = page.locator('[data-action="select-data-row"]');
  async function checkBrowse() {
    await waitForTableUrl(page, sample, name);
    await page.locator("[data-table-scope]").getByText(name, { exact: true }).waitFor();
    await records.getByText("First sale", { exact: true }).waitFor();
  }

  await editor.waitFor();
  assert.equal(await page.locator('.sidebar-footer a').count(), 0);
  await page.locator('nav button[data-group="workspace"]').click();
  const backups = page.locator('nav .sidebar-sublink[href="#/backups"]');
  await backups.focus();
  await page.keyboard.press("Enter");
  await page.waitForURL("**/#/backups");
  await page.locator('[data-action="refresh-backups"]').waitFor();
  assert.ok(await backups.evaluate(link => link === document.activeElement));
  assert.equal(await backups.getAttribute("aria-current"), "page");
  await page.locator('nav button[data-group="insights"]').click();
  await overview.click();
  await page.waitForURL("**/#/overview");
  await row.waitFor();
  assert.equal(await overview.getAttribute("aria-current"), "page");
  const count = row.getByRole("cell", { name: "2", exact: true });
  await count.scrollIntoViewIfNeeded();
  const box = await count.boundingBox();
  assert.ok(box);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await checkBrowse();

  await page.locator('[data-action="select-data-table"][data-data-table-name="notes"]').click();
  await records.getByText("Other table", { exact: true }).waitFor();
  await overview.click();
  const link = row.locator("a");
  assert.equal(await link.getAttribute("href"), tableHash(sample, name));
  await link.focus();
  await page.keyboard.press("Enter");
  await checkBrowse();
  assert.deepEqual(switches, []);
  assert.equal(connectionManager.getActiveConnection().id, sample.id);
});

for (const mode of ["browse", "sheets"]) {
  test(`${mode} restores the selected table and connection from the URL after reload`, async t => {
    const { page, editor, sample, connectionManager } = await openEditor(t);
    const name = "sales #1 / EU & UK?";
    connectionManager.getActiveDatabase().exec(`
      INSERT INTO notes (title) VALUES ('Initial table');
      CREATE TABLE "${name}" (id INTEGER PRIMARY KEY, title TEXT);
      INSERT INTO "${name}" (title) VALUES ('Selected table');
    `);
    const rows = page.locator(mode === "browse" ? '[data-action="select-data-row"]' : '[data-sheet-cell]');
    async function checkSelection() {
      await waitForTableUrl(page, sample, name, mode);
      await page.locator("[data-table-scope]").getByText(name, { exact: true }).waitFor();
      await rows.getByText("Selected table", { exact: true }).waitFor();
    }

    await editor.waitFor();
    await page.goto(new URL(`#/${mode}`, page.url()).href);
    await rows.getByText("Initial table", { exact: true }).waitFor();
    await waitForTableUrl(page, sample, "notes", mode);
    await page.locator(`[data-data-table-name="${name}"]`).click();
    await checkSelection();
    await page.reload();
    await checkSelection();

    if (mode === "browse") {
      await page.goto(new URL("#/data/notes", page.url()).href);
      await waitForTableUrl(page, sample);
      await rows.getByText("Initial table", { exact: true }).waitFor();
    }
  });
}

test("a Sheets link to another connection waits for confirmation before reading the table", async t => {
  const { page, editor, sample, other, connectionManager } = await openEditor(t, { withSecondConnection: true });
  connectionManager.getActiveDatabase().exec("INSERT INTO notes (title) VALUES ('Original database')");
  await editor.waitFor();
  const switches = [];
  const reads = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (pathname === "/api/data/notes") reads.push(connectionManager.getActiveConnection().id);
    if (request.method() === "POST" && /^\/api\/connections\/(select-active|open)$/.test(pathname)) switches.push(pathname);
  });
  const target = tableHash(other, "notes", "sheets");
  await page.goto(new URL(target, page.url()).href);
  const confirm = page.locator('[data-action="switch-data-connection"]');
  await confirm.waitFor();
  assert.equal(new URL(page.url()).hash, target);
  assert.equal(connectionManager.getActiveConnection().id, sample.id);
  assert.deepEqual(switches, []);
  assert.deepEqual(reads, []);
  assert.equal(await page.locator('[data-sheet-cell], [data-action="select-data-row"]').count(), 0);

  const [response] = await Promise.all([
    waitForSuccessfulPost(page, "/api/connections/select-active"),
    confirm.click(),
  ]);
  assert.equal(response.request().postDataJSON().id, other.id);
  await page.locator('[data-sheet-cell][data-column-name="title"]').getByText("Other database", { exact: true }).waitFor();
  await waitForTableUrl(page, other, "notes", "sheets");
  assert.equal(connectionManager.getActiveConnection().id, other.id);
  assert.deepEqual(switches, ["/api/connections/select-active"]);
  assert.ok(reads.length && reads.every(id => id === other.id));
});

test("the latest table link wins while a confirmed database switch is pending", async t => {
  const { page, editor, other } = await openEditor(t, { withSecondConnection: true });
  await editor.waitFor();
  const pending = Promise.withResolvers();
  const switchUrl = "**/api/connections/select-active";
  await page.route(switchUrl, async route => {
    await pending.promise;
    await route.continue();
  });
  await page.goto(new URL(tableHash(other, "notes", "sheets"), page.url()).href);
  const confirm = page.locator('[data-action="switch-data-connection"]');
  try {
    await Promise.all([page.waitForRequest(switchUrl), confirm.click()]);
    await page.goto(new URL(tableHash(other), page.url()).href);
    await page.getByText(/open “notes” in Browse/).waitFor();
  } finally {
    pending.resolve();
  }
  await page.locator('[data-action="select-data-row"]').getByText("Other database", { exact: true }).waitFor();
  await waitForTableUrl(page, other);
});

test("the SQL editor preserves drafts and history on reload and shows committed rows in Browse", async t => {
  const { page, editor, results, execute, sample } = await openEditor(t);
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
  await waitForTableUrl(page, sample);
  await page.locator('[data-action="select-data-row"]').getByText("Morning walk", { exact: true }).waitFor();
  await page.locator('nav a[href="#/editor"]').click();
  assert.equal(await editor.inputValue(), draft);
});

test("the SQL editor opens named drafts without results and resizes real output without rerunning SQL", async t => {
  const { page, url, sample, services } = await createBrowserSession(t);
  page.setDefaultTimeout(7500);
  const title = 'Notes & "ideas"';
  const rawSql = "SELECT title FROM notes WHERE id < 0";
  const historyId = services.appStateStore.recordQueryExecution({ databaseKey: sample.id, rawSql, status: "success" });
  services.appStateStore.saveQueryHistoryItem(historyId, title, sample.id);
  const queries = [];
  page.on("request", r => {
    if (new URL(r.url()).pathname === "/api/sql/execute") queries.push(r.postDataJSON().sql);
  });
  await page.goto(url + "/#/editor");
  const editor = page.locator('[data-bind="current-query"]');
  const idle = page.getByText("No query run yet", { exact: true });
  const splitter = page.getByRole("separator", { name: "SQL editor height" });
  const height = () => editor.evaluate(input => input.getBoundingClientRect().height);
  const historyLoading = page.locator(".query-history-panel").getByText("Loading query history...", { exact: true });
  await idle.waitFor();
  const full = await height();
  assert.ok((await idle.boundingBox()).height < 48);
  assert.equal(await splitter.count(), 0);
  assert.doesNotMatch(await page.locator(".status-bar-secondary").textContent(), /no query executed/i);
  await page.locator('[data-action="open-query-history"]').click();
  const tab = page.getByRole("tab", { name: title, exact: true });
  await tab.waitFor();
  assert.equal(await tab.getAttribute("title"), title);
  assert.equal(await editor.inputValue(), rawSql);
  assert.deepEqual(queries, []);
  await editor.press("Shift+Enter");
  // The results route refreshes History and replaces the editor before it settles.
  await page.waitForURL("**/#/editor/results");
  await historyLoading.waitFor({ state: "hidden" });
  await page.locator('[data-tab="results"][aria-pressed="true"]').waitFor();
  assert.equal(await page.locator('[data-tab="results"] span').textContent(), "0");
  assert.equal(await idle.count(), 0);
  const start = await height();
  assert.ok(start < full);
  const box = await splitter.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 80);
  assert.ok(await height() > start + 70);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await height(), start);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 70);
  await page.mouse.up();
  const dragged = await height();
  assert.ok(dragged < start - 60);
  await splitter.press("ArrowDown");
  assert.ok(await height() > dragged);
  await splitter.press("ArrowUp");
  assert.equal(await height(), dragged);
  await page.locator('[data-tab="messages"]').click();
  await page.waitForURL("**/#/editor");
  await historyLoading.waitFor({ state: "hidden" });
  assert.equal(await height(), dragged);
  await page.locator('[data-action="toggle-editor-panel"]').click();
  assert.equal(await splitter.count(), 0);
  await page.locator('[data-action="toggle-editor-panel"]').click();
  assert.equal(await height(), dragged);
  await page.getByRole("button", { name: "New query tab" }).click();
  await idle.waitFor();
  await tab.click();
  assert.equal(await editor.inputValue(), rawSql);
  assert.equal(await splitter.count(), 0);
  assert.deepEqual(queries, [rawSql]);
});

test("wrapped SQL lines stay numbered and short windows reveal output after execution", async t => {
  const { page, editor, execute } = await openEditor(t, {
    beforeOpen: page => page.setViewportSize({ width: 390, height: 720 }),
  });
  const statement = "SELECT title FROM notes WHERE title LIKE 'A long title%';";
  await editor.fill(Array(20).fill(statement).join("\n\n"));
  const lines = page.locator(".query-editor-line");
  await lines.last().waitFor();
  assert.equal(await lines.count(), 39);
  assert.ok((await lines.first().boundingBox()).height > (await lines.nth(1).boundingBox()).height);
  await editor.evaluate(input => { input.scrollTop = input.scrollHeight; });
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-bind="current-query"]');
    const last = document.querySelector('.query-editor-line[data-line="39"]');
    return input.scrollTop > 0 && Math.abs(last.getBoundingClientRect().bottom - input.getBoundingClientRect().bottom) < 2;
  });

  await page.setViewportSize({ width: 844, height: 390 });
  for (const [sql, target] of [
    ["SELECT 42 AS answer", page.getByRole("cell", { name: "42" })],
    ["SELECT * FROM unknown_table", page.getByRole("alert").filter({ hasText: "unknown_table" })],
  ]) {
    await execute(sql);
    await target.waitFor();
    const bounds = await page.locator(".editor-results-surface").boundingBox();
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 390, JSON.stringify(bounds));
  }
});

test("SQL performance details use existing results and keep Messages and keyboard focus intact", async t => {
  const { formatBytes, formatExecutionTimeMs } = await import("../frontend/js/utils/format.js");
  const { page, execute, results } = await openEditor(t, {
    beforeOpen: page => page.addInitScript(() => localStorage.setItem("sqlite_hub_sql_editor_active_tab", "performance")),
  });
  page.setDefaultTimeout(7500);
  const toggle = page.locator('summary[aria-label="Performance details"]');
  const panel = page.locator(".query-performance-panel");
  const messages = page.locator('[data-action="set-editor-tab"][data-tab="messages"]');
  const requests = [];
  page.on("request", r => {
    if (new URL(r.url()).pathname.startsWith("/api/sql/")) requests.push(r.method() + " " + new URL(r.url()).pathname);
  });
  await page.getByText("No query run yet", { exact: true }).waitFor();
  assert.equal(await page.locator('[data-action="set-editor-tab"]').count(), 0);
  assert.equal(await toggle.count(), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem("sqlite_hub_sql_editor_active_tab")), "results");

  for (const [sql, returned, affected, statements, visible = returned] of [
    ["SELECT title FROM notes", 0, 0, 1],
    ["INSERT INTO notes(title) VALUES ('Morning'), ('Evening')", 0, 2, 1],
    ["UPDATE notes SET title = 'Night' WHERE title = 'Evening'", 0, 1, 1],
    ["SELECT * FROM notes", 2, 0, 1],
    ["DELETE FROM notes WHERE title = 'Night'", 0, 1, 1],
    ["SELECT 1; INSERT INTO notes(title) VALUES ('Noon'); SELECT title FROM notes;", 3, 1, 3, 2],
  ]) {
    const [response] = await Promise.all([waitForSuccessfulPost(page, "/api/sql/execute"), execute(sql)]);
    const { data } = await response.json();
    await page.locator('[data-action="execute-query"]:enabled').waitFor();
    await toggle.waitFor();
    assert.equal(await page.locator('[data-action="set-editor-tab"]').count(), 2);
    assert.equal(await results.getAttribute("aria-pressed"), "true");
    assert.equal(await results.locator("span").textContent(), String(visible));
    assert.match(await page.locator(".status-bar-secondary").textContent(), new RegExp("last query " + data.timingMs + "ms"));
    assert.ok(await panel.isHidden());
    const before = requests.length;
    await toggle.press("Enter");
    await panel.waitFor();
    assert.deepEqual(await panel.locator("dd").allTextContents(), [
      formatExecutionTimeMs(data.timingMs), String(statements), String(returned), String(affected), formatBytes(data.memoryBytes),
    ]);
    await page.keyboard.press("Escape");
    assert.ok(await panel.isHidden());
    assert.ok(await toggle.evaluate(el => el === document.activeElement));
    assert.equal(requests.length, before, "showing and hiding metrics does not query SQLite");
  }

  await messages.click();
  await page.getByText("INSERT #2", { exact: true }).waitFor();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 768 });
    await toggle.click();
    await panel.waitFor();
    assert.equal(await messages.getAttribute("aria-pressed"), "true");
    const box = await panel.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 768, JSON.stringify({ width, box }));
    assert.equal(await page.locator(".app-body").evaluate(el => el.scrollLeft), 0);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await toggle.click();
    assert.ok(await panel.isHidden());
  }

  await execute("SELECT * FROM missing_performance_table");
  await page.locator('[role="alert"]').filter({ hasText: "missing_performance_table" }).waitFor();
  await toggle.press("Space");
  await panel.getByText("Details are available after a successful run.").waitFor();
  assert.equal(await panel.locator("dd").count(), 0);
  await page.keyboard.press("Escape");
  assert.ok(await page.locator('[role="alert"]').filter({ hasText: "missing_performance_table" }).isVisible());
});

const compactEditorSize = { width: 1024, height: 768 };
const showHistory = '[data-action="toggle-query-history-panel"][data-next-value="true"]';

test("compact query history returns focus to the draft with Back to Editor or Escape", async t => {
  const { page, editor, results } = await openEditor(t, {
    beforeOpen: page => page.setViewportSize(compactEditorSize),
  });
  const show = page.locator(showHistory);
  const search = page.locator('[data-bind="query-history-search"]');
  const draft = "SELECT 42 AS answer;";
  async function checkEditor() {
    await search.waitFor({ state: "hidden" });
    await page.locator('textarea[data-bind="current-query"]:focus').waitFor();
    assert.equal(await editor.inputValue(), draft);
    assert.deepEqual(await editor.evaluate(input => [input.selectionStart, input.selectionEnd]), [7, 9]);
  }

  await show.waitFor();
  assert.equal(await search.isVisible(), false);
  await editor.fill(draft);
  await editor.evaluate(input => input.setSelectionRange(7, 9));
  await show.click();
  await search.waitFor();
  assert.equal(await editor.isVisible(), false);
  await page.getByRole("button", { name: "Back to Editor", exact: true }).click();
  await checkEditor();

  await show.click();
  await search.fill("answer");
  assert.equal(await search.inputValue(), "answer");
  await page.keyboard.press("Escape");
  await search.waitFor();
  assert.equal(await search.inputValue(), "");
  await page.keyboard.press("Escape");
  await checkEditor();
  await editor.click();
  const [response] = await Promise.all([
    waitForSuccessfulPost(page, "/api/sql/execute"),
    page.locator('[data-action="execute-query"]').click(),
  ]);
  assert.equal(response.request().postDataJSON().sql, draft);
  await page.locator('[data-action="execute-query"]:enabled').waitFor();
  await results.click();
  await page.getByRole("cell", { name: "42", exact: true }).waitFor();

  await show.click();
  await page.locator('.query-history-actions-menu summary').click();
  await page.keyboard.press("Escape");
  await search.waitFor();
  assert.equal(await page.locator(".query-history-actions-menu[open]").count(), 0);
  await page.locator('.query-history-item-hit').first().click();
  const notes = page.locator('[data-form="save-query-history-notes"] textarea');
  await notes.waitFor();
  await page.keyboard.press("Escape");
  await notes.waitFor({ state: "hidden" });
  await page.locator('.query-history-item-hit:focus').waitFor();
  await search.waitFor();
  await page.keyboard.press("Escape");
  await page.locator('textarea[data-bind="current-query"]:focus').waitFor();
  await page.getByRole("cell", { name: "42", exact: true }).waitFor();
});

test("compact history starts closed on resize and reload without changing the desktop preference", async t => {
  const { page } = await openEditor(t);
  const wide = page.viewportSize();
  const show = page.locator(showHistory);
  const hide = page.locator('.query-editor-toolbar [data-action="toggle-query-history-panel"][data-next-value="false"]');
  const search = page.locator('[data-bind="query-history-search"]');
  async function checkClosed() {
    await show.waitFor();
    await search.waitFor({ state: "hidden" });
  }

  await hide.click();
  await show.click();
  await search.waitFor();
  await page.setViewportSize(compactEditorSize);
  await checkClosed();
  await show.click();
  await page.getByRole("button", { name: "Back to Editor", exact: true }).click();
  await checkClosed();
  await page.setViewportSize(wide);
  await search.waitFor();

  await page.setViewportSize(compactEditorSize);
  await show.click();
  await search.waitFor();
  await page.reload();
  await checkClosed();
  await page.setViewportSize(wide);
  await search.waitFor();

  await hide.click();
  await checkClosed();
  await page.setViewportSize(compactEditorSize);
  await show.click();
  await page.getByRole("button", { name: "Back to Editor", exact: true }).waitFor();
  await page.setViewportSize(wide);
  await checkClosed();
  await page.reload();
  await checkClosed();
});

test("resizing preserves history notes and reopening a query reveals a collapsed SQL editor", async t => {
  const { page, editor, execute } = await openEditor(t);
  const sql = "SELECT 12 AS total;";
  await execute(sql);
  await page.locator('[data-action="execute-query"]:enabled').waitFor();
  await page.locator('.query-history-item-hit').first().click();
  const notes = page.locator('[data-form="save-query-history-notes"] textarea');
  await notes.fill("Unsaved note");
  await page.setViewportSize(compactEditorSize);
  await page.locator(showHistory).waitFor();
  assert.equal(await notes.inputValue(), "Unsaved note");
  await page.locator('[data-action="clear-query-history-selection"]').click();
  await editor.fill("SELECT 24;");
  await page.locator('[data-action="toggle-editor-panel"]').click();
  await editor.waitFor({ state: "hidden" });
  await page.locator(showHistory).click();
  await page.locator('.query-history-panel [data-action="open-query-history"]').first().click();
  await page.locator('textarea[data-bind="current-query"]:focus').waitFor();
  assert.equal(await editor.inputValue(), sql);
  assert.equal(await page.locator('.query-history-panel').count(), 0);
});

test("the Workspace arrow toggles without navigation and its link reopens the last child", async t => {
  const { page, editor } = await openEditor(t);
  const draft = "SELECT title FROM notes;";
  await editor.fill(draft);
  const url = page.url();
  const selector = 'nav button[data-action="toggle-sidebar-group"][data-group="workspace"]';
  const toggle = page.locator(selector);
  const controls = await toggle.getAttribute("aria-controls");
  assert.ok(controls);
  const submenu = page.locator(`[id="${controls}"]`);
  async function checkToggle(expanded) {
    await page.locator(`${selector}:focus[aria-expanded="${expanded}"]`).waitFor();
    await submenu.waitFor({ state: expanded ? "visible" : "hidden" });
    assert.equal(page.url(), url);
    assert.equal(await editor.inputValue(), draft);
  }

  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await toggle.click();
  await checkToggle(true);
  await page.keyboard.press("Enter");
  await checkToggle(false);
  await page.keyboard.press("Space");
  await checkToggle(true);
  await page.keyboard.press("Tab");
  await submenu.locator('a[href="#/backups"]:focus').waitFor();
  await page.keyboard.press("Escape");
  await checkToggle(false);

  await page.keyboard.press("ArrowRight");
  await submenu.locator('a[href="#/backups"]:focus').waitFor();
  await page.keyboard.press("ArrowLeft");
  await checkToggle(false);

  await toggle.click();
  await submenu.locator('a[href="#/backups"]').click();
  await page.waitForURL("**/#/backups");
  const backups = page.locator('[data-action="refresh-backups"]');
  await backups.waitFor();
  await page.locator('nav a[href="#/editor"]').click();
  assert.equal(await editor.inputValue(), draft);
  await page.locator('nav a[data-group="workspace"]').click();
  await page.waitForURL("**/#/backups");
  await backups.waitFor();
  await page.setViewportSize({ width: 1024, height: 480 });
  await toggle.click();
  await submenu.waitFor({ state: "hidden" });
  assert.ok(page.url().endsWith("#/backups"));
  await backups.waitFor();
  for (const button of await page.locator('nav button[data-action="toggle-sidebar-group"]').all()) {
    await button.click();
  }
  const expandedGroups = await page.locator('nav button[aria-expanded="true"]').evaluateAll(
    buttons => buttons.map(button => button.dataset.group),
  );
  assert.deepEqual(expandedGroups, ["data", "schema", "insights", "workspace"]);
  await page.locator('nav a[href="#/settings"]').focus();
  assert.ok(await page.locator('nav.sidebar-links').evaluate(nav => nav.scrollTop > 0));
  assert.ok(await page.locator(".sidebar-footer-card").evaluate(card => card.getBoundingClientRect().bottom <= innerHeight));
});

async function openNotesInSqlEditor(page, sample) {
  const executions = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/sql/execute") executions.push(request.postData());
  });
  await page.locator('nav a[data-group="data"]').click();
  await waitForTableUrl(page, sample);
  await page.locator('summary[title="Open notes"]').click();
  await page.locator('[data-action="open-table-in-sql-editor"][data-table-name="notes"]').click();
  await page.waitForURL("**/#/editor");
  return executions;
}

test("opening a table preserves SQL drafts, tab titles and the selected tab across reloads and databases", async t => {
  const { page, editor, sample, other } = await openEditor(t, { withSecondConnection: true });
  const tabs = page.locator('[data-action="select-editor-query-tab"]');
  const draft = "SELECT 'First draft' AS original;";
  const tableSql = 'SELECT * FROM "notes";';
  const otherDraft = "SELECT 'Other draft' AS separate;";
  async function checkSampleTabs(activeIndex) {
    assert.equal(await editor.inputValue(), activeIndex === 0 ? draft : tableSql);
    assert.equal(await tabs.count(), 2);
    for (const [index, title] of ["Query 1", "notes"].entries()) {
      const tab = tabs.nth(index);
      assert.equal(await tab.getAttribute("aria-selected"), String(index === activeIndex));
      assert.equal(await tab.getByText(title, { exact: true }).isVisible(), true);
    }
  }
  async function switchDatabase(connection) {
    await page.locator(".sidebar-db-picker summary").click();
    await page.locator(`.sidebar-db-picker [data-connection-id="${connection.id}"]`).click();
    await page.waitForURL("**/#/overview");
    await editor.waitFor({ state: "detached" });
    await page.locator("#status-bar .status-bar-text").filter({ hasText: connection.label }).waitFor();
    await page.locator('nav a[href="#/editor"]').click();
    await page.waitForURL("**/#/editor");
  }

  await editor.fill(draft);
  const executions = await openNotesInSqlEditor(page, sample);
  await checkSampleTabs(1);
  await page.reload();
  await checkSampleTabs(1);
  await tabs.first().click();
  await checkSampleTabs(0);
  await page.reload();
  await checkSampleTabs(0);

  await switchDatabase(other);
  assert.equal(await editor.inputValue(), "");
  assert.equal(await tabs.count(), 1);
  await editor.fill(otherDraft);
  await switchDatabase(sample);
  await checkSampleTabs(0);
  await tabs.last().click();
  await checkSampleTabs(1);
  await switchDatabase(other);
  assert.equal(await editor.inputValue(), otherDraft);
  assert.equal(await tabs.count(), 1);
  assert.deepEqual(executions, []);
});

test("new SQL tabs focus a blank editor from results and from the collapsed Editor menu", async t => {
  const sql = "SELECT 42 AS answer";
  const { page, editor, posts } = await openQueryResults(t, sql);
  const tabs = page.getByRole("tablist", { name: "SQL editor tabs" }).getByRole("tab");
  const plus = page.getByRole("button", { name: "New query tab", exact: true });
  const focusedEditor = page.locator('textarea[data-bind="current-query"]:focus');

  await plus.click();
  await page.waitForURL("**/#/editor");
  await focusedEditor.waitFor();
  assert.equal(await editor.inputValue(), "");
  assert.equal(await tabs.count(), 2);
  assert.equal(await tabs.last().getAttribute("aria-selected"), "true");
  await tabs.last().getByText("Query 2", { exact: true }).waitFor();

  await page.locator('[data-action="toggle-editor-panel"]').click();
  await editor.waitFor({ state: "detached" });
  await page.locator('summary[aria-label="Editor actions"]').click();
  await page.getByRole("menuitem", { name: /New tab/ }).press("Enter");
  await focusedEditor.waitFor();
  assert.equal(await editor.inputValue(), "");
  assert.equal(await tabs.count(), 3);
  await tabs.last().getByText("Query 3", { exact: true }).waitFor();
  await page.keyboard.type("SELECT 3");
  await tabs.first().click();
  assert.equal(await editor.inputValue(), sql);
  await tabs.last().click();
  assert.equal(await editor.inputValue(), "SELECT 3");
  assert.deepEqual(posts, []);
});

test("closing SQL tabs preserves active results, restores a draft and saves the open tabs", async t => {
  const { page, editor, sample, execute, results } = await openEditor(t);
  const tabs = page.locator('[data-action="select-editor-query-tab"]');
  const closeDraft = page.getByRole("button", { name: "Close tab Query 1", exact: true });
  const closeNotes = page.getByRole("button", { name: "Close tab notes", exact: true });
  const draft = "SELECT 'First draft' AS original;";
  await editor.fill(draft);
  const executions = await openNotesInSqlEditor(page, sample);
  await Promise.all([waitForSuccessfulPost(page, "/api/sql/execute"), execute("SELECT 42 AS answer")]);
  await page.locator('[data-action="execute-query"]:enabled').waitFor();
  await results.click();
  await page.waitForURL("**/#/editor/results");
  const answer = page.getByRole("cell", { name: "42", exact: true });
  await answer.waitFor();
  await closeDraft.click();
  assert.ok(page.url().endsWith("#/editor/results"));
  assert.equal(await tabs.count(), 1);
  assert.equal(await editor.inputValue(), "SELECT 42 AS answer");
  assert.equal(await answer.isVisible(), true);

  await page.locator('summary[aria-label="Editor actions"]').click();
  await page.locator('[data-action="reopen-closed-editor-query-tab"]').click();
  await page.waitForURL("**/#/editor");
  assert.equal(await editor.inputValue(), draft);
  assert.equal(await tabs.count(), 2);
  await closeDraft.press("Enter");
  await page.locator('textarea[data-bind="current-query"]:focus').waitFor();
  assert.equal(await editor.inputValue(), "SELECT 42 AS answer");
  await page.reload();
  await closeNotes.waitFor();
  assert.equal(await tabs.count(), 1);
  await closeNotes.click();
  assert.equal(await editor.inputValue(), "");
  assert.equal(await tabs.count(), 1);
  assert.equal(executions.length, 1);
});

test("opening a table from Browse reuses the empty SQL tab", async t => {
  const { page, editor, sample } = await openEditor(t);
  const tabs = page.locator('[data-action="select-editor-query-tab"]');
  assert.equal(await editor.inputValue(), "");
  const id = await tabs.getAttribute("data-tab-id");
  assert.ok(id);
  const executions = await openNotesInSqlEditor(page, sample);
  assert.equal(await editor.inputValue(), 'SELECT * FROM "notes";');
  assert.equal(await tabs.count(), 1);
  assert.equal(await tabs.getAttribute("data-tab-id"), id);
  assert.equal(await tabs.getAttribute("aria-selected"), "true");
  await tabs.getByText("notes", { exact: true }).waitFor();
  assert.deepEqual(executions, []);
});

test("query export keeps displayed rows separate from a modified single-line SQL draft", async t => {
  const original = "SELECT 1 AS wert";
  const draft = "SELECT 2 AS wert";
  const { page, editor, posts } = await openQueryResults(t, original);
  const modified = page.locator("[data-query-modified]");
  const openExport = page.locator('[data-action="open-query-export-modal"]');
  await modified.waitFor({ state: "hidden" });
  await editor.fill(draft);
  await modified.waitFor();
  await editor.fill(original);
  await modified.waitFor({ state: "hidden" });
  await editor.fill(draft);
  await modified.waitFor();
  await page.getByRole("cell", { name: "1", exact: true }).waitFor();

  await openExport.click();
  await checkExportSource(page, "displayed");
  await page.locator("[data-query-export-modified]").waitFor();
  const form = page.locator('[data-form="query-export"]');
  const submit = form.locator('button[type="submit"]');
  assert.equal((await submit.textContent()).trim(), "Export 1 row");
  assert.equal(await downloadCsv(page), "wert\n1");
  assert.deepEqual(posts, []);

  await openExport.click();
  const filename = form.locator('input[name="filename"]');
  const format = form.locator('select[name="format"]');
  assert.deepEqual(await format.locator("option").evaluateAll(options => options.map(o => o.value)),
    ["csv", "tsv", "md", "json", "parquet"]);
  await filename.fill("custom.csv");
  await format.selectOption("json");
  const example = form.locator("[data-query-export-example] pre");
  assert.deepEqual(JSON.parse(await example.textContent()), [{ id: 1, city: "Oslo" }]);
  assert.equal(await filename.inputValue(), "custom.json");
  await page.locator('[data-action="set-query-export-source"][data-source="run"]').click();
  await checkExportSource(page, "run");
  await page.locator('[data-action="set-query-export-source"][data-source="run"]:focus').waitFor();
  assert.equal(await format.inputValue(), "json");
  assert.deepEqual(JSON.parse(await example.textContent()), [{ id: 1, city: "Oslo" }]);
  assert.equal(await filename.inputValue(), "custom.json");
  assert.equal((await submit.textContent()).trim(), "Run query & export JSON");
  await format.selectOption("csv");
  assert.equal(await filename.inputValue(), "custom.csv");
  assert.equal((await submit.textContent()).trim(), "Run query & export CSV");
  await filename.focus();
  await page.keyboard.down("Enter");
  assert.ok(await submit.evaluate(button => button.matches(":focus")));
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  assert.deepEqual(posts, []);
  assert.equal(await downloadDraftCsv(page, draft), "wert\n2");
  assert.deepEqual(posts, ["/api/export/query.csv"]);

  await editor.fill("");
  await openExport.click();
  await checkExportSource(page, "displayed");
  assert.ok(await page.locator('[data-action="set-query-export-source"][data-source="run"]').isDisabled());
  assert.equal(await downloadCsv(page), "wert\n1");
  assert.deepEqual(posts, ["/api/export/query.csv"]);
});

test("displayed query CSV follows the visible sort order without re-running unchanged SQL", async t => {
  const { page, posts } = await openQueryResults(t, "SELECT 2 AS wert UNION ALL SELECT 1");
  const firstRow = page.locator("table.data-table tbody tr:first-child");
  await firstRow.getByRole("cell", { name: "2", exact: true }).waitFor();
  await page.locator('[data-action="sort-editor-results-column"][data-column-name="wert"]').click();
  await firstRow.getByRole("cell", { name: "1", exact: true }).waitFor();
  await page.locator('[data-action="open-query-export-modal"]').click();
  await checkExportSource(page, "displayed");
  assert.equal(await downloadCsv(page), "wert\n1\n2");
  assert.deepEqual(posts, []);
});

test("query export distinguishes a limited preview from a single full run even on repeated submit", async t => {
  const sql = `WITH RECURSIVE seq(n) AS (
    VALUES (1) UNION ALL SELECT n + 1 FROM seq WHERE n < 5001
  ) SELECT n FROM seq ORDER BY n`;
  const { page, posts } = await openQueryResults(t, sql);
  const open = page.locator('[data-action="open-query-export-modal"]');
  const form = page.locator('[data-form="query-export"]');
  await open.click();
  await checkExportSource(page, "displayed");
  assert.match(await form.innerText(), /preview.*5,000/i);
  assert.equal((await form.locator('button[type="submit"]').textContent()).trim(), "Export 5,000 rows");
  const preview = (await downloadCsv(page)).split("\n");
  assert.equal(preview.length, 5001);
  assert.equal(preview.at(-1), "5000");
  assert.deepEqual(posts, []);

  await open.click();
  await form.locator('[data-source="run"]').click();
  await form.locator('select[name="format"]').selectOption("json");
  await form.locator('input[name="filename"]').fill("complete.json");
  assert.deepEqual(posts, []);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    form.evaluate(node => {
      node.requestSubmit();
      // Submitting may have replaced the form with its busy state.
      document.querySelector('[data-form="query-export"]').requestSubmit();
    }),
  ]);
  await form.waitFor({ state: "detached" });
  assert.equal(download.suggestedFilename(), "complete.json");
  const rows = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
  assert.equal(rows.length, 5001);
  assert.equal(rows.at(-1).n, 5001);
  assert.deepEqual(posts, ["/api/export/query.json"]);
});

async function scrollSqlResults(page, fraction) {
  // Opening Results also refreshes Query History, which can replace the grid.
  // Read and scroll the live element together to avoid a detached handle.
  await page.locator(".query-history-panel").getByText("Loading query history...", { exact: true })
    .waitFor({ state: "detached" });
  return page.evaluate(position => {
    const grid = document.querySelector("[data-virtual-results]");
    const width = grid.querySelector("[data-result-row] td:last-child").offsetWidth;
    grid.scrollTop = position * (grid.scrollHeight - grid.querySelector("thead").offsetHeight);
    return width;
  }, fraction);
}

test("virtual SQL results restore the edited row and export every sorted row", async t => {
  const { page, posts } = await openQueryResults(t, `
    WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM seq WHERE id < 5000)
    INSERT INTO notes (id, title) SELECT id, 'Note ' || id FROM seq;
    SELECT id, title FROM notes ORDER BY id DESC;
  `);
  const scroller = page.locator("[data-virtual-results]");
  const rows = scroller.locator("tbody tr[data-result-row]");
  const row = index => scroller.locator(`tr[data-result-row][data-action="select-editor-row"][data-row-index="${index}"]`);
  const first = row(0);
  const last = row(4999);
  await first.getByText("Note 5000", { exact: true }).waitFor();
  const firstCount = await rows.count();
  assert.ok(firstCount < 50);
  assert.equal(await last.count(), 0);

  await scrollSqlResults(page, 1);
  await last.getByText("Note 1", { exact: true }).waitFor();
  const lastCount = await rows.count();
  assert.ok(lastCount < 50);
  t.diagnostic(`SQL grid with 5000 rows mounted ${firstCount} data rows at the start and ${lastCount} at the end`);
  assert.equal(await first.count(), 0);
  await last.focus();
  for (const [key, index] of [["ArrowUp", 4998], ["ArrowDown", 4999], ["Home", 0], ["End", 4999]]) {
    await page.keyboard.press(key);
    await row(index).and(page.locator(":focus")).waitFor();
  }
  await page.keyboard.down("Enter");
  await page.locator('[data-action="clear-editor-row-selection"]:focus').waitFor();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  const title = page.locator('#app-panel [data-row-editor-column-name="title"] [data-row-editor-value-source]');
  assert.equal(await title.inputValue(), "Note 1");
  await title.fill("Unsaved edit");
  await last.waitFor();
  await scrollSqlResults(page, 0);
  await first.waitFor();
  assert.equal(await last.count(), 0);
  assert.equal(await title.inputValue(), "Unsaved edit");
  assert.ok(await title.evaluate(field => field === document.activeElement));
  await page.keyboard.press("Escape");
  await page.locator("#app-panel [data-escape-warning]").waitFor();
  await page.keyboard.press("Escape");
  await title.waitFor({ state: "detached" });
  await last.and(page.locator(":focus")).waitFor();
  await last.getByText("Note 1", { exact: true }).waitFor();

  const focusedRow = await last.elementHandle();
  await scrollSqlResults(page, 0);
  await first.waitFor();
  assert.ok(await focusedRow.evaluate(node => node === document.activeElement));
  await page.keyboard.press("Home");
  await first.and(page.locator(":focus")).waitFor();
  await last.waitFor({ state: "detached" });
  await scroller.locator('[data-action="sort-editor-results-column"][data-column-name="id"]').click();
  await first.getByText("Note 1", { exact: true }).waitFor();
  assert.ok(await rows.count() < 50);
  const ids = Array.from({ length: 5000 }, (_, i) => i + 1);
  await page.locator('[data-action="open-query-export-modal"]').click();
  await checkExportSource(page, "displayed");
  assert.deepEqual((await downloadCsv(page)).split("\n"), ["id,title", ...ids.map(id => `${id},Note ${id}`)]);

  const menu = scroller.locator('[data-result-column-header][data-column-name="id"] [data-copy-column-menu]');
  await menu.locator("summary").click();
  await menu.locator('[data-copy-mode="column"]').click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator('[data-form="copy-column"] button[value="export"]').click(),
  ]);
  assert.equal(fs.readFileSync(await download.path(), "utf8"), ids.map(id => `"${id}"`).join(","));
  assert.deepEqual(posts, []);
});

test("virtual SQL results refresh an edited row outside the initial window", async t => {
  const { page, sample } = await openQueryResults(t, `
    WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM seq WHERE id < 250)
    INSERT INTO notes (id, title) SELECT id, 'Note ' || id FROM seq;
    SELECT id, title FROM notes ORDER BY id;
  `);
  const scroller = page.locator("[data-virtual-results]");
  await scrollSqlResults(page, 1);
  const last = scroller.locator('[data-result-row][data-row-index="249"]');
  await last.click();
  await last.locator('td').first().waitFor();
  assert.equal(await last.getAttribute("aria-current"), "true");
  await page.locator('#app-panel [data-row-editor-column-name="title"] [data-row-editor-value-source]').fill("Changed");
  await page.locator('button[form="save-editor-row-panel-form"]').click();
  await page.locator('[data-form="apply-row-update-preview"] button[type="submit"]').click();
  await last.getByText("Changed", { exact: true }).waitFor();
  assert.equal(committedTitles(sample).at(-1), "Changed");
  await scrollSqlResults(page, 0);
  await scroller.locator('[data-result-row][data-row-index="0"]').waitFor();
  await last.waitFor({ state: "detached" });
  await scrollSqlResults(page, 1);
  await last.getByText("Changed", { exact: true }).waitFor();
});

test("virtual read-only results wrap long values and keep the next row visible on keyboard navigation", async t => {
  const { page } = await openQueryResults(t, `
    WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM seq WHERE id < 500)
    SELECT id, CASE WHEN id = 251 THEN hex(zeroblob(1000)) ELSE 'short' END AS title FROM seq;
  `);
  const scroller = page.locator("[data-virtual-results]");
  const row = index => scroller.locator(`[data-result-row][data-row-index="${index}"]`);
  const width = await scrollSqlResults(page, 0.5);
  assert.ok(width > 0);
  const long = row(250);
  await long.waitFor();
  assert.equal(await long.getAttribute("data-action"), null);
  assert.equal((await long.locator("td").last().innerText()).trim(), "0".repeat(2000));
  assert.equal(await long.locator("td").last().evaluate(cell => cell.offsetWidth), width);
  assert.ok(await long.evaluate(node => node.offsetHeight > node.nextElementSibling.offsetHeight));
  await long.focus();
  await page.keyboard.press("ArrowDown");
  await row(251).and(page.locator(":focus")).waitFor();
  await row(251).evaluate(node => {
    const scroll = node.closest("[data-virtual-results]");
    const bounds = node.getBoundingClientRect();
    if (bounds.top < scroll.querySelector("thead").getBoundingClientRect().bottom - 1 ||
        bounds.bottom > scroll.getBoundingClientRect().bottom + 1) throw new Error("Focused row outside result viewport");
  });
  await page.keyboard.press("End");
  await row(499).and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Home");
  await row(0).and(page.locator(":focus")).waitFor();
});

const phoneSize = { width: 390, height: 720 };

test("Settings Information copies the visible CLI command and distinguishes release checks, errors and retries", async t => {
  const { page, url } = await createBrowserSession(t, { sampleFile: null });
  page.setDefaultTimeout(7500);
  const currentVersion = require("../package.json").version;
  const major = Number(currentVersion.split(".")[0]);
  const newer = `${major + 1}.0.0`;
  const older = `${major - 1}.0.0`;
  const release = version => `https://www.npmjs.com/package/sqlite-hub/v/${version}`;
  let latestVersion = newer;
  let checks = 0;
  await page.route("**/api/settings/version-check", route => {
    checks++;
    if (!latestVersion) return route.fulfill({ status: 502, json: {
      success: false, error: { code: "VERSION_CHECK_FAILED", message: "Offline" },
    } });
    return route.fulfill({ json: { success: true, data: {
      currentVersion, latestVersion, updateAvailable: latestVersion === newer, releaseUrl: release(latestVersion),
    } } });
  });
  await page.addInitScript(() => {
    window.copiedCommands = [];
    Object.defineProperty(navigator, "clipboard", { value: {
      async writeText(command) {
        if (window.copiedCommands.length) throw new DOMException("Denied", "NotAllowedError");
        window.copiedCommands.push(command);
      },
    } });
  });

  await page.goto(url + "/#/settings");
  const info = page.locator(".settings-information");
  const check = info.locator('[data-action="check-app-version"]');
  const link = info.getByRole("link", { name: "Open release" });
  async function expectRelease(status) {
    await info.getByText(status).waitFor();
    await info.getByText("Latest release", { exact: true }).waitFor();
    assert.ok((await info.innerText()).includes(latestVersion));
  }
  await expectRelease("Update available.");
  assert.equal(checks, 1);
  assert.equal(await link.getAttribute("href"), release(newer));
  assert.ok(await info.getByRole("button", { name: "Check for updates" }).isVisible());

  const command = info.locator("code[data-cli-command]");
  const copy = info.locator('[data-action="copy-cli-command"]');
  const visible = await command.innerText();
  assert.equal(visible, "sqlite-hub serve --port 4181");
  await copy.press("Enter");
  await page.waitForFunction(() => window.copiedCommands.length > 0);
  assert.deepEqual(await page.evaluate(() => window.copiedCommands), [visible]);
  await copy.click();
  await page.getByText(/Could not copy/i).waitFor();

  latestVersion = null;
  await check.click();
  await info.getByText(/Could not check for updates/i).waitFor();
  assert.equal(await link.isVisible(), false);
  await check.and(page.locator(":focus")).waitFor();
  await page.setViewportSize(phoneSize);
  latestVersion = older;
  await check.press("Enter");
  await expectRelease("Your installed version is newer.");
  await page.locator("#toast-root").getByText("Your installed version is newer.", { exact: true }).waitFor();
  await check.and(page.locator(":focus")).waitFor();
  assert.equal(await info.getByText(/Could not check for updates/i).isVisible(), false);
  latestVersion = currentVersion;
  await check.click();
  await expectRelease(/up to date/i);
  assert.equal(checks, 4);
  assert.ok(await info.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await page.setViewportSize({ width: 320, height: 720 });
  const website = info.getByRole("link", { name: "Website" });
  const github = info.getByRole("link", { name: "GitHub" });
  assert.equal((await website.boundingBox()).y, (await github.boundingBox()).y);
  assert.ok(await info.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
});

test("mobile navigation opens the sidebar for Browse, Settings and the database picker", async t => {
  const { page, editor, sample, other, connectionManager } = await openEditor(t, {
    withSecondConnection: true,
    beforeOpen: page => page.setViewportSize(phoneSize),
  });
  const selector = '[data-action="toggle-mobile-navigation"]';
  const toggle = page.locator(selector);
  const sidebar = page.locator("#sidebar");
  async function checkNavigation(open) {
    await page.locator(`${selector}[aria-expanded="${open}"]`).waitFor();
    await sidebar.waitFor({ state: open ? "visible" : "hidden" });
  }
  async function openNavigation() {
    await checkNavigation(false);
    await toggle.click();
    await checkNavigation(true);
  }

  await editor.waitFor();
  assert.equal(await toggle.getAttribute("aria-controls"), "sidebar");
  await openNavigation();
  await page.keyboard.press("Escape");
  await page.locator(`${selector}:focus`).waitFor();
  assert.ok(page.url().endsWith("#/editor"));

  await openNavigation();
  await sidebar.locator('a[data-group="data"]').click();
  await waitForTableUrl(page, sample);
  await page.locator("[data-table-scope]").waitFor();
  await openNavigation();
  await sidebar.locator('a[href="#/settings"]').click();
  await page.waitForURL("**/#/settings");
  await page.locator('nav[aria-label="Settings sections"]').waitFor();

  await openNavigation();
  await checkMenuEscape(page, sidebar.locator(".sidebar-db-picker"));
  await checkNavigation(true);
  await sidebar.locator(".sidebar-db-picker summary").click();
  await Promise.all([
    waitForSuccessfulPost(page, "/api/connections/select-active"),
    sidebar.locator(`.sidebar-db-picker [data-connection-id="${other.id}"]`).click(),
  ]);
  await page.waitForURL("**/#/overview");
  await checkNavigation(false);
  assert.equal(connectionManager.getActiveConnection().id, other.id);
});

for (const size of [phoneSize, { width: 768, height: 800 }]) {
  test(`Browse at ${size.width}×${size.height} keeps filters, actions and rows reachable`, async t => {
    const { page, editor, sample } = await openEditor(t, {
      beforeOpen(page, db) {
        db.exec(`
          CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT);
          INSERT INTO tasks (title) VALUES ('keep this'), ('outside');
        `);
        return page.setViewportSize(size);
      },
    });
    const tasks = page.locator('[data-action="select-data-table"][data-data-table-name="tasks"]');
    const rows = page.locator('[data-action="select-data-row"]');
    const filter = page.locator('[data-action="toggle-data-filter"]');
    const column = page.locator('[data-bind="data-search-column"]');
    const operator = page.locator('[data-bind="data-filter-operator"]');
    const query = page.locator('[data-bind="data-search-query"]');
    const actions = page.locator('summary[title="Table actions"]');
    async function checkControl(control) {
      await control.waitFor();
      const box = await control.boundingBox();
      assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width &&
        box.y + box.height <= size.height, `${control} outside viewport: ${JSON.stringify(box)}`);
      await control.click({ trial: true });
    }

    await editor.waitFor();
    await page.goto(new URL("#/browse", page.url()).href);
    await waitForTableUrl(page, sample);
    await filter.waitFor();
    assert.equal(await tasks.isVisible(), false);
    await page.locator('[data-action="toggle-data-tables"]').click();
    await tasks.click();
    await waitForTableUrl(page, sample, "tasks");
    await rows.getByText("outside", { exact: true }).waitFor();
    await tasks.waitFor({ state: "hidden" });
    await checkControl(page.locator('select[data-bind="data-page-size"]'));

    await actions.click();
    for (const action of ["open-generate-data-modal", "open-data-export-modal", "duplicate-data-table", "refresh-view"]) {
      await checkControl(page.locator(`details[open] [data-action="${action}"]`));
    }
    await page.keyboard.press("Escape");
    assert.equal(await query.isVisible(), false);
    await filter.click();
    for (const control of [column, operator, query]) await checkControl(control);
    await column.selectOption("title");
    await query.fill("keep");
    const scope = page.locator("[data-table-scope]").filter({ hasText: /1 of 2 rows/i });
    await scope.waitFor();
    await filter.click();
    await query.waitFor({ state: "hidden" });
    await scope.getByText("title contains keep", { exact: true }).waitFor();
    assert.equal(await rows.count(), 1);
    await scope.locator('[data-action="clear-data-filter"]').click();
    await rows.getByText("outside", { exact: true }).waitFor();
    assert.equal(await rows.count(), 2);

    const point = await rows.getByText("keep this", { exact: true }).evaluate(cell => {
      const row = cell.closest("tr").getBoundingClientRect();
      const clip = cell.closest("[data-table-horizontal-scroll]").getBoundingClientRect();
      const left = Math.max(row.left, clip.left, 0);
      const right = Math.min(row.right, clip.right, innerWidth);
      const top = Math.max(row.top, clip.top, 0);
      const bottom = Math.min(row.bottom, clip.bottom, innerHeight);
      if (right <= left || bottom - top < row.height - 1) return null;
      return { x: (left + right) / 2, y: (top + bottom) / 2 };
    });
    assert.ok(point, "A complete row should fit below the header before scrolling");
    await page.mouse.click(point.x, point.y);
    const title = page.locator('[data-row-editor-column-name="title"] [data-row-editor-value-source]');
    await title.click({ trial: true });
    assert.equal(await title.inputValue(), "keep this");
    await checkControl(page.locator('[data-browse-row-editor] [data-action="copy-row-key"]'));
    await page.keyboard.press("Escape");
    await title.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await tasks.waitFor();
    await column.waitFor();
    await actions.waitFor({ state: "hidden" });
    await page.locator('[data-action="open-data-export-modal"]').waitFor();
  });
}

test("Browse moves one tab stop between rows and restores it when the Row Editor closes", async t => {
  const { page, editor, connectionManager } = await openEditor(t);
  connectionManager.getActiveDatabase().exec(`
    WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM seq WHERE id < 36)
    INSERT INTO notes (id, title) SELECT id, 'Note ' || id FROM seq;
  `);
  const row = 'tbody [data-action="select-data-row"]';
  const rows = page.locator(row);
  const title = page.locator('#app-panel [data-row-editor-column-name="title"] [data-row-editor-value-source]');
  async function checkFocus(number) {
    await page.locator(`${row}[tabindex="0"]:focus`).getByText(`Note ${number}`, { exact: true }).waitFor();
    assert.equal(await page.locator(`${row}[tabindex="0"]`).count(), 1);
  }

  await editor.waitFor();
  await page.locator('nav a[data-group="data"]').click();
  await rows.first().getByText("Note 1", { exact: true }).waitFor();
  await page.locator('[data-action="sort-data-column"][data-column-name="title"]').focus();
  await page.keyboard.press("Tab");
  await checkFocus(1);
  await page.keyboard.press("ArrowUp");
  await checkFocus(1);
  await page.keyboard.press("ArrowDown");
  await checkFocus(2);
  await page.keyboard.press("Tab");
  assert.equal(await page.locator("tbody :focus").count(), 0);
  await page.keyboard.press("Shift+Tab");
  await checkFocus(2);
  await page.keyboard.press("ArrowUp");
  await checkFocus(1);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.locator("#app-panel:focus-within").waitFor();
  assert.equal(await title.inputValue(), "Note 2");
  await page.keyboard.press("Escape");
  await title.waitFor({ state: "hidden" });
  await checkFocus(2);
  assert.equal(await page.locator(`${row}.is-selected`).count(), 0);
  assert.equal(await page.locator(`${row}[aria-current="true"]`).count(), 0);

  for (let i = 2; i < 30; i++) await page.keyboard.press("ArrowDown");
  await checkFocus(30);
  await page.waitForFunction(() => {
    const focused = document.querySelector('[data-action="select-data-row"]:focus');
    const scroller = focused?.closest("[data-table-horizontal-scroll]");
    if (!scroller?.scrollTop) return false;
    const rect = focused.getBoundingClientRect();
    return rect.top >= scroller.querySelector("th").getBoundingClientRect().bottom - 1 &&
      rect.bottom <= scroller.getBoundingClientRect().bottom + 1;
  });
  await rows.getByText("Note 29", { exact: true }).click();
  assert.equal(await title.inputValue(), "Note 29");
  await page.locator('[data-action="clear-data-row-selection"]').click();
  await title.waitFor({ state: "hidden" });
  await checkFocus(29);
});

test("Browse identifies the active record, copies its key and shows field details on focus", async t => {
  const { page, url, sample, connectionManager } = await createBrowserSession(t);
  connectionManager.getActiveDatabase().exec(`
    ALTER TABLE notes ADD COLUMN body TEXT;
    INSERT INTO notes VALUES (0, 'First', '\nLine one\nLine two'), (7, 'Second', '');
    CREATE TABLE sites (region TEXT, code INTEGER, canonical_name TEXT, PRIMARY KEY (region, code)) WITHOUT ROWID;
    INSERT INTO sites VALUES ('West', 0, 'Wind farm');
  `);
  // Keep the copied keys in this page, off the system clipboard.
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: {
    async writeText(text) { window.copiedKey = text; },
  } }));
  const rows = page.locator('[data-action="select-data-row"]');
  const panel = page.locator("[data-browse-row-editor]");
  const copy = panel.locator('[data-action="copy-row-key"]');
  async function select(name) {
    await rows.filter({ hasText: name }).locator("td").first().click({ position: { x: 12, y: 12 } });
    assert.equal((await panel.locator("h2").textContent()).trim(), name);
    const active = page.locator('.data-browser-row.is-selected[aria-current="true"]');
    assert.equal(await active.count(), 1);
    assert.ok((await active.innerText()).includes(name));
  }

  await page.goto(url + "/" + tableHash(sample));
  await select("First");
  await copy.press("Enter");
  assert.equal(await page.evaluate(() => window.copiedKey), "0");
  await select("Second");
  await copy.click();
  assert.equal(await page.evaluate(() => window.copiedKey), "7");
  await select("First");
  const title = panel.locator('[data-row-editor-column-name="title"]');
  const input = title.locator("[data-row-editor-value-source]");
  const body = panel.locator('[data-row-editor-column-name="body"] textarea');
  const length = title.locator("[data-row-editor-char-count]");
  assert.equal(await input.evaluate(node => node.rows), 1);
  assert.ok(await body.evaluate(node => node.rows > 1));
  assert.equal(await body.inputValue(), "\nLine one\nLine two");
  assert.equal(await panel.locator('[data-value-state="value"]').filter({ visible: true }).count(), 0);
  assert.equal(await panel.getByText("VALUE", { exact: true }).count(), 0);
  const type = title.locator("[data-row-editor-type]");
  assert.equal(await type.isVisible(), false);
  assert.equal(await length.isVisible(), false);
  await input.focus();
  await length.waitFor();
  assert.equal(await type.innerText(), "TEXT");
  assert.ok((await body.boundingBox()).height > (await input.boundingBox()).height);
  assert.match(await length.innerText(), /^5\b/);
  await input.fill("");
  await title.locator('[data-value-state="empty"]').waitFor();
  await input.fill("Test");
  assert.equal(await title.locator('[data-value-state="value"]').isVisible(), false);
  assert.match(await length.innerText(), /^4\b/);
  await body.focus();
  assert.equal(await length.isVisible(), false);
  await input.fill("First");
  await page.keyboard.press("Escape");

  await page.goto(url + "/" + tableHash(sample, "sites"));
  await select("Wind farm");
  await copy.click();
  assert.deepEqual(JSON.parse(await page.evaluate(() => window.copiedKey)), { region: "West", code: 0 });

  const name = panel.locator('[data-row-editor-column-name="canonical_name"] [data-row-editor-value-source]');
  await name.fill("Pending edit");
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException("Denied", "NotAllowedError"); };
  });
  await copy.click();
  await page.locator("#toast-root").getByText(/could not be copied/i).waitFor();
  assert.equal(await name.inputValue(), "Pending edit");
});

test("Browse debounces typing for 200 ms, applies Enter immediately once and restores all rows on Clear", async t => {
  const { page, editor, sample } = await openEditor(t, {
    beforeOpen(page, db) {
      db.exec("CREATE TABLE tasks (title TEXT PRIMARY KEY); INSERT INTO tasks VALUES ('alpha'), ('alpine'), ('beta')");
      return page.clock.install({ time: new Date("2026-01-01T10:00:00Z") });
    },
  });
  const query = page.locator('[data-bind="data-search-query"]');
  const scope = page.locator("[data-table-scope]");
  const rows = page.locator('[data-action="select-data-row"]');
  await editor.waitFor();
  await page.goto(new URL(tableHash(sample, "tasks"), page.url()).href);
  await rows.getByText("beta", { exact: true }).waitFor();
  await page.clock.pauseAt(new Date("2026-01-01T10:05:00Z"));
  const filters = [];
  page.on("request", request => {
    const { pathname, searchParams } = new URL(request.url());
    if (request.method() === "GET" && pathname === "/api/data/tasks" && searchParams.has("filterValue")) {
      filters.push(searchParams);
    }
  });
  await query.fill("a");
  await page.clock.runFor(100);
  await query.fill("al");
  await page.clock.runFor(199);
  assert.deepEqual(filters, []);
  await page.clock.runFor(1);
  await scope.filter({ hasText: /2 of 3 rows/i }).waitFor();
  assert.equal(filters.length, 1);
  assert.equal(filters[0].get("filterValue"), "al");
  assert.equal(await rows.count(), 2);
  await rows.getByText("alpine", { exact: true }).waitFor();

  await query.fill("alpha");
  await query.press("Enter");
  await scope.filter({ hasText: /1 of 3 rows/i }).waitFor();
  assert.equal(await rows.count(), 1);
  await rows.getByText("alpha", { exact: true }).waitFor();
  await page.clock.runFor(400);
  await page.clock.resume();
  await scope.locator('[data-action="clear-data-filter"]').click();
  await rows.getByText("beta", { exact: true }).waitFor();
  await scope.getByText(/^3 rows$/i).waitFor();
  assert.equal(await query.inputValue(), "");
  assert.equal(await rows.count(), 3);
  assert.deepEqual(filters.map(params => params.get("filterValue")), ["al", "alpha"]);
  for (const params of filters) {
    assert.equal(params.get("limit"), "50");
    assert.equal(params.get("offset"), "0");
    assert.equal(params.get("filterColumn"), "title");
    assert.equal(params.get("filterOperator"), "=");
    assert.equal(params.get("stream"), "1");
    assert.equal(params.get("connectionId"), sample.id);
  }
});

test("Browse exports all pages in each file format and opens duplication as a separate draft", async t => {
  const { page, url, sample, connectionManager } = await createBrowserSession(t);
  const db = connectionManager.getActiveDatabase();
  db.exec(`
    WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM seq WHERE id < 53)
    INSERT INTO notes (id, title) SELECT id, 'Note ' || id FROM seq;
  `);
  const expected = db.prepare("SELECT id, title FROM notes ORDER BY id").all();
  const tables = () => db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all();
  await page.goto(url + "/" + tableHash(sample));
  await page.locator("[data-table-scope]").filter({ hasText: /53 rows/i }).waitFor();
  assert.equal(await page.locator('[data-action="select-data-row"]').count(), 50);

  const requests = [];
  const downloads = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/export/table")) requests.push(path);
  });
  page.on("download", download => downloads.push(download.suggestedFilename()));
  const open = page.locator('[data-action="open-data-export-modal"]');
  const modal = page.locator("[data-export-modal]");
  const format = modal.locator('select[name="format"]');
  const filename = modal.locator('input[name="filename"]');
  const submit = modal.locator('button[type="submit"]');
  const formats = ["csv", "tsv", "md", "json", "parquet"];
  await open.click();
  await modal.locator('select[name="format"]:focus').waitFor();
  assert.deepEqual(await format.locator("option").evaluateAll(options => options.map(o => o.value)), formats);
  assert.equal(await modal.locator('[data-action="duplicate-data-table"]').count(), 0);
  await page.keyboard.press("Tab");
  await modal.locator('input[name="filename"]:focus').waitFor();
  await filename.fill("cancel.csv");
  await page.keyboard.press("Escape");
  assert.equal(await filename.inputValue(), "");
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "detached" });
  assert.ok(await open.evaluate(button => button.matches(":focus")));

  for (const [index, ext] of formats.entries()) {
    await open.click();
    await filename.fill("notes.archive.csv");
    await format.selectOption(ext);
    assert.equal(await filename.inputValue(), `notes.archive.${ext}`);
    assert.match(await submit.textContent(), /Export 53 rows/);
    assert.equal(requests.length, index);
    assert.equal(downloads.length, index);
    assert.deepEqual(tables(), ["notes"]);
    const [download] = await Promise.all([page.waitForEvent("download"), submit.click()]);
    await modal.waitFor({ state: "detached" });
    assert.equal(requests[index], `/api/export/table.${ext}`);
    assert.equal(download.suggestedFilename(), `notes.archive.${ext}`);
    const bytes = fs.readFileSync(await download.path());
    if (ext === "parquet") {
      const reader = await ParquetReader.openBuffer(bytes);
      try {
        const cursor = reader.getCursor();
        const rows = [];
        let row;
        while ((row = await cursor.next())) rows.push({ ...row, id: Number(row.id) });
        assert.deepEqual(rows, expected);
      } finally {
        await reader.close();
      }
    } else if (ext === "json") {
      assert.deepEqual(JSON.parse(bytes.toString("utf8")), expected);
    } else {
      const lines = bytes.toString("utf8").replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
      const delimiter = ext === "csv" ? "," : "\t";
      assert.deepEqual(lines, ext === "md"
        ? ["| id | title |", "| --- | --- |", ...expected.map(({ id, title }) => `| ${id} | ${title} |`)]
        : [`id${delimiter}title`, ...expected.map(({ id, title }) => `${id}${delimiter}${title}`)]);
    }
  }

  await Promise.all([
    waitForSuccessfulPost(page, "/api/export/table.duplicate"),
    page.locator('[data-action="duplicate-data-table"]').click(),
  ]);
  await page.waitForURL("**/#/table-designer/new");
  assert.match(await page.locator("[data-duplicate-counts]").innerText(), /\b53\s+source rows\b/i);
  assert.equal(downloads.length, formats.length);
  assert.deepEqual(tables(), ["notes"]);
});

test("Browse keeps the format and filename after a failed export and returns focus to More on retry", async t => {
  const { page, url, sample } = await createBrowserSession(t);
  await page.setViewportSize({ width: 390, height: 720 });
  await page.route("**/api/export/table.json", route => route.fulfill({
    status: 500, json: { success: false, error: { code: "EXPORT_FAILED", message: "Export failed. Try again." } },
  }), { times: 1 });
  await page.goto(url + "/" + tableHash(sample));
  const more = page.locator('summary[title="Table actions"]');
  await more.click();
  await page.locator('[data-action="open-data-export-modal"]').click();
  const form = page.locator('[data-form="data-export"]');
  const format = form.locator('select[name="format"]');
  const filename = form.locator('input[name="filename"]');
  await format.selectOption("json");
  await filename.fill("notes backup.json");
  await filename.press("Enter");
  await form.getByText("Export failed. Try again.").waitFor();
  assert.equal(await format.inputValue(), "json");
  assert.equal(await filename.inputValue(), "notes backup.json");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    form.locator('button[type="submit"]').click(),
  ]);
  assert.equal(download.suggestedFilename(), "notes backup.json");
  await form.waitFor({ state: "detached" });
  assert.ok(await more.evaluate(button => button.matches(":focus")));
});

test("Browse exports all filtered rows in order and Sheets shows and clears the same filter", async t => {
  const { page, editor, connectionManager, sample, services } = await openEditor(t);
  connectionManager.getActiveDatabase().exec(`
    WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM seq WHERE id < 51)
    INSERT INTO notes (id, title) SELECT id, 'keep-' || id FROM seq;
    INSERT INTO notes (title) VALUES ('outside');
  `);
  const scope = page.locator("[data-table-scope]");
  async function checkFilter(locator) {
    await locator.filter({ hasText: /51 of 52 rows/i }).waitFor();
    const text = (await locator.innerText()).replace(/\s+/g, " ");
    assert.match(text, /\bnotes\b/i);
    assert.match(text, /\b51 of 52 rows\b/i);
    assert.match(text, /title contains keep/i);
    assert.match(text, /id descending/i);
  }

  await editor.waitFor();
  await page.locator('nav a[data-group="data"]').click();
  await page.locator('[data-bind="data-search-column"]').selectOption("title");
  await page.locator('[data-bind="data-search-query"]').fill("keep");
  await scope.filter({ hasText: /51 of 52 rows/i }).waitFor();
  const sort = page.locator('[data-action="sort-data-column"][data-column-name="id"]');
  const idHeader = page.locator("th").filter({ has: sort });
  await sort.press("Enter");
  await scope.filter({ hasText: /id ascending/i }).waitFor();
  await scope.filter({ hasText: /51 of 52 rows/i }).waitFor();
  assert.equal(await idHeader.getAttribute("aria-sort"), "ascending");
  assert.ok(await sort.evaluate(button => button.matches(":focus")));
  const release = Promise.withResolvers();
  const run = services.browseJobs.run.bind(services.browseJobs);
  t.mock.method(services.browseJobs, "run", async (...args) => {
    const counts = await run(...args);
    await release.promise;
    return counts;
  });
  const filename = page.locator('[data-export-modal] input[name="filename"]');
  try {
    await sort.click();
    const rows = page.locator('[data-action="select-data-row"]');
    await rows.first().getByText("keep-51", { exact: true }).waitFor();
    assert.equal(await idHeader.getAttribute("aria-sort"), "descending");
    assert.equal(await rows.count(), 50);
    await scope.getByText("Counting rows…").waitFor();
    await waitForTableUrl(page, sample);
    await page.locator('[data-action="open-data-export-modal"]').click();
    await filename.fill("filtered-notes.csv");
  } finally {
    release.resolve();
  }
  await checkFilter(scope);
  await checkFilter(page.locator("[data-data-export-scope]"));
  assert.equal(await filename.inputValue(), "filtered-notes.csv");
  assert.match(await page.locator("[data-export-modal]").innerText(), /all matching rows across all pages/i);
  assert.match(await page.locator('[data-export-modal] button[type="submit"]').textContent(), /Export 51 matching rows/);
  const csv = await downloadCsv(page, "data");
  const expected = Array.from({ length: 51 }, (_, i) => `${51 - i},keep-${51 - i}`);
  assert.deepEqual(csv.split("\n"), ["id,title", ...expected]);

  await page.locator('nav a[href="#/sheets"]').click();
  const titles = page.locator('[data-sheet-cell][data-column-name="title"]');
  await titles.first().getByText("keep-51", { exact: true }).waitFor();
  assert.equal(await titles.count(), 51);
  await checkFilter(scope);
  await waitForTableUrl(page, sample, "notes", "sheets");
  await page.locator('[data-action="clear-data-filter"]').click();
  await titles.first().getByText("outside", { exact: true }).waitFor();
  assert.equal(await titles.count(), 52);
  const cleared = await scope.innerText();
  assert.match(cleared, /\b52 rows\b/i);
  assert.doesNotMatch(cleared, /\bof 52 rows\b|keep/i);
  assert.match(cleared, /id descending/i);
});

test("query export defaults to running the draft when there is no result set", async t => {
  const { page, editor } = await openEditor(t);
  const draft = "SELECT 3 AS wert";
  await editor.fill(draft);
  await page.locator('[data-action="open-query-export-modal"]').click();
  await checkExportSource(page, "run");
  const form = page.locator('[data-form="query-export"]');
  assert.ok(await form.locator('[data-source="displayed"]').isDisabled());
  assert.match(await form.innerText(), /read-only/i);
  assert.equal((await form.locator('button[type="submit"]').textContent()).trim(), "Run query & export CSV");
  assert.equal(await downloadDraftCsv(page, draft), "wert\n3");
});

test("query export updates format examples without running SQL or moving focus at phone width", async t => {
  const { page, editor } = await openEditor(t, {
    beforeOpen: page => page.setViewportSize({ width: 320, height: 640 }),
  });
  const posts = [];
  page.on("request", r => {
    if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
  });
  await editor.fill("SELECT 1");
  const open = page.locator('[data-action="open-query-export-modal"]');
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Export query result" });
  await dialog.locator('[data-source="run"]:focus').waitFor();
  const format = dialog.getByLabel("Format");
  const preview = dialog.locator("[data-query-export-example]");
  const sample = preview.locator("pre");
  assert.match(await sample.textContent(), /^id,city\n1,Oslo/);
  await format.press("t");
  assert.match(await sample.textContent(), /^id\tcity\n1\tOslo/);
  await format.press("Enter");
  assert.ok(await format.evaluate(node => node.matches(":focus")));
  assert.deepEqual(posts, []);
  for (const [value, pattern] of [
    ["md", /^\| id \| city \|\n\| --- \| --- \|\n\| 1 \| Oslo \|/],
    ["json", /"city": "Oslo"/],
    ["parquet", /id\s+INT64\ncity\s+UTF8/],
    ["csv", /^id,city\n1,Oslo/],
  ]) {
    await format.selectOption(value);
    assert.match(await sample.textContent(), pattern);
    assert.equal(await preview.locator("figcaption").innerText(), value === "parquet" ? "Example schema" : "Format example");
    assert.ok(await format.evaluate(node => node.matches(":focus")));
    assert.ok(await sample.evaluate(node => node.scrollWidth <= node.clientWidth));
    assert.ok(await dialog.locator(".app-modal-body").evaluate(node => node.scrollWidth <= node.clientWidth));
  }
  const filename = dialog.getByLabel("File name");
  await filename.press("Escape");
  assert.equal(await filename.inputValue(), "");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.ok(await open.evaluate(button => button.matches(":focus")));
  assert.deepEqual(posts, []);
});

test("query export rejects a write with RETURNING without changing data or downloading", async t => {
  const { page, editor, sample } = await openEditor(t);
  const downloads = [];
  page.on("download", download => downloads.push(download.suggestedFilename()));
  await editor.fill("INSERT INTO notes(title) VALUES ('blocked') RETURNING id");
  await page.locator('[data-action="open-query-export-modal"]').click();
  const form = page.locator('[data-form="query-export"]');
  const [response] = await Promise.all([
    page.waitForResponse("**/api/export/query.csv"),
    form.locator('button[type="submit"]').click(),
  ]);
  assert.equal(response.status(), 400);
  await form.getByRole("alert").filter({ hasText: /read-only/i }).waitFor();
  assert.deepEqual(committedTitles(sample), []);
  assert.deepEqual(downloads, []);
});

for (const source of ["displayed", "run"]) {
  test(`Duplicate as table (${source}) preserves NULL and empty text in the preview and SQLite`, async t => {
    const sql = "SELECT 'A' AS title UNION ALL SELECT NULL UNION ALL SELECT '' UNION ALL SELECT 'B'";
    const other = "SELECT 'other source' AS title";
    const { page, editor, posts, sample } = await openQueryResults(t, source === "displayed" ? sql : other);
    await editor.fill(source === "displayed" ? other : sql);
    await page.locator("[data-query-modified]").waitFor();
    await page.locator('[data-action="open-query-export-modal"]').click();
    if (source === "run") {
      await page.locator('[data-action="set-query-export-source"][data-source="run"]').click();
    }
    await checkExportSource(page, source);
    const expectedPosts = source === "run" ? ["/api/export/query.duplicate"] : [];
    await Promise.all([
      ...expectedPosts.map(pathname => waitForSuccessfulPost(page, pathname)),
      page.locator('[data-action="duplicate-query-as-table"]').click(),
    ]);
    await page.waitForURL("**/#/table-designer/new");
    const counts = page.locator("[data-duplicate-counts]");
    await counts.waitFor();
    const summary = await counts.innerText();
    assert.match(summary, /\b4\s+source rows\b/i);
    assert.match(summary, /\b4\s+target rows\b/i);
    assert.deepEqual(posts, expectedPosts);

    await page.locator('[data-bind="table-designer-field"][data-field="tableName"]').fill("copied_rows");
    const preview = await page.locator(".table-designer-preview__body").filter({ hasText: "copied_rows" }).innerText();
    const values = Array.from(preview.matchAll(/VALUES\s*\(\s*(.*?)\s*\);/gi), match => match[1]);
    assert.deepEqual(values, ["'A'", "NULL", "''", "'B'"]);
    await Promise.all([
      waitForSuccessfulPost(page, "/api/table-designer/save"),
      page.locator("[data-table-designer-save-button]").click(),
    ]);
    await page.waitForURL("**/#/table-designer/copied_rows");
    assert.deepEqual(posts, [...expectedPosts, "/api/table-designer/save"]);

    const db = new Database(sample.path, { readonly: true });
    try {
      const rows = db.prepare("SELECT title, typeof(title) FROM copied_rows ORDER BY rowid").raw().all();
      assert.deepEqual(rows, [["A", "text"], [null, "null"], ["", "text"], ["B", "text"]]);
    } finally {
      db.close();
    }
  });
}

test("Table Designer previews the exact foreign key addition saved to SQLite", async t => {
  const { page, url, connectionManager } = await createBrowserSession(t);
  const db = connectionManager.getActiveDatabase();
  db.exec("CREATE TABLE categories (id INTEGER PRIMARY KEY)");
  await page.goto(url + "/#/table-designer/notes");
  const add = page.locator('[data-action="add-table-designer-column"]');
  const preview = page.locator(".table-designer-preview__body");
  const save = page.locator("[data-table-designer-save-button]");
  await add.waitFor();
  assert.equal(await preview.isVisible(), false);
  await add.click();
  const row = page.locator(".table-designer-grid__row").nth(2);
  const name = row.locator('[data-bind="table-designer-column-field"][data-field="name"]');
  await name.fill("category_id");
  for (const label of ["Not null", "Unique", "PK"]) {
    await row.getByRole("checkbox", { name: `${label} for category_id`, exact: true }).waitFor();
  }
  await row.locator('[data-field="type"]').selectOption("INTEGER");
  const table = row.locator('[data-field="referencesTable"]');
  const column = row.locator('[data-field="referencesColumn"]');
  assert.ok(await table.isVisible());
  assert.equal(await column.isVisible(), false);
  await table.selectOption("categories");
  await column.selectOption("id");
  assert.match(await preview.innerText(), /REFERENCES "categories"\("id"\)/);
  await table.selectOption("");
  assert.equal(await column.isVisible(), false);
  assert.doesNotMatch(await preview.innerText(), /REFERENCES/);
  assert.ok(await save.isEnabled());
  await table.selectOption("categories");
  assert.equal(await column.inputValue(), "");
  assert.ok(await save.isDisabled());
  await column.selectOption("id");
  const sql = await preview.innerText();
  assert.equal(sql, 'ALTER TABLE "notes" ADD COLUMN "category_id" INTEGER REFERENCES "categories"("id");');
  const [response] = await Promise.all([waitForSuccessfulPost(page, "/api/table-designer/save"), save.click()]);
  assert.deepEqual((await response.json()).data.executedSql, [sql]);
  const keys = db.prepare('SELECT "from", "table", "to" FROM pragma_foreign_key_list(?)').all("notes");
  assert.deepEqual(keys, [{ from: "category_id", table: "categories", to: "id" }]);
  await preview.waitFor({ state: "hidden" });
});

test("Table Designer shows blocked column edits and respects manual SQL preview visibility", async t => {
  const { page, url } = await createBrowserSession(t);
  await page.goto(url + "/#/table-designer/notes");
  const title = page.locator('[data-bind="table-designer-column-field"][data-field="name"]').nth(1);
  const preview = page.locator(".table-designer-preview__body");
  const toggle = page.locator('[data-action="toggle-table-designer-sql-preview"]');
  const unique = page.getByRole("checkbox", { name: "Unique for title", exact: true });
  await unique.press("Space");
  assert.ok(await unique.evaluate(input => input === document.activeElement));
  assert.match(await preview.innerText(), /UNIQUE Change Requires Rebuild/);
  await unique.press("Space");
  await preview.waitFor({ state: "hidden" });
  await title.fill("headline");
  assert.match(await preview.innerText(), /Column Rename Requires Rebuild/);
  assert.ok(await page.locator("[data-table-designer-save-button]").isDisabled());
  await title.fill("title");
  await preview.waitFor({ state: "hidden" });
  await title.fill("headline");
  await preview.waitFor();
  await toggle.press("Enter");
  await preview.waitFor({ state: "hidden" });
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.ok(await toggle.evaluate(button => button === document.activeElement));
  await title.fill("summary");
  assert.equal(await preview.isVisible(), false);
  await toggle.press("Enter");
  assert.match(await preview.innerText(), /Renaming column title to summary/);
});

async function openImportedTableDraft(t, options) {
  const session = await openEditor(t, options);
  const { page, editor } = session;
  const tableName = page.locator('[data-bind="table-designer-field"][data-field="tableName"]');
  const product = page.locator('[data-bind="table-designer-column-field"][data-field="name"]').nth(1);
  const source = page.locator(".table-designer-import-source__file");
  const preview = page.locator(".table-designer-preview__body");
  await editor.waitFor();
  await page.goto(new URL("#/table-designer/new", page.url()).href);
  await tableName.waitFor();
  await page.locator('summary[title="Import data"]').click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator('[data-action="import-table-designer-data"][data-import-format="csv"]').click(),
  ]);
  await chooser.setFiles({
    name: "stock.csv", mimeType: "text/csv", buffer: Buffer.from(`id,label\n1,"Tea, green"\n2,O'Brien\n`),
  });
  await source.waitFor();
  await tableName.fill("inventory");
  await product.fill("product");
  const sql = await preview.filter({ hasText: '"product"' }).innerText();
  assert.match(sql, /CREATE TABLE "inventory"/);
  assert.match(sql, /INSERT INTO "inventory".*'Tea, green'/);
  assert.match(sql, /INSERT INTO "inventory".*'O''Brien'/);

  async function checkDraft() {
    assert.equal(await tableName.inputValue(), "inventory");
    assert.equal(await product.inputValue(), "product");
    assert.equal(await source.innerText(), "stock.csv");
    assert.equal(await page.locator('[data-field="fillImportedRows"]').isChecked(), true);
    assert.equal(await preview.innerText(), sql);
  }
  return { ...session, tableName, source, checkDraft };
}

test("Table Designer keeps the edited CSV draft and SQL through Logs and imports the rows", async t => {
  const { page, sample, checkDraft } = await openImportedTableDraft(t);
  const logs = page.locator('[data-action="toggle-logs"]');
  await logs.click();
  await page.locator("[data-logs-view]").waitFor();
  await logs.click();
  await page.waitForURL("**/#/table-designer/new");
  await checkDraft();
  await Promise.all([
    waitForSuccessfulPost(page, "/api/table-designer/save"),
    page.locator("[data-table-designer-save-button]").click(),
  ]);
  await page.waitForURL("**/#/table-designer/inventory");
  const db = new Database(sample.path, { readonly: true });
  try {
    const rows = db.prepare("SELECT id, product FROM inventory ORDER BY id").raw().all();
    assert.deepEqual(rows, [[1, "Tea, green"], [2, "O'Brien"]]);
  } finally {
    db.close();
  }
});

test("Table Designer isolates drafts per database and discards only after confirmation", async t => {
  const { page, sample, other, connectionManager, tableName, source, checkDraft } =
    await openImportedTableDraft(t, { withSecondConnection: true });
  async function switchDatabase(connection, route) {
    await page.locator(".sidebar-db-picker summary").click();
    await page.locator(`.sidebar-db-picker [data-connection-id="${connection.id}"]`).click();
    await page.waitForURL("**/#/overview");
    await tableName.waitFor({ state: "detached" });
    assert.equal(connectionManager.getActiveConnection().id, connection.id);
    await page.goto(new URL(route, page.url()).href);
  }
  await switchDatabase(other, "#/table-designer/new");
  assert.equal(await tableName.inputValue(), "");
  assert.equal(await source.count(), 0);
  await switchDatabase(sample, "#/table-designer");
  await checkDraft();

  const discard = page.locator('[data-action="discard-table-draft"]');
  const confirm = page.locator('[data-action="confirm-discard-table-draft"]');
  await discard.click();
  await confirm.waitFor();
  assert.match(await page.locator("[data-discard-table-draft]").innerText(), /inventory.*2 imported rows/);
  await page.keyboard.press("Escape");
  await confirm.waitFor({ state: "detached" });
  await checkDraft();
  await discard.click();
  await confirm.click();
  await source.waitFor({ state: "detached" });
  assert.equal(await tableName.inputValue(), "");
  assert.equal(await page.locator('[data-field="fillImportedRows"]').isDisabled(), true);
});

test("old Documents links open Connections and removed API routes return 404", async t => {
  const { page, url, sample, services } = await createBrowserSession(t);
  const requests = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname.includes("/documents")) requests.push(request.url());
  });
  for (const hash of ["#/documents/old-id", "#/documents"]) {
    await page.goto(url + "/" + hash);
    await page.waitForURL(url + "/#/connections");
    await page.locator(".connection-card.is-active").waitFor();
  }
  assert.deepEqual(requests, []);
  assert.equal(await page.locator('a[href^="#/documents"]').count(), 0);

  const { token } = services.apiTokenService.createToken(sample.id, "Removed routes");
  for (const prefix of ["/api/documents", `/api/v1/databases/${sample.id}/documents`]) {
    for (const suffix of ["", "/old-id", "/old-id/export"]) {
      const response = await page.request.get(url + prefix + suffix, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(response.status(), 404, prefix + suffix);
    }
  }
  assert.equal((await page.request.post(url + "/api/documents", { data: {} })).status(), 404);
});

async function seedPublishedCharts({ page, sample, root, services }) {
  const { appStateStore, chartImageService } = services;
  assert.equal(chartImageService.publicRoot, path.resolve(root, "public"));
  const { query } = appStateStore.createStoredQuery({
    databaseKey: sample.id, title: "Totals", rawSql: "SELECT 'Notes' AS category, 2 AS total",
  });
  const makePng = width => page.evaluate(width => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.getContext("2d").fillRect(10, 10, 25, 100);
    return canvas.toDataURL();
  }, width);
  const png = await makePng(300);
  const [first, replacement] = ["Original", "Replacement"].map(name => {
    const chart = appStateStore.createQueryHistoryChart({
      databaseKey: sample.id, queryHistoryId: query.id, name, chartType: "bar",
      config: { x_column: "category", y_column: "total" },
    });
    chartImageService.saveChartImage(sample.id, chart.id, png);
    return chart;
  });
  return { query, first, replacement };
}

test("chart details put both charts' fields first without rerunning SQL or changing column exports", async t => {
  const { page, url, sample, services: { appStateStore } } = await createBrowserSession(t);
  const reference = "internal_reference_for_daily_market_observations_and_comparisons";
  const rawSql = `SELECT 7 AS ${reference}, 'North' AS category, 3 AS quantity, 5 AS rate
    UNION ALL SELECT 8, 'South', 4, 6`;
  const { query } = appStateStore.createStoredQuery({ databaseKey: sample.id, title: "Regional totals", rawSql });
  for (const [chartType, name] of [["bar", "quantity"], ["line", "rate"]]) {
    appStateStore.createQueryHistoryChart({
      databaseKey: sample.id, queryHistoryId: query.id, name, chartType,
      config: { x_column: "category", y_column: name },
    });
  }
  const execute = `/api/charts/query-history/${query.id}/execute`;
  let executions = 0;
  page.on("request", request => {
    if (new URL(request.url()).pathname === execute) executions++;
  });
  const [response] = await Promise.all([waitForSuccessfulPost(page, execute), page.goto(`${url}/#/charts/${query.id}`)]);
  assert.deepEqual((await response.json()).data.columns, [reference, "category", "quantity", "rate"]);
  const trigger = page.locator(`[data-action="open-charts-query-detail"][data-history-id="${query.id}"]`);
  const panel = page.locator(".app-right-panel");
  await trigger.click();
  const results = panel.getByRole("tab", { name: /Results/ });
  const sql = panel.getByRole("tab", { name: "SQL" });
  await panel.locator("table").waitFor();
  const headers = panel.locator("[data-result-column-header]");
  assert.deepEqual(await headers.evaluateAll(nodes => nodes.map(n => n.dataset.columnName)),
    ["category", "quantity", "rate", reference]);
  assert.deepEqual(await panel.locator("tbody tr").first().locator("td").allInnerTexts(), ["North", "3", "5", "7"]);
  await results.press("ArrowRight");
  assert.equal(await sql.getAttribute("aria-selected"), "true");
  assert.ok(await sql.evaluate(tab => tab === document.activeElement));
  await panel.locator("pre").waitFor();
  assert.ok((await panel.locator("pre").textContent()).includes(reference));
  assert.equal(await panel.locator("table").isVisible(), false);
  await sql.press("ArrowLeft");
  assert.equal(await results.getAttribute("aria-selected"), "true");
  assert.ok(await results.evaluate(tab => tab === document.activeElement));

  const width = (await panel.boundingBox()).width;
  await panel.getByRole("button", { name: /Expand/ }).click();
  assert.ok((await panel.boundingBox()).width > width);
  await panel.getByRole("button", { name: /Collapse/ }).click();
  assert.equal((await panel.boundingBox()).width, width);
  const menu = panel.locator('[data-result-column-header][data-column-name="quantity"] [data-copy-column-menu]');
  await menu.locator("summary").click();
  await menu.locator('[data-copy-mode="column"]').click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator('[data-form="copy-column"] button[value="export"]').click(),
  ]);
  assert.equal(fs.readFileSync(await download.path(), "utf8"), '"3","4"');
  await page.keyboard.press("Escape");
  await trigger.and(page.locator(":focus")).waitFor();
  assert.equal(executions, 1);
});

test("chart suggestions respect manual choices and leave saved categorical lines intact", async t => {
  const { page, url, sample, services: { appStateStore } } = await createBrowserSession(t);
  const { query } = appStateStore.createStoredQuery({
    databaseKey: sample.id, title: "Daily returns",
    rawSql: "SELECT 'ALP' AS ticker, -2 AS return_pct UNION ALL SELECT 'BAY', 0 UNION ALL SELECT 'ALP', 4",
  });
  const chart = appStateStore.createQueryHistoryChart({
    databaseKey: sample.id, queryHistoryId: query.id, name: "Saved comparison", chartType: "line",
    config: { x_column: "ticker", y_column: "return_pct", sort_direction: "asc", show_legend: true },
  });
  const saved = appStateStore.getQueryHistoryChartsForDatabase(sample.id);
  await Promise.all([
    waitForSuccessfulPost(page, `/api/charts/${chart.id}/png`), page.goto(`${url}/#/charts/${query.id}`),
  ]);
  const rendered = await page.locator("[data-query-chart-id]").evaluate(node => {
    const { series, xAxis, legend } = window.echarts.getInstanceByDom(node).getOption();
    return [series[0].type, legend[0].show, xAxis[0].data, series[0].data];
  });
  assert.deepEqual(rendered, ["line", true, ["ALP · 1", "ALP · 2", "BAY"], [-2, 4, 0]]);

  await page.locator('[data-action="open-create-query-chart-modal"]').click();
  const dialog = page.getByRole("dialog");
  const type = dialog.locator('[data-bind="query-chart-draft:chartType"]');
  assert.equal(await type.inputValue(), "bar");
  assert.equal(await dialog.locator('[data-bind="query-chart-draft-config:show_legend"]').isChecked(), false);
  await type.selectOption("pie");
  assert.equal(await dialog.locator('[data-bind="query-chart-draft-config:label_column"]').inputValue(), "ticker");
  assert.equal(await type.inputValue(), "pie");
  await dialog.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(appStateStore.getQueryHistoryChartsForDatabase(sample.id), saved);
});

test("published chart PNGs remain accessible after changing ports", async t => {
  const session = await createBrowserSession(t);
  const { first } = await seedPublishedCharts(session);
  const path = `/${session.sample.id}/chart/${first.id}.png`;
  const original = await session.page.request.get(session.url + path);
  assert.equal(original.status(), 200);
  assert.equal(original.headers()["content-type"], "image/png");
  const next = await session.page.request.get(await session.changePort() + path);
  assert.equal(next.status(), 200);
  assert.deepEqual(await next.body(), await original.body());
});

test("only truncated charts warn on the card and in downloaded and published PNGs", async t => {
  const { page, url, sample, connectionManager, services } = await createBrowserSession(t);
  const db = connectionManager.getActiveDatabase();
  db.exec(`
    WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM seq WHERE id < 5000)
    INSERT INTO notes (id, title) SELECT id, 'Title ' || id FROM seq;
  `);
  const { appStateStore } = services;
  const { query } = appStateStore.createStoredQuery({
    databaseKey: sample.id, title: "Note totals", rawSql: "SELECT id, id AS total FROM notes ORDER BY id",
  });
  const chart = appStateStore.createQueryHistoryChart({
    databaseKey: sample.id, queryHistoryId: query.id, name: "Totals", chartType: "bar",
    config: { x_column: "id", y_column: "total" },
  });
  const path = `/${sample.id}/chart/${chart.id}.png`;
  const card = page.locator(".query-chart-card");
  const warning = card.locator("[data-chart-partial-data]");
  const waitForPng = () => waitForSuccessfulPost(page, `/api/charts/${chart.id}/png`);

  async function hasWarningFooter(source) {
    const image = typeof source === "string" ? new Image() : source;
    if (typeof source === "string") image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = 64;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, canvas.height - image.naturalHeight);
    const [r, g, b] = context.getImageData(1, 62, 1, 1).data;
    const middle = context.getImageData(0, 32, canvas.width, 1).data;
    return r === 252 && g === 227 && b === 0 && middle.some((value, i) => i % 4 === 0 && value < 60);
  }

  await Promise.all([waitForPng(), page.goto(`${url}/#/charts/${query.id}`)]);
  assert.equal(await warning.count(), 0, "exactly 5,000 rows is a complete result");
  assert.equal(await page.evaluate(hasWarningFooter, path), false);

  db.exec("INSERT INTO notes (title) VALUES ('One more')");
  const [execution] = await Promise.all([
    waitForSuccessfulPost(page, `/api/charts/query-history/${query.id}/execute`), waitForPng(), page.reload(),
  ]);
  const { data } = await execution.json();
  assert.equal(data.truncated, true);
  assert.equal(await card.locator("[data-chart-query-title]").textContent(), "Note totals");
  assert.equal(await card.locator("time[data-chart-executed-at]").getAttribute("datetime"), data.executedAt);
  assert.equal(await warning.innerText(), "Partial data · First 5,000 rows");
  const [download] = await Promise.all([
    page.waitForEvent("download"), card.getByRole("button", { name: "Export PNG" }).click(),
  ]);
  const png = fs.readFileSync(await download.path()).toString("base64");
  assert.equal(await page.evaluate(hasWarningFooter, `data:image/png;base64,${png}`), true);
  assert.equal(await page.evaluate(hasWarningFooter, path), true);
});

test("deleting unsaved queries counts all runs across search results and only affects the active database", async t => {
  const { page, url, sample, other, services } = await createBrowserSession(t, { withSecondConnection: true });
  const store = services.appStateStore;
  const record = (rawSql, databaseKey = sample.id) => store.recordQueryExecution({ databaseKey, rawSql, status: "success" });
  const visible = record("SELECT title AS needle FROM notes");
  record("SELECT title AS needle FROM notes");
  const hidden = record("SELECT COUNT(*) FROM notes");
  const saved = record("SELECT * FROM notes");
  store.saveQueryHistoryItem(saved, "All notes", sample.id);
  const elsewhere = record("SELECT COUNT(*) FROM notes", other.id);
  const runs = () => store.db.prepare("SELECT history_id FROM query_runs ORDER BY id").pluck().all();
  const deletes = [];
  page.on("request", r => {
    if (r.method() === "DELETE") deletes.push(new URL(r.url()).pathname);
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url + "/#/editor");
  await page.locator(showHistory).click();
  const hit = id => page.locator(`.query-history-item-hit[data-history-id="${id}"]`);
  await hit(hidden).waitFor();
  const search = page.locator('[data-bind="query-history-search"]');
  await search.fill("needle");
  await hit(hidden).waitFor({ state: "detached" });
  await hit(visible).waitFor();
  assert.equal(await page.locator(".query-history-item-hit").count(), 1);

  const menu = page.locator('summary[aria-label="Query history actions"]');
  const dialog = page.getByRole("dialog");
  const submit = dialog.locator('button[type="submit"]');
  async function openConfirmation() {
    await menu.click();
    const action = page.getByRole("menuitem", { name: /Delete all unsaved queries/ });
    const bounds = await action.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width);
    await action.click();
    await dialog.getByRole("heading", { name: /Delete all 2 unsaved queries\?/i }).waitFor();
    await dialog.locator('form [data-action="close-modal"]:focus').waitFor();
    assert.match(await dialog.innerText(), /3 recorded runs/i);
    assert.match(await dialog.innerText(), /Search and tab filters/i);
    assert.doesNotMatch(await dialog.innerText(), /0 charts/i);
    assert.ok(await dialog.locator(".app-modal-body").evaluate(node => node.scrollWidth <= node.clientWidth));
  }
  await openConfirmation();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.ok(await menu.evaluate(node => node.matches(":focus")));
  assert.equal(await search.inputValue(), "needle");
  assert.deepEqual(deletes, []);
  assert.deepEqual(runs(), [visible, visible, hidden, saved, elsewhere]);

  await page.setViewportSize({ width: 420, height: 844 });
  await openConfirmation();
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "DELETE" && r.url().endsWith("/api/sql/history")),
    submit.click(),
  ]);
  assert.equal((await response.json()).data.deletedCount, 2);
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(runs(), [saved, elsewhere]);
  assert.equal(store.getQueryHistoryItemById(saved, sample.id).title, "All notes");
  assert.equal(store.getQueryHistoryItemById(elsewhere, other.id).id, elsewhere);

  await menu.click();
  await page.locator('[data-action="open-clear-query-history-modal"]').click();
  await dialog.getByText(/No unsaved queries/i).first().waitFor();
  assert.ok(await submit.isDisabled());
  await page.keyboard.press("Escape");
  assert.deepEqual(deletes, ["/api/sql/history"]);
});

test("chart and history deletion previews show chart counts before deleting unsaved queries", async t => {
  const session = await openEditor(t);
  const { page, sample, services } = session;
  const { appStateStore, chartImageService } = services;
  const { query, first, replacement } = await seedPublishedCharts(session);
  appStateStore.toggleSaved(query.id, false, sample.id);
  const images = [first, replacement].map(chart => chartImageService.getChartImagePath(sample.id, chart.id));
  const deletes = [];
  page.on("request", request => {
    if (request.method() === "DELETE") deletes.push(new URL(request.url()).pathname);
  });

  async function checkImpact(kind, chartCount) {
    const form = page.locator(`[data-form="${kind}"]`);
    const warning = form.locator("[data-deletion-impact]");
    await warning.waitFor();
    await form.locator('[data-action="close-modal"]:focus').waitFor();
    assert.match(await warning.innerText(), /published PNGs?/i);
    assert.equal(parseInt(await form.locator("[data-impact-chart-count]").textContent(), 10), chartCount);
    assert.deepEqual(deletes, []);
    return form;
  }
  async function cancel(form) {
    await form.locator('[data-action="close-modal"]').click();
    await form.waitFor({ state: "detached" });
    assert.deepEqual(deletes, []);
    assert.equal(appStateStore.getQueryHistoryChartsForDatabase(sample.id).length, 2);
    assert.ok(images.every(filename => fs.existsSync(filename)));
  }

  await session.editor.waitFor();
  await page.goto(new URL(`#/charts/${query.id}`, page.url()).href);
  await page.locator(`[data-action="open-delete-query-chart-modal"][data-chart-id="${first.id}"]`).click();
  await cancel(await checkImpact("delete-query-chart", 1));

  await page.locator('nav a[href="#/editor"]').click();
  await page.waitForURL("**/#/editor");
  await page.reload();
  await page.locator(`.query-history-item-hit[data-history-id="${query.id}"]`).click();
  await page.locator('[data-action="open-delete-query-history-modal"]').click();
  await cancel(await checkImpact("delete-query-history-confirm", 2));
  await page.locator('[data-action="clear-query-history-selection"]').click();

  const summary = 'summary[aria-label="Query history actions"]';
  async function openDeleteUnsaved() {
    await page.locator(summary).click();
    await page.locator('[data-action="open-clear-query-history-modal"]').click();
    return checkImpact("clear-query-history-confirm", 2);
  }
  await cancel(await openDeleteUnsaved());
  await page.locator(`${summary}:focus`).waitFor();
  const clear = await openDeleteUnsaved();
  assert.match(await page.getByRole("dialog").innerText(), /Delete 1 unsaved query\?/i);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "DELETE" && r.url().endsWith("/api/sql/history")),
    clear.locator('button[type="submit"]').click(),
  ]);
  assert.equal(response.status(), 200);
  assert.ok(response.request().headers()["if-match"]);
  assert.equal((await response.json()).data.deletedCount, 1);
  await clear.waitFor({ state: "detached" });
  assert.deepEqual(deletes, ["/api/sql/history"]);
  assert.deepEqual(appStateStore.getQueryHistoryChartsForDatabase(sample.id), []);
  assert.ok(images.every(filename => !fs.existsSync(filename)));
});

test("retired Media Tagging links and APIs leave existing user tables intact", async t => {
  const { page, url, root, connectionManager } = await createBrowserSession(t, { sampleFile: null });
  const archive = connectionManager.createConnection({
    filePath: path.join(root, "archive.db"), makeActive: false,
    initialize: db => db.exec(`
      CREATE TABLE media_assets (id INTEGER PRIMARY KEY, path TEXT, tagged INTEGER);
      CREATE TABLE media_tags (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE media_asset_tags (media_asset_id INTEGER REFERENCES media_assets(id),
        media_tag_id INTEGER REFERENCES media_tags(id), PRIMARY KEY (media_asset_id, media_tag_id));
      INSERT INTO media_assets VALUES (1, 'lake.jpg', 1);
      INSERT INTO media_tags VALUES (2, 'Landscape');
      INSERT INTO media_asset_tags VALUES (1, 2);
    `),
  });
  const original = fs.readFileSync(archive.path);
  connectionManager.selectActiveConnection(archive.id);
  const api = url + "/api/media-tagging";
  const requests = [];
  page.on("request", r => { if (r.url().startsWith(api)) requests.push(r.url()); });
  for (const suffix of ["", "/queue"]) {
    await page.goto(url + "/#/media-tagging" + suffix);
    await page.getByRole("heading", { name: "404_SIGNAL" }).waitFor();
    await page.locator('#app-view [data-to="/connections"]').click();
    await page.locator(".connection-card.is-active").waitFor();
  }
  assert.deepEqual(requests, []);
  for (const suffix of ["", "/media-file?path=lake.jpg"]) {
    assert.equal((await page.request.get(api + suffix)).status(), 404, suffix);
  }
  for (const action of ["preview", "config", "tag-table/create", "mapping-table/create", "tags", "tags/delete", "skip", "apply"]) {
    assert.equal((await page.request.post(api + "/" + action, { data: {} })).status(), 404, action);
  }

  await page.goto(url + "/" + tableHash(archive, "media_tags"));
  await page.locator('[data-action="select-data-row"]').getByText("Landscape", { exact: true }).waitFor();
  assert.deepEqual(fs.readFileSync(archive.path), original);
});

test("the open transaction survives reload and the editor keeps its draft across Commit and Rollback", async t => {
  const session = await openEditor(t);
  const { page, editor, sample, queryWorker } = session;
  const draft = "SELECT title FROM notes ORDER BY id;";
  for (const resolution of ["rollback", "commit"]) {
    const transactionId = await beginTransaction(session);
    await editor.fill(draft);
    await page.reload();
    await page.locator("[data-transaction-status]").filter({ hasText: /transaction open/i }).waitFor();
    assert.equal(queryWorker.transactionId, transactionId);
    assert.equal(await editor.inputValue(), draft);

    await resolveTransaction(session, resolution);
    assert.equal(await editor.inputValue(), draft);
    assert.deepEqual(committedTitles(sample), resolution === "commit" ? ["pending"] : []);
  }
});

test("Query and Browse exports warn while the editor has uncommitted changes", async t => {
  const session = await openEditor(t);
  const { page, editor, sample } = session;
  const warning = page.locator("#modal-root [data-transaction-export-warning]");
  const cancel = page.locator('[data-export-modal] [data-action="close-modal"]');
  await beginTransaction(session);
  await editor.fill("SELECT title FROM notes;");
  await page.locator('[data-action="open-query-export-modal"]').click();
  await warning.waitFor();
  assert.match(await warning.innerText(), /uncommitted/i);
  await cancel.click();
  await warning.waitFor({ state: "detached" });

  await page.locator('nav a[data-group="data"]').click();
  await waitForTableUrl(page, sample);
  await page.getByText(/table duplicates may include uncommitted changes/i).waitFor();
  await page.locator('[data-action="open-data-export-modal"]').click();
  await warning.waitFor();
  assert.match(await warning.innerText(), /uncommitted/i);
  await cancel.click();
  await warning.waitFor({ state: "detached" });
  await page.locator('nav a[href="#/editor"]').click();
  await resolveTransaction(session, "rollback");
  await page.locator('[data-action="open-query-export-modal"]').click();
  await cancel.waitFor();
  assert.equal(await warning.count(), 0);
});

const startupPaths = ["/api/connections/active", "/api/connections/recent", "/api/connections/tags", "/api/settings"];

function trackStartupRequests(page) {
  const requests = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) requests.push(`${request.method()} ${pathname}`);
  });
  return requests;
}

test("local feature libraries load on demand and are reused on return", t =>
  require("./feature-loading.cjs")(t, createBrowserSession, seedPublishedCharts));

test("a failed ECharts request can be retried for all cards and still publishes a PNG", async t => {
  const session = await createBrowserSession(t);
  const { page, url } = session;
  const { query, first } = await seedPublishedCharts(session);
  let requests = 0;
  await page.route("**/vendor/echarts/dist/echarts.min.js", route =>
    ++requests === 1 ? route.abort() : route.continue());
  await page.goto(`${url}/#/charts/${query.id}`);
  const charts = page.locator("[data-query-chart-id]");
  await charts.locator("[data-chart-load-error]").nth(1).waitFor();
  const save = page.locator(`[data-action="export-query-chart-png"][data-chart-id="${first.id}"]`);
  assert.equal(await save.isDisabled(), true);
  await Promise.all([
    waitForSuccessfulPost(page, `/api/charts/${first.id}/png`),
    charts.first().locator("[data-retry-chart-load]").click(),
  ]);
  for (const chart of await charts.all()) await chart.locator("canvas").first().waitFor();
  assert.equal(requests, 2);
  assert.equal(await save.isEnabled(), true);
});

test("leaving Charts during the first script request never paints or publishes a stale chart", async t => {
  const session = await openEditor(t);
  const { page, editor, url } = session;
  await editor.waitFor();
  const { query } = await seedPublishedCharts(session);
  const gate = Promise.withResolvers();
  const publications = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/png")) publications.push(request.url());
  });
  await page.route("**/vendor/echarts/dist/echarts.min.js", async route => {
    await gate.promise;
    await route.continue();
  });
  try {
    await page.goto(`${url}/#/charts/${query.id}`);
    await page.locator("[data-chart-loading]").first().waitFor();
    await page.goto(`${url}/#/editor`);
    await editor.waitFor();
  } finally {
    gate.resolve();
  }
  await page.waitForFunction(() => typeof window.echarts?.init === "function");
  assert.equal(await page.locator("[data-query-chart-id]").count(), 0);
  assert.deepEqual(publications, []);
});

async function checkMobileConnectionActions(page, container) {
  const { width, height } = page.viewportSize();
  for (const [label, selector] of [
    ["Open Database", '[data-modal="open-connection"]'],
    ["Create Database", '[data-modal="create-connection"]'],
    ["Find Installed Databases", '[data-action="open-database-discovery"]'],
  ]) {
    assert.equal(await page.locator(selector).count(), 1, label);
    const button = page.locator(container).getByRole("button", { name: label, exact: true });
    const box = await button.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height,
      `${label} is outside the viewport: ${JSON.stringify(box)}`);
  }
}

test("startup and reload show empty Connections with only four API calls and one set of actions", async t => {
  const { page, url } = await createBrowserSession(t, { sampleFile: null });
  await page.setViewportSize({ width: 390, height: 844 });
  const requests = trackStartupRequests(page);
  for (const navigate of [() => page.goto(`${url}/`), () => page.reload()]) {
    requests.length = 0;
    const responses = startupPaths.map(async path => {
      const response = await page.waitForResponse(`**${path}`);
      assert.ok(response.ok() || response.status() === 304);
      await response.finished();
    });
    await Promise.all([...responses, navigate()]);
    await page.locator(".connections-empty").waitFor();
    assert.equal(page.url(), url + "/#/connections");
    assert.equal(await page.locator(".connection-card").count(), 0);
    await checkMobileConnectionActions(page, ".connections-empty");
    assert.deepEqual(requests.toSorted(), startupPaths.map(path => `GET ${path}`));
  }
});

test("a direct Sheets startup loads the linked table once without fetching query history", async t => {
  const { page, url, sample, connectionManager } = await createBrowserSession(t);
  connectionManager.getActiveDatabase().exec("CREATE TABLE archive (id INTEGER PRIMARY KEY); INSERT INTO notes (title) VALUES ('Linked note')");
  const requests = trackStartupRequests(page);
  await page.goto(`${url}/${tableHash(sample, "notes", "sheets")}`);
  await page.locator('[data-sheet-cell][data-column-name="title"]').getByText("Linked note", { exact: true }).waitFor();
  await waitForTableUrl(page, sample, "notes", "sheets");
  await page.locator("#status-bar [data-db-main-size]").waitFor();
  const expected = [...startupPaths, "/api/db/status", "/api/data", "/api/data/notes"];
  assert.deepEqual(requests.toSorted(), expected.map(path => `GET ${path}`).sort());
});

async function waitForNotesOverview(page) {
  // The URL changes before the server has finished reading the selected file.
  await page.locator("[data-top-tables] tbody tr").filter({ hasText: "notes" }).waitFor();
  assert.equal(new URL(page.url()).hash, "#/overview");
}

test("the logo opens Connections with the active file first and accessible actions on a narrow screen", async t => {
  const { page, editor, sample, other, root } = await openEditor(t, {
    sampleFile: "projects/customer-reports/annual-finances/archives/sample.db",
    withSecondConnection: true,
  });
  const discovery = [];
  await page.route("**/api/connections/discovery/**", route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    discovery.push(`${request.method()} ${pathname}`);
    if (pathname !== "/api/connections/discovery/locations") return route.abort();
    return route.fulfill({ json: { success: true, data: [{ key: "fixture", label: "Test folder", path: root }] } });
  });
  await editor.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.top-nav-brand[href="#/connections"]').click();
  const active = page.locator(".connection-card.is-active");
  await active.locator(".connection-card__copy").focus();
  await active.getByRole("tooltip").waitFor();
  assert.equal(await active.getByRole("tooltip").textContent(), sample.path);
  assert.equal(new URL(page.url()).hash, "#/connections");
  assert.deepEqual(await connectionCardIds(page), [sample.id, other.id]);
  assert.doesNotMatch(await active.innerText(), /read[\s\/_&-]+(?:write|only)/i);
  await checkMobileConnectionActions(page, ".connections-header");

  const modal = page.locator("#modal-root");
  const heading = modal.locator("h2");
  for (const [label, title, content] of [
    ["Open Database", "Open database", '[data-form="open-connection"]'],
    ["Create Database", "Create database", '[data-form="create-connection"]'],
  ]) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await modal.locator(content).waitFor({ state: "attached" });
    await heading.waitFor();
    assert.equal((await heading.textContent()).trim(), title);
    await page.keyboard.press("Escape");
    await heading.waitFor({ state: "detached" });
  }
  await page.getByRole("button", { name: "Find Installed Databases" }).click();
  await page.locator('[data-location-key="fixture"]').waitFor();
  assert.equal(new URL(page.url()).hash, "#/discovery");
  assert.equal(await modal.locator("dialog").count(), 0);
  assert.deepEqual(discovery, ["GET /api/connections/discovery/locations"]);
  await page.goBack();
  await page.locator('[data-action="open-database-discovery"]:focus').waitFor();
  await active.getByRole("button", { name: "Open Overview" }).click();
  await waitForNotesOverview(page);
});

function connectionCardIds(page) {
  return page.locator('.connection-card [data-action="select-connection"]').evaluateAll(
    buttons => buttons.map(button => button.dataset.connectionId)
  );
}

test("the root hash lists last used files before discovered files and reopens in the saved mode", async t => {
  const { page, url, root, sample, other, connectionManager } = await createBrowserSession(t, { withSecondConnection: true });
  // Discovery writes a newer timestamp without actually opening the database.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() - 2000 });
  const previous = connectionManager.createConnection({ filePath: path.join(root, "previous.db") });
  t.mock.timers.tick(1000);
  connectionManager.openConnection({ filePath: sample.path, readOnly: true });
  connectionManager.selectActiveConnection(other.id);
  connectionManager.removeRecentConnection(other.id);
  t.mock.timers.tick(1000);
  connectionManager.rememberConnection({ filePath: other.path, makeActive: false, readOnly: true });
  t.mock.timers.reset();
  assert.equal(connectionManager.getActiveConnection(), null);

  await page.goto(url + "/#/");
  const recent = page.locator(".connection-card").first();
  await recent.waitFor();
  assert.equal(page.url(), url + "/#/connections");
  assert.equal(await page.locator(".connection-card.is-active").count(), 0);
  assert.deepEqual(await connectionCardIds(page), [sample.id, previous.id, other.id]);
  assert.deepEqual((await recent.innerText()).match(/read[ _-]only/gi), ["Read only"]);
  await Promise.all([
    waitForSuccessfulPost(page, "/api/connections/select-active"),
    recent.getByRole("button", { name: "Set Active" }).press("Space"),
  ]);
  await waitForNotesOverview(page);
  assert.equal(connectionManager.getActiveConnection().id, sample.id);
  assert.equal(connectionManager.getActiveDatabase().readonly, true);
});

test("connection cards use database icons while sidebar and dialog initials follow edits and filters", async t => {
  const { page, url, root, sample, other } = await createBrowserSession(t, {
    sampleFile: "customer_data.sqlite3", withSecondConnection: true,
  });
  const imageDir = path.join(root, "db_logos");
  fs.mkdirSync(imageDir);
  fs.writeFileSync(path.join(imageDir, "private.png"), "legacy image");
  assert.equal((await page.request.get(url + "/db_logos/private.png")).status(), 404);

  await page.goto(url + "/#/connections");
  const card = page.locator(".connection-card.is-active");
  const sidebar = page.locator(".sidebar-footer-card");
  const icon = card.locator(".connection-card__icon");
  const inactive = page.locator(".connection-card:not(.is-active) .connection-card__icon");
  const readColor = locator => locator.evaluate(node => getComputedStyle(node).color);
  const color = await readColor(sidebar.locator(".connection-avatar"));
  const activeColor = await readColor(icon);
  const inactiveColor = await readColor(inactive);
  assert.notEqual(inactiveColor, await readColor(card.locator(".connection-card__active")));
  assert.equal(await page.locator(".connection-card .connection-avatar").count(), 0);
  async function checkCard(label) {
    assert.equal(await card.locator(".connection-card__name").innerText(), label);
    assert.equal(await readColor(icon), activeColor);
    assert.equal((await icon.textContent()).trim(), "database");
  }
  async function checkAvatar(parent, letters, size) {
    const mark = parent.locator(".connection-avatar");
    await mark.filter({ hasText: letters }).waitFor();
    assert.deepEqual(await mark.evaluate(node => [
      node.textContent, getComputedStyle(node).color, node.offsetWidth, node.offsetHeight,
    ]), [letters, color, size, size]);
  }

  await checkCard(sample.label);
  await checkAvatar(sidebar, "CD", 32);
  await sidebar.click();
  await checkAvatar(page.locator(`.sidebar-db-picker-card[data-connection-id="${sample.id}"]`), "CD", 32);
  assert.equal(await page.locator(`.sidebar-db-picker-card[data-connection-id="${other.id}"] .connection-avatar`).textContent(), "OT");
  await sidebar.click();
  await card.locator(".connection-card__menu-toggle").click();
  await page.locator('.connection-card__menu:visible [data-action="edit-connection"]').click();
  const form = page.locator('[data-form="edit-connection"]');
  await checkAvatar(form, "CD", 64);
  assert.equal(await form.locator('input[type="file"], img').count(), 0);

  await form.locator('[name="label"]').fill("Production Database");
  await checkAvatar(form, "PD", 64);
  await form.locator('[data-bind="edit-connection-tag-query"]').fill("Research");
  await form.locator('[data-action="create-edit-connection-tag"]').click();
  await checkAvatar(form, "PD", 64);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "PATCH" && r.url().endsWith("/recent/" + sample.id)),
    form.locator('[type="submit"]').click(),
  ]);
  assert.equal(response.status(), 200);
  assert.deepEqual(response.request().postDataJSON(), {
    path: sample.path, label: "Production Database", readOnly: false, tags: ["Research"],
  });
  const { data } = await response.json();
  assert.equal("logoUrl" in data || "logoPath" in data, false);
  await card.locator(".connection-user-tag").filter({ hasText: "Research" }).waitFor();
  await checkCard("Production Database");
  await checkAvatar(sidebar, "PD", 32);
  await page.locator(".connection-tag-filter summary").click();
  await page.locator('[data-bind="connection-tag-filter"]').check();
  await page.locator(".connection-card:not(.is-active)").waitFor({ state: "detached" });
  await checkCard("Production Database");

  await page.reload();
  await checkCard("Production Database");
  assert.deepEqual(await connectionCardIds(page), [sample.id, other.id]);
  const search = page.locator("[data-connections-search-input]");
  await search.fill("other.db");
  assert.deepEqual(await connectionCardIds(page), [other.id]);
  assert.equal(await readColor(inactive), inactiveColor);
  assert.equal((await inactive.textContent()).trim(), "database");
  await search.fill("research");
  assert.deepEqual(await connectionCardIds(page), [sample.id]);
  await checkCard("Production Database");
});

test("shared dialogs use readable headings and actions that fit a narrow screen", async t => {
  const { page, url } = await createBrowserSession(t);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(url + "/#/connections");
  await page.locator(".connection-card.is-active").waitFor();
  const issues = await page.evaluate(async () => {
    const { getState } = await import("/js/store.js");
    const { renderModal } = await import("/js/components/modal.js");
    const { replaceChildrenFromRenderedMarkup } = await import("/js/utils/dom.js");
    const state = getState();
    const db = state.connections.active;
    const column = { tableName: "notes", columnName: "noteTitle", newColumnName: "title" };
    const tag = "CustomerBillingAndReportingProduction";
    const change = { action: "changed", objectType: "column", name: "noteTitle", before: "TEXT", after: "columnName".repeat(12) };
    const diff = {
      summary: { schemaChanges: 1 },
      schema: { added: [], removed: [], changed: [{ name: "notes", changes: [change] }] },
      data: { tables: [] },
    };
    const backups = { ...state.backups, diff: { ...state.backups.diff, data: diff } };
    const cases = [
      "open-connection", "create-connection", "transaction-switch",
      { kind: "edit-connection", connection: db, assignedTags: [{ name: tag }] },
      "import-sql", "create-backup", { kind: "create-backup", backupDatabase: db.label }, "edit-backup", "delete-backup",
      { kind: "backup-safety", operation: "query" }, { kind: "backup-safety", operation: "restore", restoreTargetLabel: db.label },
      "backup-restore-preview", { kind: "generate-types", scope: "all", result: { files: [{ fileName: "Note.ts" }] } },
      { kind: "generate-data", tableName: "notes", rowCount: 10 }, "delete-row", "row-update-preview",
      { kind: "rename-data-sheet-column", ...column }, { kind: "delete-data-sheet-column", ...column },
      "chart-editor", "delete-chart", "delete-query-history", "clear-query-history", "discard-table-draft",
      "delete-api-token", "query-export", "data-export", { kind: "copy-column", ...column, copyMode: "markdown-todo" },
    ];
    const issues = [];
    const host = document.body.appendChild(document.createElement("div"));
    await document.fonts.ready;
    for (const entry of cases) {
      const modal = typeof entry === "string" ? { kind: entry } : entry;
      replaceChildrenFromRenderedMarkup(host, renderModal({ ...state, backups, modal }));
      const heading = host.querySelector("#app-modal-title");
      const body = host.querySelector(".app-modal-body");
      const buttons = body.querySelectorAll("button:is(.standard-button, .signature-button, .delete-button)");
      const name = modal.kind + " " + heading.textContent.trim();
      if (heading.parentElement.textContent.includes("//")) issues.push(name + " has a technical subtitle");
      if (!buttons.length || body.scrollWidth > body.clientWidth) issues.push(name + " missing actions or overflow");
      for (const hint of body.querySelectorAll(".leading-5, .connection-edit-tag-chip__label")) {
        if (hint.clientWidth && hint.scrollWidth > hint.clientWidth) issues.push(name + " clipped: " + hint.innerText);
      }
      for (const element of [heading, ...buttons, ...body.querySelectorAll(".app-modal-label")]) {
        const style = getComputedStyle(element);
        const size = element === heading ? "22px" : element.matches(".app-modal-label") ? "14px" : "13px";
        const box = element.getBoundingClientRect();
        if (style.fontSize !== size || style.textTransform === "uppercase" || box.left < 0 || box.right > innerWidth) {
          issues.push(name + " incorrectly styled or off screen: " + element.innerText);
        }
      }
    }
    host.remove();
    return issues;
  });
  assert.deepEqual(issues, []);
});

test("Open Database contains keyboard focus and restores the Connections trigger on Cancel and Escape", async t => {
  const { page } = await openEditor(t, { withSecondConnection: true });
  await page.locator('nav a[href="#/connections"]').click();
  await page.locator("[data-connections-search-input]").waitFor();
  const trigger = '[data-action="open-modal"][data-modal="open-connection"]';
  const dialog = page.getByRole("dialog", { name: /^Open Database$/i });
  const close = dialog.getByRole("button", { name: "Close dialog", exact: true });
  async function checkOpened() {
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute("aria-modal"), "true");
    await dialog.locator('input[name="path"]:focus').waitFor();
    assert.ok(await dialog.getByRole("textbox", { name: /^SQLite File Path$/i }).isVisible());
  }
  async function checkClosed() {
    await dialog.waitFor({ state: "hidden" });
    await page.locator(`${trigger}:focus`).waitFor();
  }

  await page.locator(trigger).click();
  await checkOpened();
  await page.keyboard.press("Shift+Tab");
  assert.ok(await close.evaluate(button => button.matches(":focus")));
  await page.keyboard.press("Shift+Tab");
  await dialog.locator('button[type="submit"]:focus').waitFor();
  await page.keyboard.press("Tab");
  assert.ok(await close.evaluate(button => button.matches(":focus")));
  await page.keyboard.press("/");
  assert.ok(await close.evaluate(button => button.matches(":focus")));
  await dialog.getByRole("button", { name: /^Cancel$/i }).click();
  await checkClosed();

  await page.keyboard.press("Enter");
  await checkOpened();
  await page.keyboard.type("/tmp/draft.db");
  await page.keyboard.press("Escape");
  assert.equal(await dialog.locator('input[name="path"]:focus').inputValue(), "");
  await page.keyboard.press("Escape");
  await checkClosed();
  await page.keyboard.press("/");
  await page.locator("[data-connections-search-input]:focus").waitFor();
});

test("Open Database keeps the label and read-only choice when retrying a missing path", async t => {
  const { page, root, sample, other, connectionManager } = await openEditor(t, { withSecondConnection: true });
  await page.locator('nav a[href="#/connections"]').click();
  await page.locator('[data-action="open-modal"][data-modal="open-connection"]').click();
  const form = page.locator('[data-form="open-connection"]');
  const file = form.locator('input[name="path"]');
  const label = form.locator('input[name="label"]');
  const readOnly = form.locator('input[name="readOnly"]');
  const submit = form.locator('button[type="submit"]');
  const missing = path.join(root, "missing.db");
  const name = "Research & notes";
  await file.fill(missing);
  await label.fill(name);
  await readOnly.check();
  const [failed] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/api/connections/open")),
    submit.click(),
  ]);
  assert.equal(failed.status(), 404);
  assert.equal((await failed.json()).error.code, "NOT_FOUND");
  await form.locator("#open-database-path-error").filter({ hasText: /\S/ }).waitFor();
  await form.locator('input[name="path"]:focus').waitFor();
  assert.equal(await file.getAttribute("aria-invalid"), "true");
  assert.match(await file.getAttribute("aria-describedby"), /(?:^|\s)open-database-path-error(?:\s|$)/);
  assert.equal(await file.inputValue(), missing);
  assert.equal(await label.inputValue(), name);
  assert.ok(await readOnly.isChecked());
  assert.equal(connectionManager.getActiveConnection().id, sample.id);

  await file.fill(other.path);
  assert.equal(await file.getAttribute("aria-invalid"), null);
  assert.equal(await file.getAttribute("aria-describedby"), null);
  assert.equal(await form.locator("#open-database-path-error").count(), 0);
  const [opened] = await Promise.all([waitForSuccessfulPost(page, "/api/connections/open"), submit.click()]);
  assert.deepEqual(opened.request().postDataJSON(), { path: other.path, label: name, readOnly: true });
  await waitForNotesOverview(page);
  await form.waitFor({ state: "detached" });
  const active = connectionManager.getActiveConnection();
  assert.equal(active.id, other.id);
  assert.equal(active.label, name);
  assert.equal(active.readOnly, true);
  assert.equal(connectionManager.getActiveDatabase().readonly, true);
});

test("Generate Data updates examples without writing and inserts only the confirmed rows", async t => {
  const { page, url, sample, connectionManager } = await createBrowserSession(t);
  const db = connectionManager.getActiveDatabase();
  db.exec("ALTER TABLE notes ADD COLUMN is_public INTEGER CHECK (is_public IN (0, 1))");
  const stored = db.prepare("SELECT title, is_public FROM notes");
  const preview = "/api/data/notes/generate/preview";
  const write = "/api/data/notes/generate/insert";
  const inserts = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === write) inserts.push(request.postDataJSON().rowCount);
  });

  await page.goto(url + "/" + tableHash(sample));
  const form = page.locator('[data-form="generate-data"]');
  const count = form.locator('input[name="rowCount"]');
  const probability = form.locator('[data-field="trueProbability"]');
  const rows = form.locator(".synthetic-generator-preview tbody tr");
  const insert = form.locator('button[type="submit"]');
  await Promise.all([
    waitForSuccessfulPost(page, preview),
    page.locator('[data-action="open-generate-data-modal"]').click(),
  ]);
  await rows.nth(2).waitFor();
  assert.equal(await rows.count(), 3);
  assert.match(await insert.textContent(), /Insert 100 rows into notes/);
  assert.equal(await form.getByText("No options", { exact: true }).count(), 0);
  assert.equal(await form.getByText("True probability (%)", { exact: true }).isVisible(), true);
  assert.deepEqual(stored.all(), []);

  await probability.fill("101");
  await form.getByRole("alert").waitFor();
  assert.equal(await insert.isDisabled(), true);
  assert.equal(await rows.count(), 0);

  for (const [percent, expected] of [["0", "0"], ["100", "1"]]) {
    await Promise.all([waitForSuccessfulPost(page, preview), probability.fill(percent)]);
    const flags = rows.locator("td:last-child");
    await flags.nth(2).filter({ hasText: expected }).waitFor();
    assert.deepEqual(await flags.allTextContents(), [expected, expected, expected]);
    assert.ok(await probability.evaluate(node => document.activeElement === node));
  }
  await form.locator('select[data-column-name="title"]').selectOption("static");
  await form.locator('input[data-column-name="title"][data-field="value"]').fill("Ready");
  await rows.getByText("Ready", { exact: true }).nth(2).waitFor();

  await count.fill("0");
  await rows.first().waitFor({ state: "hidden" });
  assert.equal(await count.evaluate(node => node.checkValidity()), false);
  assert.equal(await insert.isDisabled(), true);
  await count.press("Enter");
  await Promise.all([waitForSuccessfulPost(page, preview), count.fill("1")]);
  await rows.getByText("Ready", { exact: true }).first().waitFor();
  assert.equal(await rows.count(), 1);
  assert.match(await insert.textContent(), /Insert 1 row into notes/);
  assert.ok(await count.evaluate(node => document.activeElement === node));
  assert.deepEqual(inserts, []);
  assert.deepEqual(stored.all(), []);

  await Promise.all([waitForSuccessfulPost(page, write), insert.click()]);
  await form.waitFor({ state: "detached" });
  assert.deepEqual(inserts, [1]);
  assert.deepEqual(stored.all(), [{ title: "Ready", is_public: 1 }]);
});

test("Generate Data previews rows on a read-only database without allowing insertion", async t => {
  const { page, other, connectionManager } = await openEditor(t, { withSecondConnection: true });
  await page.locator('nav a[href="#/connections"]').click();
  await page.locator('[data-action="open-modal"][data-modal="open-connection"]').click();
  const open = page.locator('[data-form="open-connection"]');
  await open.locator('input[name="path"]').fill(other.path);
  await open.locator('input[name="readOnly"]').check();
  await open.locator('button[type="submit"]').click();
  await page.waitForURL("**/#/overview");
  assert.equal(connectionManager.getActiveConnection().id, other.id);
  assert.equal(connectionManager.getActiveDatabase().readonly, true);

  await page.locator('nav a[data-group="data"]').click();
  const posts = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (request.method() === "POST" && /\/generate\/(preview|insert)$/.test(pathname)) posts.push(pathname);
  });
  const preview = "/api/data/notes/generate/preview";
  await Promise.all([
    waitForSuccessfulPost(page, preview),
    page.locator('[data-action="open-generate-data-modal"]').click(),
  ]);
  const form = page.locator('[data-form="generate-data"]');
  const insert = form.locator('button[type="submit"]');
  const count = form.locator('input[name="rowCount"]');
  const reason = form.getByText(/read-only/i);
  await reason.waitFor();
  const reasonId = await reason.getAttribute("id");
  assert.ok(reasonId);
  assert.ok((await insert.getAttribute("aria-describedby"))?.split(/\s+/).includes(reasonId));
  assert.equal(await insert.evaluate(button => button.disabled), true);
  const rows = form.locator(".synthetic-generator-preview tbody tr");
  await rows.nth(2).waitFor();
  await Promise.all([waitForSuccessfulPost(page, preview), count.fill("2")]);
  await rows.nth(2).waitFor({ state: "detached" });
  await rows.first().waitFor();
  assert.equal(await rows.count(), 2);
  assert.match(await insert.textContent(), /Insert 2 rows into notes/);
  assert.equal(await insert.evaluate(button => button.disabled), true);

  const refresh = form.locator('[data-action="preview-generate-data"]');
  await Promise.all([
    waitForSuccessfulPost(page, preview),
    refresh.press("Enter"),
  ]);
  await rows.nth(1).waitFor();
  assert.ok(await refresh.evaluate(node => document.activeElement === node));
  await count.press("Enter");
  assert.ok(await form.evaluate(node => node.checkValidity()));
  await form.evaluate(node => node.requestSubmit());
  await form.locator('[data-action="close-modal"]').click();
  await form.waitFor({ state: "detached" });
  assert.deepEqual(posts, [preview, preview, preview]);
  assert.deepEqual(committedTitles(other), ["Other database"]);
});

require("./fixtures/connection-cards.cjs").connectionCardTests(createBrowserSession, waitForNotesOverview);

test("the active connection card keeps an open transaction in Overview and guards removal", async t => {
  const session = await openEditor(t);
  const { page, sample, queryWorker, connectionManager } = session;
  const transactionId = await beginTransaction(session);
  const connections = page.locator('nav a[href="#/connections"]');
  const active = page.locator(".connection-card.is-active");
  const writes = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (request.method() !== "GET" && pathname.startsWith("/api/connections/")) writes.push(pathname);
  });
  await connections.click();
  await active.locator(".connection-card__icon").click();
  await waitForNotesOverview(page);
  assert.equal(queryWorker.transactionId, transactionId);
  await connections.click();
  await active.locator(".connection-card__menu-toggle").click();
  await page.locator('.connection-card__menu:visible [data-action="remove-connection"]').click();
  await page.locator("[data-transaction-switch]").filter({ hasText: "closing this connection" }).waitFor();
  await page.keyboard.press("Escape");
  await active.locator(".connection-card__menu-toggle:focus").waitFor();
  assert.deepEqual(writes, []);
  assert.equal(connectionManager.getActiveConnection().id, sample.id);
  assert.equal(queryWorker.transactionId, transactionId);
  assert.deepEqual(committedTitles(sample), []);
  await page.locator('nav a[href="#/editor"]').click();
  await resolveTransaction(session, "rollback");
});

for (const resolution of ["commit", "rollback"]) {
  test(`switching databases can be cancelled, then completed with ${resolution} on the original file`, async t => {
    const session = await openEditor(t, { withSecondConnection: true });
    const { page, sample, other, connectionManager, queryWorker } = session;
    const transactionId = await beginTransaction(session);
    await page.locator('nav a[href="#/connections"]').click();
    const switchDatabase = page.locator(`.connection-card [data-action="select-connection"][data-connection-id="${other.id}"]`);
    const resolve = page.locator(`[data-action="resolve-transaction-switch"][data-resolution="${resolution}"]`);
    const expectedPosts = ["/api/sql/transaction", "/api/connections/select-active"];
    const posts = [];
    page.on("request", request => {
      const { pathname } = new URL(request.url());
      if (request.method() === "POST" && expectedPosts.includes(pathname)) posts.push(pathname);
    });
    if (resolution === "commit") await switchDatabase.click();
    else await page.locator(".connection-card:not(.is-active) .connection-card__icon").click();
    await resolve.waitFor();
    await page.locator('[data-transaction-switch] [data-action="close-modal"]').click();
    await resolve.waitFor({ state: "detached" });
    assert.ok(await switchDatabase.evaluate(button => button.matches(":focus")));
    assert.deepEqual(posts, []);
    assert.equal(connectionManager.getActiveConnection().id, sample.id);
    assert.equal(queryWorker.transactionId, transactionId);
    assert.deepEqual(committedTitles(sample), []);

    await switchDatabase.press("Enter");
    await resolve.waitFor();
    assert.deepEqual(posts, []);
    await Promise.all([
      ...expectedPosts.map(pathname => waitForSuccessfulPost(page, pathname)),
      resolve.click(),
    ]);
    await waitForNotesOverview(page);
    await page.locator("#status-bar .status-bar-text").filter({ hasText: other.label }).waitFor();
    assert.deepEqual(posts, expectedPosts);
    assert.equal(connectionManager.getActiveConnection().id, other.id);
    assert.equal(queryWorker.transactionId, null);
    assert.deepEqual(committedTitles(sample), resolution === "commit" ? ["pending"] : []);
    assert.deepEqual(committedTitles(other), ["Other database"]);
  });
}

async function openLargeSheet(t, { filtered = false } = {}) {
  const { page, editor, sample, connectionManager } = await openEditor(t);
  const db = connectionManager.getActiveDatabase();
  db.exec(`
    WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 5000)
    INSERT INTO notes (id, title) SELECT n * 10, 'Note ' || n FROM seq;
  `);
  await editor.waitFor();
  if (filtered) {
    await page.goto(new URL(tableHash(sample), page.url()).href);
    await page.locator('[data-bind="data-filter-operator"]').selectOption(">");
    await page.locator('[data-bind="data-search-query"]').fill("20000");
    await page.locator("[data-table-scope]").filter({ hasText: /3,000 of 5,000 rows/i }).waitFor();
  }
  const reads = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/data/notes") reads.push(url.searchParams);
  });
  await page.goto(new URL(tableHash(sample, "notes", "sheets"), page.url()).href);
  const grid = page.locator("[data-sheets-infinite-scroll]");
  const title = index => grid.locator(`[data-sheet-cell][data-column-name="title"][data-row-index="${index}"]`);
  async function jump(fraction, index, text) {
    await grid.evaluate((node, position) => {
      node.scrollTop = position * (node.scrollHeight - node.clientHeight);
    }, fraction);
    await title(index).getByText(text, { exact: true }).waitFor();
    await grid.locator("td.data-sheet-row-number").nth(99).waitFor({ state: "detached" });
    const number = await title(index).evaluate(cell => cell.closest("tr").querySelector("td.data-sheet-row-number").innerText);
    assert.equal(number.trim(), (index + 1).toLocaleString("en-US"));
  }
  await title(0).getByText(filtered ? "Note 2001" : "Note 1", { exact: true }).waitFor();
  return { page, db, sample, grid, reads, title, jump };
}

test("virtual Sheets jumps to the last row and fetches an evicted page again", async t => {
  const { db, reads, title, jump, grid } = await openLargeSheet(t);
  const mounted = grid.locator("td.data-sheet-row-number");
  await jump(0, 0, "Note 1");
  const firstCount = await mounted.count();
  assert.equal(await title(4999).count(), 0);
  await jump(1, 4999, "Note 5000");
  t.diagnostic(`Sheets with 5000 rows mounted ${firstCount} data rows at the start and ${await mounted.count()} at the end`);
  assert.equal(await title(0).count(), 0);
  assert.ok(reads.some(params => params.get("offset") === "4900"));
  assert.ok(reads.length <= 5, "Jumping to the end should skip intermediate pages");

  // Five adjacent pages should evict the last hundred rows, even without another long jump.
  for (const index of [4850, 4750, 4650, 4550, 4450]) {
    await jump(index / 5000, index, `Note ${index + 1}`);
  }
  db.exec("UPDATE notes SET title = 'Reloaded' WHERE id = 50000");
  const before = reads.length;
  await jump(1, 4999, "Reloaded");
  assert.ok(reads.slice(before).some(params => params.get("offset") === "4900"));
  await jump(0, 0, "Note 1");
  assert.ok(reads.every(params => params.get("limit") === "100"));
});

test("virtual Sheets preserves a focused cell when the next page arrives", async t => {
  const { title, jump } = await openLargeSheet(t);
  await title(5).focus();
  const cell = await title(5).elementHandle();
  await jump(90 / 5000, 103, "Note 104");
  assert.ok(await cell.evaluate(node => node === document.activeElement));
  await jump(0, 0, "Note 1");
  assert.ok(await cell.evaluate(node => node === document.activeElement));
});

test("virtual Sheets keeps an offscreen draft focused and saves the filtered, sorted row by identity", async t => {
  const { page, sample, grid, title, jump } = await openLargeSheet(t, { filtered: true });
  const header = grid.locator('[data-data-sheet-header][data-column-name="id"]');
  for (const direction of ["ascending", "descending"]) {
    await header.locator("summary").click();
    await header.locator('[data-action="sort-data-column"]').click();
    await header.and(page.locator(`[aria-sort="${direction}"]`)).waitFor();
  }
  await title(0).getByText("Note 5000", { exact: true }).waitFor();
  await jump(1, 2999, "Note 2001");
  await title(2999).click();
  const input = title(2999).locator('[data-bind="data-sheet-value"]');
  await input.fill("Changed offscreen");
  const focused = await input.elementHandle();
  await jump(0, 0, "Note 5000");
  assert.ok(await focused.evaluate(node => node === document.activeElement));
  assert.equal(await input.inputValue(), "Changed offscreen");
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "PATCH" && new URL(r.url()).pathname === "/api/data/notes/rows"),
    page.keyboard.press("Enter"),
  ]);
  assert.equal(response.status(), 200);
  assert.equal(response.request().postDataJSON().identity.values.id, 20010);
  await input.waitFor({ state: "detached" });
  assert.equal(committedTitles(sample)[2000], "Changed offscreen");
  await jump(1, 2999, "Changed offscreen");
});

async function addSheetNote(page) {
  const add = page.locator('[data-action="insert-data-sheet-row"]');
  await add.waitFor();
  assert.equal(await add.count(), 1);
  assert.ok(await add.evaluate(button => {
    const box = button.getBoundingClientRect();
    return button.closest("[data-data-workspace] header") !== null && box.left >= 0 && box.right <= innerWidth;
  }));
  assert.match(await add.innerText(), /Add row/i);
  const [response] = await Promise.all([
    waitForSuccessfulPost(page, "/api/data/notes/rows"),
    add.click(),
  ]);
  const { row } = (await response.json()).data;
  const show = page.locator('[data-action="show-new-sheet-row"]').filter({ hasText: /Show new row/i });
  await show.waitFor();
  return { show, id: row.__identity.values.id };
}

test("Sheets adds a row from the middle of a large table and returns focus without jumping to the end", async t => {
  const { page, grid, reads, title, jump, sample } = await openLargeSheet(t);
  await jump(0.45, 2250, "Note 2251");
  assert.ok(reads.every(params => Number(params.get("offset")) < 4900));
  const top = await grid.evaluate(node => node.scrollTop);
  const { show, id } = await addSheetNote(page);
  assert.equal(id, 50001);
  await page.locator("[data-table-scope]").getByText("5,001 rows", { exact: true }).waitFor();
  await title(2250).getByText("Note 2251", { exact: true }).waitFor();
  assert.equal(await grid.evaluate(node => node.scrollTop), top);
  assert.equal(await title(5000).count(), 0);

  await show.click();
  const key = page.locator('#app-panel [data-row-editor-column-name="id"]');
  await key.getByText(String(id), { exact: true }).waitFor();
  assert.equal(await show.getAttribute("aria-expanded"), "true");
  await waitForTableUrl(page, sample, "notes", "sheets");
  await page.keyboard.press("Escape");
  await key.waitFor({ state: "detached" });
  await show.and(page.locator(":focus")).waitFor();
  assert.equal(await show.getAttribute("aria-expanded"), "false");
  assert.equal(await grid.evaluate(node => node.scrollTop), top);
});

test("Sheets preserves the scroll position when an insert starts virtual scrolling", async t => {
  const { page, editor, sample } = await openEditor(t, {
    beforeOpen(page, db) {
      db.exec(`WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM seq WHERE id < 100)
        INSERT INTO notes (id, title) SELECT id, 'Note ' || id FROM seq`);
    },
  });
  await editor.waitFor();
  await page.goto(new URL(tableHash(sample, "notes", "sheets"), page.url()).href);
  const grid = page.locator("[data-sheets-infinite-scroll]");
  await grid.locator("td.data-sheet-row-number").nth(99).waitFor();
  await grid.evaluate(node => { node.scrollTop = 1200; });
  const { id } = await addSheetNote(page);
  assert.equal(id, 101);
  await grid.and(page.locator("[data-virtual-sheets]")).waitFor();
  assert.equal(await grid.evaluate(node => node.scrollTop), 1200);
});

test("compact Sheets reviews and updates the newly inserted row outside the active filter", async t => {
  const { page, editor, sample } = await openEditor(t, {
    beforeOpen(page, db) {
      db.exec("INSERT INTO notes (id, title) VALUES (10, 'keep'), (40, 'outside')");
      return page.setViewportSize(phoneSize);
    },
  });
  await editor.waitFor();
  await page.goto(new URL(tableHash(sample), page.url()).href);
  await page.locator('[data-action="toggle-data-filter"]').click();
  await page.locator('[data-bind="data-search-column"]').selectOption("title");
  await page.locator('[data-bind="data-search-query"]').fill("keep");
  const scope = page.locator("[data-table-scope]").filter({ hasText: /title contains keep/i });
  await scope.getByText("1 of 2 rows", { exact: true }).waitFor();
  await page.goto(new URL(tableHash(sample, "notes", "sheets"), page.url()).href);
  const titles = page.locator('[data-sheet-cell][data-column-name="title"]');
  await titles.getByText("keep", { exact: true }).waitFor();
  const { show, id } = await addSheetNote(page);
  assert.equal(id, 41);
  await scope.getByText("1 of 3 rows", { exact: true }).waitFor();
  await show.click();
  const panel = page.locator("#app-panel");
  await panel.locator('[data-row-editor-column-name="id"]').getByText("41", { exact: true }).waitFor();
  const title = panel.locator('[data-row-editor-column-name="title"]');
  const setNull = title.locator("[data-row-editor-null-toggle]");
  assert.ok(await setNull.isChecked());
  await setNull.uncheck();
  await title.locator("[data-row-editor-value-source]").fill("Added");
  await panel.getByRole("button", { name: /^Review Changes$/i }).click();
  const preview = page.locator('[data-form="apply-row-update-preview"]');
  await preview.locator("tbody").getByText("Added", { exact: true }).waitFor();
  assert.deepEqual(committedTitles(sample), ["keep", "outside", null]);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "PATCH" && new URL(r.url()).pathname === "/api/data/notes/rows"),
    preview.getByRole("button", { name: /^Apply Changes$/i }).click(),
  ]);
  assert.equal(response.status(), 200);
  assert.equal(response.request().postDataJSON().connectionId, sample.id);
  assert.equal(response.request().postDataJSON().identity.values.id, id);
  await preview.waitFor({ state: "detached" });
  await waitForTableUrl(page, sample, "notes", "sheets");
  await scope.getByText("1 of 3 rows", { exact: true }).waitFor();
  await titles.getByText("keep", { exact: true }).waitFor();
  assert.equal(await titles.count(), 1);
  assert.deepEqual(committedTitles(sample), ["keep", "outside", "Added"]);
});

test("Sheets fits columns to sample values and retains a dragged width on a narrow reload", async t => {
  const { page, url, sample, connectionManager } = await createBrowserSession(t);
  connectionManager.getActiveDatabase().exec(`
    CREATE TABLE companies (
      id INTEGER PRIMARY KEY, canonical_name TEXT NOT NULL, ticker TEXT, is_public INTEGER,
      exchange TEXT, sector TEXT, country TEXT, currency TEXT, website TEXT, code TEXT
    );
    INSERT INTO companies (canonical_name, ticker, is_public, code)
    VALUES ('Apex', 'APX', 0, 'AT1'), ('Northern Industrial Engineering Group', 'NIE', 1, 'AT2');
  `);
  await page.goto(url + "/" + tableHash(sample, "companies", "sheets"));
  const grid = page.locator("[data-sheets-infinite-scroll]");
  const header = name => grid.locator(`[data-data-sheet-header][data-column-name="${name}"]`);
  const width = name => header(name).evaluate(node => Math.round(node.getBoundingClientRect().width));
  const longName = grid.getByText("Northern Industrial Engineering Group", { exact: true });
  await longName.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const nameWidth = await width("canonical_name");
  const flagWidth = await width("is_public");
  assert.ok(nameWidth > 192 && flagWidth < 192, `name: ${nameWidth}px, flag: ${flagWidth}px`);
  assert.ok(await longName.evaluate(node => node.scrollWidth <= node.clientWidth));

  const grip = await header("canonical_name").locator("[data-data-sheet-column-resizer]").boundingBox();
  const x = grip.x + 1;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 48, y);
  await page.mouse.up();
  assert.equal(await width("canonical_name"), nameWidth + 48);

  await page.setViewportSize(phoneSize);
  await page.reload();
  await longName.waitFor();
  assert.equal(await width("canonical_name"), nameWidth + 48);
  assert.equal(await width("is_public"), flagWidth);
  const firstMenu = header("id").locator("summary");
  await firstMenu.click();
  const panel = header("id").locator('[role="menu"]');
  await panel.waitFor();
  await page.waitForFunction(() => {
    const menu = document.querySelector('[data-data-sheet-column-menu][open] [role="menu"]');
    return menu && menu.getBoundingClientRect().left >= menu.closest('[data-sheets-infinite-scroll]').getBoundingClientRect().left;
  });
  await page.keyboard.press("Escape");
  await longName.click();
  await grid.locator('[data-bind="data-sheet-value"]').press("Tab");
  const ticker = grid.locator('[data-sheet-cell][data-column-name="ticker"][data-row-index="1"]');
  await ticker.locator('input:focus').waitFor();
  const rect = await ticker.boundingBox();
  assert.ok(rect.x >= 0 && rect.x + rect.width <= phoneSize.width);
  await page.keyboard.press("Escape");

  await grid.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  assert.ok(await grid.evaluate(node => node.scrollLeft > 0 && document.documentElement.scrollWidth <= innerWidth));
  const last = grid.getByText("AT2", { exact: true });
  await last.click({ trial: true });
});

test("Sheets validates column names before writing and keeps the filtered column in place", async t => {
  const { page, url, sample, connectionManager } = await createBrowserSession(t);
  const db = connectionManager.getActiveDatabase();
  db.exec("INSERT INTO notes (title) VALUES ('keep'), ('other')");
  await page.goto(url + "/" + tableHash(sample));
  await page.locator('[data-bind="data-search-column"]').selectOption("title");
  await page.locator('[data-bind="data-search-query"]').fill("keep");
  const scope = page.locator("[data-table-scope]");
  await scope.filter({ hasText: /1 of 2 rows/i }).waitFor();
  await page.locator('nav a[href="#/sheets"]').click();
  const header = page.locator('[data-data-sheet-header][data-column-name="title"]');
  const trigger = header.locator("summary");
  const dialog = page.getByRole("dialog", { name: "Rename notes.title" });
  const input = dialog.getByLabel("New column name");
  const submit = dialog.getByRole("button", { name: "Rename column" });
  const feedback = dialog.getByRole("status");
  const writes = [];
  page.on("request", request => {
    if (request.method() === "PATCH") writes.push(request.postDataJSON());
  });
  async function openRename() {
    await trigger.click();
    await header.locator('[data-action="open-rename-data-sheet-column-modal"]').click();
    assert.ok(await input.evaluate(node => node.matches(":focus")));
    assert.equal(await input.inputValue(), "title");
    assert.ok(await submit.isDisabled());
  }
  await openRename();
  await dialog.getByText("This changes the database schema.").waitFor();
  for (const [name, reason] of [["   ", /enter a column name/i], ["title", /different/i], ["ID", /already exists/i]]) {
    await input.fill(name);
    assert.match(await feedback.textContent(), reason);
    assert.equal(await input.getAttribute("aria-invalid"), "true");
    assert.ok(await submit.isDisabled());
    await input.press("Enter");
  }
  await input.fill("discard");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.ok(await trigger.evaluate(node => node.matches(":focus")));
  assert.deepEqual(writes, []);

  await openRename();
  const name = 'Display "Name"';
  await input.fill(name);
  assert.equal(await feedback.textContent(), "title → " + name);
  assert.equal(await input.getAttribute("aria-invalid"), "false");
  assert.ok(await submit.isEnabled());
  await input.press("Enter");
  await scope.filter({ hasText: name + " contains keep" }).waitFor();
  assert.deepEqual(writes, [{ name }]);
  assert.deepEqual(await page.locator("[data-data-sheet-header]").evaluateAll(nodes => nodes.map(n => n.dataset.columnName)), ["id", name]);
  assert.deepEqual(db.prepare("SELECT * FROM notes ORDER BY id").all(), [{ id: 1, [name]: "keep" }, { id: 2, [name]: "other" }]);
});

test("Sheets protects a referenced key and confirms column deletion across all rows despite a filter", async t => {
  const { page, url, sample, connectionManager } = await createBrowserSession(t);
  const db = connectionManager.getActiveDatabase();
  // Keep the fixture's UNIQUE constraint on the surviving column.
  db.exec(`
    ALTER TABLE notes RENAME COLUMN title TO body;
    ALTER TABLE notes ADD COLUMN title TEXT;
    INSERT INTO notes (body, title) VALUES ('First', 'visible'), ('Second', 'hidden');
    CREATE TABLE mentions (note_id INTEGER REFERENCES notes(id));
    INSERT INTO mentions VALUES (1);
  `);
  const deletes = [];
  page.on("request", request => {
    if (request.method() === "DELETE") deletes.push(new URL(request.url()).pathname);
  });
  await page.goto(url + "/" + tableHash(sample));
  await page.locator('[data-bind="data-search-column"]').selectOption("title");
  await page.locator('[data-bind="data-search-query"]').fill("visible");
  await page.locator("[data-table-scope]").filter({ hasText: /1 of 2 rows/i }).waitFor();
  await page.locator('nav a[href="#/sheets"]').click();
  const header = name => page.locator(`[data-data-sheet-header][data-column-name="${name}"]`);
  const remove = '[data-action="open-delete-data-sheet-column-modal"]';
  await header("id").locator("summary").click();
  const menu = header("id").getByRole("menu");
  assert.ok(await menu.locator(remove).isDisabled());
  assert.ok(await menu.locator('[data-action="open-rename-data-sheet-column-modal"]').isEnabled());
  assert.match(await menu.innerText(), /primary key/i);
  await menu.getByText("mentions.note_id").first().waitFor();
  await page.keyboard.press("Escape");

  const trigger = header("title").locator("summary");
  const dialog = page.getByRole("dialog", { name: /^Delete notes\.title\s*\??$/i });
  async function openDelete() {
    await trigger.click();
    await header("title").locator(remove).click();
    assert.match(await dialog.innerText(), /all 2 rows/i);
  }
  await openDelete();
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  assert.ok(await cancel.evaluate(node => node.matches(":focus")));
  await cancel.click();
  assert.ok(await trigger.evaluate(node => node.matches(":focus")));
  assert.deepEqual(deletes, []);
  await openDelete();
  await dialog.getByRole("button", { name: "Delete column" }).click();
  await page.locator('[data-sheet-cell][data-column-name="body"]').getByText("Second", { exact: true }).waitFor();
  assert.equal(await header("title").count(), 0);
  assert.deepEqual(deletes, ["/api/data/notes/columns/title"]);
  assert.deepEqual(db.pragma("table_info(notes)").map(column => column.name), ["id", "body"]);
  assert.deepEqual(db.prepare("SELECT * FROM notes ORDER BY id").all(), [{ id: 1, body: "First" }, { id: 2, body: "Second" }]);
});

test("Sheets marks editable foreign keys as links and locks primary and generated columns", async t => {
  const { page, editor, connectionManager } = await openEditor(t);
  const db = connectionManager.getActiveDatabase();
  db.exec(`
    CREATE TABLE accounts (id INTEGER PRIMARY KEY);
    INSERT INTO accounts VALUES (1), (2);
    CREATE TABLE invoices (
      id INTEGER PRIMARY KEY,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      reference TEXT GENERATED ALWAYS AS ('A-' || account_id) STORED
    );
    INSERT INTO invoices (id, account_id) VALUES (10, 1);
  `);
  await editor.waitFor();
  await page.goto(new URL("#/sheets", page.url()).href);
  await page.locator("[data-table-scope]").waitFor();
  await page.locator('[data-action="select-data-table"][data-data-table-name="invoices"]').click();
  const header = name => page.locator(`[data-data-sheet-header][data-column-name="${name}"]`);
  const cell = name => page.locator(`[data-sheet-cell][data-column-name="${name}"]`);
  const link = header("account_id").locator("[data-sheet-column-link]");
  await link.waitFor();
  assert.equal((await link.textContent()).trim(), "link");
  assert.equal(await link.getAttribute("title"), "Foreign key → accounts.id");
  assert.equal(await link.getAttribute("aria-label"), "Foreign key → accounts.id");
  assert.equal(await header("account_id").locator("[data-sheet-column-lock]").count(), 0);
  const status = page.locator("[data-sheet-cell-status]");
  for (const name of ["id", "reference"]) {
    const lock = header(name).locator("[data-sheet-column-lock]");
    await lock.waitFor();
    assert.equal((await lock.textContent()).trim(), "lock");
    assert.equal(await cell(name).getAttribute("data-action"), null);
    assert.equal(await cell(name).getAttribute("aria-readonly"), "true");
    await cell(name).press("Enter");
    assert.ok(await cell(name).evaluate(node => node.matches(":focus")));
    assert.equal(await cell(name).evaluate(node => getComputedStyle(node).outlineWidth), "2px");
    const reason = await lock.getAttribute("title");
    assert.ok(reason && (await status.innerText()).includes(reason));
    assert.equal(await cell(name).locator("input").count(), 0);
  }

  await checkMenuEscape(page, header("account_id").locator("[data-data-sheet-column-menu]"));
  await cell("account_id").click();
  const input = cell("account_id").locator("input");
  assert.match(await status.innerText(), /Row 1\s*·\s*account_id/);
  assert.doesNotMatch(await status.innerText(), /cannot be edited/i);
  await input.fill("2");
  await input.press("Enter");
  await cell("reference").getByText("A-2", { exact: true }).waitFor();
  assert.equal(db.prepare("SELECT account_id FROM invoices WHERE id = 10").pluck().get(), 2);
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

test("Escape closes only the open menu and keeps a multiline Row Editor draft", async t => {
  const { page, sample } = await openQueryResults(t, "INSERT INTO notes (title) VALUES ('Stored'); SELECT id, title FROM notes;");
  await page.locator('[data-action="select-editor-row"]').getByText("Stored", { exact: true }).click();
  const title = page.locator('#app-panel [data-row-editor-column-name="title"] [data-row-editor-value-source]');
  const draft = "First line\nSecond line";
  await title.fill(draft);
  const columnMenu = '[data-result-column-header][data-column-name="id"] [data-copy-column-menu]';
  for (const selector of [
    columnMenu,
    ".sidebar-db-picker",
    "#app-panel [data-dropdown-button]",
  ]) {
    await checkMenuEscape(page, page.locator(selector));
    assert.equal(await title.inputValue(), draft);
  }

  await page.locator(`${columnMenu} summary`).press("Enter");
  const markdown = page.locator(`${columnMenu} [data-copy-mode="markdown-todo"]:focus`);
  const itemCount = await page.locator(`${columnMenu} [role="menuitem"]`).count();
  for (let i = 0; i < itemCount; i++) {
    await page.keyboard.press("Tab");
    if (await markdown.count()) break;
  }
  assert.equal(await markdown.count(), 1);
  await page.keyboard.press("Enter");
  const preview = page.locator('#modal-root textarea[name="editedText"]');
  await preview.fill("Edited preview");
  await page.keyboard.press("Escape");
  await page.locator("#modal-root [data-escape-warning]").waitFor();
  assert.equal(await preview.inputValue(), "Edited preview");
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await page.locator(`${columnMenu} summary:focus`).waitFor();
  assert.equal(await title.inputValue(), draft);

  const warning = page.locator("#app-panel [data-escape-warning]");
  await page.keyboard.down("Escape");
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await warning.waitFor();
  assert.equal(await title.inputValue(), draft);
  assert.equal(await title.evaluate(field => field === document.activeElement), true);
  await title.fill("Changed again");
  await warning.waitFor({ state: "detached" });
  const setNull = page.locator('#app-panel [data-row-editor-column-name="title"] [data-row-editor-null-toggle]');
  await setNull.check();
  await page.locator('#app-panel [data-action="clear-editor-row-selection"]').focus();
  await page.keyboard.press("Escape");
  await warning.waitFor();
  assert.equal(await setNull.evaluate(field => field === document.activeElement), true);
  assert.equal(await title.inputValue(), "Changed again");
  await page.keyboard.press("Escape");
  await title.waitFor({ state: "detached" });
  await page.locator('[data-action="select-editor-row"]:focus').waitFor();
  assert.deepEqual(committedTitles(sample), ["Stored"]);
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

for (const [view, target] of [["Browse", "data"], ["SQL results", "editor"]]) {
  test(`the Row Editor keeps both edits through Escape and Back to Edit in ${view}`, async t => {
    const { page, execute, results, connectionManager } = await openEditor(t);
    const db = connectionManager.getActiveDatabase();
    db.exec(`
      ALTER TABLE notes ADD COLUMN body TEXT;
      INSERT INTO notes (title, body) VALUES ('Before', 'Original'), ('Other', 'Untouched');
    `);
    const stored = db.prepare("SELECT title, body FROM notes ORDER BY id").raw();
    if (target === "editor") {
      await Promise.all([
        waitForSuccessfulPost(page, "/api/sql/execute"),
        execute("SELECT id, title AS label, body AS description FROM notes ORDER BY id"),
      ]);
      await page.locator('[data-action="execute-query"]:enabled').waitFor();
      await results.click();
    } else {
      await page.locator('nav a[data-group="data"]').click();
    }

    const rows = page.locator(`[data-action="select-${target}-row"]`);
    await rows.getByText("Before", { exact: true }).click();
    const title = page.locator('[data-row-editor-column-name="title"] [data-row-editor-value-source]');
    const body = page.locator('[data-row-editor-column-name="body"] [data-row-editor-value-source]');
    const setNull = page.locator('[data-row-editor-column-name="body"] [data-row-editor-null-toggle]');
    const preview = page.locator('[data-form="apply-row-update-preview"]');
    const apply = preview.getByRole("button", { name: /^Apply Changes$/i });
    const patches = [];
    page.on("request", request => {
      if (request.method() === "PATCH") patches.push(request.postDataJSON().values);
    });
    async function review(text, state) {
      await Promise.all([
        waitForSuccessfulPost(page, "/api/data/notes/rows/preview-update"),
        page.getByRole("button", { name: /^Review Changes$/i }).click(),
      ]);
      await apply.waitFor();
      await preview.locator("tbody").getByText(text, { exact: true }).waitFor();
      await preview.locator(`tbody td:last-child [data-value-state="${state}"]`).waitFor();
      assert.deepEqual(patches, []);
      assert.deepEqual(stored.all(), [["Before", "Original"], ["Other", "Untouched"]]);
    }

    await title.fill("Draft");
    await body.fill("Pending body");
    await setNull.check();
    await review("Draft", "null");
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "detached" });
    await page.locator(`button[form="save-${target}-row-panel-form"]:focus`).waitFor();
    assert.equal(await title.inputValue(), "Draft");
    assert.ok(await setNull.isChecked());
    await setNull.uncheck();
    assert.equal(await body.inputValue(), "Pending body");

    await body.fill("");
    await review("Draft", "empty");
    await preview.getByRole("button", { name: /^Back to Edit$/i }).click();
    await preview.waitFor({ state: "detached" });
    assert.equal(await title.inputValue(), "Draft");
    assert.equal(await body.inputValue(), "");
    assert.equal(await setNull.isChecked(), false);

    await title.fill("Final");
    await review("Final", "empty");
    await apply.click();
    await preview.waitFor({ state: "detached" });
    await rows.getByText("Final", { exact: true }).waitFor();
    assert.deepEqual(patches, [{ title: "Final", body: "" }]);
    assert.deepEqual(stored.all(), [["Final", ""], ["Other", "Untouched"]]);
  });
}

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

require("./fixtures/discovery-browser.cjs").discoveryTests(createBrowserSession);
