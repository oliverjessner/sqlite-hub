const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");
const { checkWrappedSharing } = require("./wrapped-sharing.cjs");

const workspace = '#sidebar [data-action="toggle-sidebar-group"][data-group="workspace"]';
const discover = '#sidebar .sidebar-sublink[href="#/discovery"]';
const start = '[data-discover="start"]';

async function assertWrappedHidden(page) {
  assert.equal(await page.locator('button[data-pane="wrapped"]:visible, [data-wrapped]:visible, [data-wrapped-action]:visible').count(), 0);
}

function discoveryTests(createBrowserSession) {
  test("Discover counts selected folders and shows Wrapped only after a match in the current scan", async t => {
    const locations = Promise.withResolvers();
    let finish = Promise.withResolvers();
    t.after(() => { locations.resolve(); finish.resolve(); });
    const { page, url, root, services } = await createBrowserSession(t, { sampleFile: null });
    page.setDefaultTimeout(7500);
    for (const dir of ["apps", "extra", "custom"]) fs.mkdirSync(path.join(root, dir));
    const custom = path.join(root, "custom");
    const file = path.join(custom, "Notes.sqlite");
    new Database(file).exec("CREATE TABLE notes (title TEXT)").close();
    services.nativeFileDialogService.chooseDirectoryPath = async () => custom;
    await page.route("**/api/connections/discovery/locations", async route => {
      await locations.promise;
      await route.continue();
    });
    // Keep each real scan in the running state until its live results have been checked.
    const service = services.databaseDiscoveryService;
    const runScan = service.runScan.bind(service);
    service.runScan = async session => {
      await runScan(session);
      await finish.promise;
    };

    await page.goto(url + "/#/discovery", { waitUntil: "commit" });
    const scope = page.locator("#scan-scope");
    const scan = scope.locator(start);
    const header = page.locator(".discovery-header " + start);
    await scan.waitFor();
    assert.equal(await page.locator(start).count(), 1);
    assert.ok(await scan.isDisabled());
    await assertWrappedHidden(page);
    locations.resolve();
    const preset = scope.locator('[data-location-key="fixture"]');
    const optional = scope.locator('[data-location-key="extra"]');
    const add = scope.getByRole("button", { name: "Add custom folder", exact: true });
    await preset.waitFor();
    assert.equal(await scope.getByText("More locations", { exact: true }).count(), 0);
    assert.ok(await optional.isVisible());
    assert.equal(await optional.isChecked(), false);
    assert.ok(await add.isVisible());
    assert.equal(await scan.innerText(), "Scan 1 folder");
    await preset.uncheck();
    assert.equal(await scan.innerText(), "Scan folders");
    assert.ok(await scan.isDisabled());
    await preset.check();
    await optional.check();
    assert.equal(await scan.innerText(), "Scan 2 folders");
    await add.click();
    await scan.filter({ hasText: /^Scan 3 folders$/ }).waitFor();
    await scan.click();
    await header.filter({ hasText: /^Cancel$/ }).waitFor();
    assert.equal(await scope.isVisible(), false);
    await page.locator("[data-wrapped-count]").filter({ hasText: /^1$/ }).waitFor();
    assert.ok(await page.locator('button[data-pane="wrapped"]').isVisible());
    assert.equal(await page.locator("[data-wrapped-action]:visible").count(), 0);
    finish.resolve();
    await header.filter({ hasText: /^Scan again$/ }).waitFor();
    await page.locator('[data-wrapped-action="copy-text"]').waitFor();

    await page.locator('[data-discover="scope"]').click();
    assert.equal(await page.locator(start).count(), 1);
    assert.equal(await scan.innerText(), "Scan 3 folders");
    await page.locator('[data-discover="scope"]').click();
    fs.unlinkSync(file);
    finish = Promise.withResolvers();
    await header.click();
    await header.filter({ hasText: /^Cancel$/ }).waitFor();
    await assertWrappedHidden(page);
    finish.resolve();
    await page.getByText(/No SQLite files found/).waitFor();
    await assertWrappedHidden(page);
  });

  test("Discover works from an empty registry, keeps Wrapped stable through filters, schema preview and a partial import", async t => {
    const { page, url, root, connectionManager, services } = await createBrowserSession(t, { sampleFile: null });
    page.setDefaultTimeout(7500);
    const dir = path.join(root, "apps");
    fs.mkdirSync(dir);
    for (const name of ["PRIVATE_LAKE", "Notes.sqlite", "Draft.db"]) {
      new Database(path.join(dir, name)).exec("CREATE TABLE private_sentinel (title TEXT)").close();
    }
    const calls = [];
    page.on("request", r => {
      if (r.url().includes("/discovery/")) calls.push(new URL(r.url()).pathname);
    });
    await page.goto(url + "/#/");
    await page.locator('.connections-empty [data-action="open-database-discovery"]').click();
    await page.locator('[data-location-key="fixture"]').waitFor();
    await page.goBack();
    await page.getByText("No Recorded SQLite Connections", { exact: true }).waitFor();
    assert.equal(page.url(), url + "/#/connections");
    await page.locator('.connections-empty [data-action="open-database-discovery"]:focus').waitFor();
    await page.goForward();
    await page.locator('[data-location-key="fixture"]').waitFor();
    assert.equal(await page.locator(workspace).getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator(discover).getAttribute("aria-current"), "page");
    assert.equal(await page.locator('[data-location-key="fixture"]').isChecked(), true);
    assert.deepEqual(calls, ["/api/connections/discovery/locations"]);
    await assertWrappedHidden(page);
    await page.locator(start).focus();
    await page.keyboard.press("Enter");
    await page.getByText("Scan complete", { exact: true }).waitFor();
    assert.equal(await page.locator("[data-row]").count(), 3);
    await checkWrappedSharing(page);
    const search = page.locator('[data-filter="search"]');
    await search.fill("PRIVATE_LAKE");
    assert.equal(await page.locator("[data-row]").count(), 1);
    await page.locator("[data-select]").check();
    await page.locator('[data-discover="details"]').click();
    assert.equal(calls.some(p => p.includes("/preview/")), false);
    await page.locator('[data-discover="preview"]').click();
    await page.getByText("private_sentinel").waitFor();
    let revealed;
    services.nativeFileDialogService.revealPath = file => { revealed = file; };
    await page.locator('[data-discover="reveal"]').click();
    await page.getByText("Shown in file manager.").waitFor();
    assert.equal(revealed, path.join(dir, "PRIVATE_LAKE"));
    await page.locator('button[data-pane="wrapped"]').click();
    await search.focus();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("[data-row]").count(), 3);
    await page.locator('[data-discover="filters"]').click();
    await page.locator('[data-filter="walOnly"]').check();
    assert.equal(await page.locator("[data-row]").count(), 0);
    await page.locator('[data-filter="walOnly"]').uncheck();
    await page.locator('[data-filter="sortBy"]').selectOption("name");
    await page.locator('[data-filter="sortDirection"]').selectOption("asc");
    assert.match(await page.locator("[data-row]").first().innerText(), /Draft/i);
    assert.equal(await page.locator("[data-select]:checked").count(), 1);
    await page.locator('[data-discover="select"]').click();
    await page.locator('[data-discover="import"]').click();
    assert.equal(connectionManager.listRecentConnections().length, 0);
    await page.keyboard.press("Escape");
    await page.locator('[data-discover="import"]:focus').waitFor();
    await page.locator('[data-discover="import"]').click();
    fs.unlinkSync(path.join(dir, "Draft.db"));
    await page.locator('[data-discover="confirm"]').click();
    await page.locator("[data-notice]").filter({ hasText: "2 to Connections read-only. 1 failed" }).waitFor();
    assert.equal(await page.locator("[data-row]").count(), 1);
    await page.locator('[data-filter="showAlreadyConnected"]').check();
    assert.equal(await page.locator("[data-select]:disabled").count(), 2);
    assert.equal(await page.locator("[data-wrapped-count]").textContent(), "3");
    assert.equal(connectionManager.listRecentConnections().length, 2);
    assert.ok(connectionManager.listRecentConnections().every(item => item.readOnly));
    assert.equal(connectionManager.getActiveConnection(), null);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify([location.href, localStorage, sessionStorage])), /PRIVATE_LAKE|private_sentinel/);
    await page.locator('nav a[href="#/connections"]').click();
    await page.locator('[data-action="open-database-discovery"]').click();
    await page.getByText("Scan complete", { exact: true }).waitFor();
    assert.equal(calls.filter(p => p.endsWith("/scan")).length, 1);
  });

  test("Discover direct link, keyboard and mobile navigation keep the last Workspace child and a running scan", async t => {
    const { page, url, services } = await createBrowserSession(t, { sampleFile: null });
    page.setDefaultTimeout(6000);
    const service = services.databaseDiscoveryService;
    let finish;
    service.scanRoot = () => new Promise(resolve => { finish = resolve; });
    t.after(() => finish?.());
    await page.goto(url + "/#/discovery");
    await page.locator(start + ":enabled").waitFor();
    assert.equal(service.sessions.size, 0);
    assert.equal(await page.locator(workspace).getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator(discover).getAttribute("aria-current"), "page");
    await page.locator(start).click();
    await page.locator(start).filter({ hasText: "Cancel" }).waitFor();
    await assertWrappedHidden(page);
    async function returnToConnections() {
      await page.locator('nav a[href="#/connections"]').click();
      // The sidebar persists across routes. Let Connections finish loading before moving focus.
      await page.locator('nav a[href="#/connections"][aria-current="page"]').waitFor();
      await page.getByText("No Recorded SQLite Connections", { exact: true }).waitFor();
    }
    await returnToConnections();
    const group = page.locator('#sidebar a[data-group="workspace"]');
    assert.equal(await group.getAttribute("href"), "#/discovery");
    await group.click();
    await page.locator(start).filter({ hasText: "Cancel" }).waitFor();
    await returnToConnections();
    await page.locator(workspace).focus();
    await page.keyboard.press("ArrowRight");
    await page.locator('#sidebar a[href="#/backups"]:focus').waitFor();
    await page.keyboard.press("Escape");
    await page.locator(workspace + '[aria-expanded="false"]:focus').waitFor();
    await page.setViewportSize({ width: 390, height: 760 });
    await page.locator('[data-action="toggle-mobile-navigation"]').click();
    await page.locator(workspace).click();
    await page.locator(discover).click();
    await page.locator("#sidebar").waitFor({ state: "hidden" });
    assert.equal(service.sessions.size, 1);
    await page.locator(start).click();
    await page.getByText("Cancelled · partial results").waitFor();
    finish();
    await assertWrappedHidden(page);
    await page.locator(start).filter({ hasText: "Scan again" }).waitFor();
    service.scanRoot = async () => { throw new Error("PRIVATE_LAKE"); };
    await page.locator(start).click();
    await page.getByText(/Scan failed/).waitFor();
    await assertWrappedHidden(page);
    assert.doesNotMatch(await page.locator(".discovery").innerText(), /PRIVATE_LAKE/);
    service.scanRoot = async session => { session.progress.inaccessibleCount++; };
    service.sessionTtlMs = 1800;
    await page.locator(start).click();
    await page.getByText(/Limited coverage.*No SQLite files/).waitFor();
    await assertWrappedHidden(page);
    await page.getByText(/Scan expired/).waitFor();
    await assertWrappedHidden(page);
  });

  test("Discover pages 6000 deterministic matches, keeps edits and scroll, and fits narrow layouts", async t => {
    const { page, url } = await createBrowserSession(t, { sampleFile: null });
    page.setDefaultTimeout(10000);
    const count = 6000;
    const offsets = [];
    const screenshot = async name => {
      if (process.env.SQLITE_HUB_TEST_PREVIEWS) {
        await page.screenshot({ path: path.join(process.env.SQLITE_HUB_TEST_PREVIEWS, name + ".png") });
      }
    };
    await page.route("**/api/connections/discovery/**", route => {
      const { pathname, searchParams } = new URL(route.request().url());
      const locations = ["Application Support", "Containers", "Group Containers", "Caches", "WebKit", "System Application Support"];
      if (pathname.endsWith("/locations")) return route.fulfill({ json: { success: true, data:
        locations.map((label, i) => ({ label, key: "area" + i, path: "/Sample/" + label, optional: i >= 3 })),
      } });
      const starting = route.request().method() === "POST";
      const offset = Number(searchParams.get("offset"));
      const limit = Number(searchParams.get("limit"));
      if (!starting) {
        assert.equal(limit, 200);
        offsets.push(offset);
      }
      const results = Array.from({ length: Math.min(count - offset, limit) }, (_, n) => {
        const i = offset + n;
        const name = ["Field notes", "Bookmarks", "Reading list", "Archive", "City guide"][i % 5] + " " + (i + 1);
        const app = ["Atlas", "Notebook", "Reader", "Compass"][i % 4];
        return { name, applicationName: app, sourceDirectory: locations[i % 3],
          path: "/Sample/" + locations[i % 3] + "/" + app + "/" + (i === 6 ? "verylong".repeat(80) : name) + (i % 2 ? ".sqlite" : ""),
          id: "local" + i, modifiedAt: "2026-03-16T08:18:00Z", sizeBytes: 262144, isWritable: true, extension: i % 2 ? ".sqlite" : null };
      });
      const status = starting ? "running" : "completed";
      const wrapped = { schemaVersion: 1, status, platform: "darwin", profile: "default",
        databaseCount: count, extensionlessCount: count / 2, totalSizeBytes: count * 262144, largestDatabaseBytes: 262144,
        estimatedAppCount: 4, scannedFileCount: 24108, inaccessibleCount: 0 };
      return route.fulfill({ json: { success: true, data: { id: "sample", status, wrapped, results,
        nextOffset: offset + results.length, resultCount: count, progress: { scannedDirectories: 768 },
        startedAt: "2026-03-16T08:18:00Z", completedAt: "2026-03-16T08:18:08Z" } } });
    });
    await page.goto(url + "/#/discovery");
    await page.locator(start + ":enabled").waitFor();
    const folders = page.locator("#scan-scope .discovery-folders");
    assert.equal(await folders.count(), 1);
    assert.deepEqual(await folders.getByRole("checkbox").evaluateAll(inputs => inputs.map(input => input.checked)),
      [true, true, true, false, false, false]);
    assert.equal(await page.locator(start).innerText(), "Scan 3 folders");
    await screenshot("discovery-start");
    await page.locator(start).click();
    await page.locator("[data-visible]").filter({ hasText: "6,000 visible" }).waitFor();
    assert.deepEqual(offsets, Array.from({ length: 30 }, (_, i) => i * 200));
    assert.equal(await page.locator("[data-row]").count(), 40);
    await page.locator('button[data-pane="wrapped"][aria-pressed="true"]').waitFor();
    assert.equal(await page.locator("[data-mobile-summary]").isVisible(), false);
    const rows = page.locator("[data-rows]");
    const scroll = () => rows.evaluate(el => el.scrollTop);
    const controlPositions = () => page.locator(".discovery-results").evaluate(el => [
      el.scrollTop,
      ...[...el.querySelectorAll(".discovery-header, .discovery-tools, .discovery-import, .discovery-pagination")]
        .map(control => control.getBoundingClientRect().top),
    ]);
    async function checkFixedMenu() {
      const positions = await controlPositions();
      assert.equal(positions[0], 0);
      const overflow = await page.locator(".discovery-controls").evaluate(el => el.scrollHeight - el.clientHeight);
      assert.ok(overflow <= 1, `Controls overflow by ${overflow}px at ${page.viewportSize().width}px`);
      assert.ok(await rows.evaluate(el => el.clientHeight > 0 && el.scrollHeight > el.clientHeight));
      await rows.evaluate(el => { el.scrollTop = 500; });
      assert.equal(await scroll(), 500);
      assert.deepEqual(await controlPositions(), positions);
      await rows.evaluate(el => { el.scrollTop = 0; });
    }
    await checkFixedMenu();
    await rows.hover();
    await page.mouse.wheel(0, 300);
    await page.waitForFunction(() => document.querySelector("[data-rows]").scrollTop > 0);
    assert.equal(await page.locator(".discovery-results").evaluate(el => el.scrollTop), 0);
    await rows.evaluate(el => { el.scrollTop = 0; });
    await screenshot("discovery-desktop");
    await page.locator('[data-row="local6"] [data-select]').check();
    await page.locator('[data-row="local6"] button').click();
    await page.locator("[data-details] code").waitFor();
    const position = await scroll();
    assert.ok(position > 0);
    await page.locator('button[data-pane="wrapped"]').click();
    assert.equal(await scroll(), position);
    await page.locator('nav a[href="#/connections"]').click();
    await page.waitForURL("**/#/connections");
    await page.locator(discover).click();
    await rows.waitFor();
    assert.equal(await scroll(), position);
    await page.locator('[data-discover="next"]').click();
    assert.equal(await scroll(), 0);
    assert.equal(await page.locator("[data-row]").first().getAttribute("data-row"), "local40");
    await page.locator('[data-discover="prev"]').click();
    assert.equal(await page.locator("[data-select]:checked").count(), 1);
    await rows.evaluate(el => { el.scrollTop = 450; });
    await page.locator('[data-filter="search"]').fill("Field notes 1");
    assert.equal(await scroll(), 0);
    assert.equal(await page.locator("[data-wrapped-count]").textContent(), "6,000");
    await page.locator('[data-filter="search"]').fill("");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => { document.documentElement.style.zoom = "200%"; });
    await page.locator('button[data-pane="results"]').click();
    assert.ok(await page.locator(".discovery-results").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await screenshot("discovery-zoom");
    await checkFixedMenu();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.locator('[data-discover="select"]').click();
    await screenshot("discovery-zoom-selection");
    await checkFixedMenu();
    await page.locator('[data-discover="clear"]').click();
    await page.evaluate(() => { document.documentElement.style.zoom = ""; });
    for (const [width, height] of [[720, 450], [390, 844], [320, 640]]) {
      await page.setViewportSize({ width, height });
      for (const name of ["results", "details", "wrapped"]) {
        await page.locator(`button[data-pane="${name}"]`).click();
        const active = page.locator(name === "results" ? ".discovery-results" : `[data-${name}]`);
        await active.waitFor();
        assert.ok(await active.evaluate(node => node.scrollWidth <= node.clientWidth + 1), name + " " + width);
        if (name === "results") {
          await checkFixedMenu();
          await active.getByText("1.5 GB total · 3,000 without extension").waitFor();
        }
        if (name === "results" && width === 320) {
          const filters = page.locator('[data-discover="filters"]');
          await filters.click();
          await page.locator('[data-filter="sortBy"]').selectOption("sizeBytes");
          await page.locator('[data-filter="showAlreadyConnected"]').check();
          await filters.click();
          await checkFixedMenu();
        }
        if (width === 390) await screenshot("discovery-mobile-" + name);
      }
    }
  });
}

module.exports = { discoveryTests };
