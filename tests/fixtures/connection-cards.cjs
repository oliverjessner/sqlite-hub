const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const toggle = ".connection-card__menu-toggle";
const openMenu = ".connection-card__menu:visible";
const primary = '[data-action="select-connection"]';

async function checkMenuPosition(page) {
  const menu = page.locator(openMenu);
  await menu.waitFor();
  // The native details toggle event can arrive after the panel becomes visible.
  await page.waitForFunction(() => {
    const bounds = document.querySelector(".connections-results").getBoundingClientRect();
    const panel = document.querySelector("details[open] .connection-card__menu")?.getBoundingClientRect();
    return panel && panel.top >= bounds.top && panel.bottom <= bounds.bottom;
  });
  // A bounding box can be inside the viewport but clipped by the card or covered by a neighbor.
  const reachable = await menu.locator("button").evaluateAll(buttons => buttons.map(button => {
    const { left, right, top, height } = button.getBoundingClientRect();
    return [left + 8, right - 8].every(x => button.contains(document.elementFromPoint(x, top + height / 2)));
  }));
  assert.deepEqual(reachable, [true, true, true]);
}

function connectionCardTests(createBrowserSession, waitForNotesOverview) {
  for (const [width, height, hasTouch] of [[1440, 900, false], [390, 844, true]]) {
    test(`only connection cards scroll while the header, actions and filters stay in place (${width}px)`, async t => {
      const { page, url, root, connectionManager } = await createBrowserSession(t, { hasTouch });
      for (let i = 0; i < 10; i++) {
        connectionManager.createConnection({ filePath: path.join(root, `archive-${i}.db`), makeActive: false });
      }
      await page.setViewportSize({ width, height });
      await page.goto(url + "/#/connections");
      const results = page.locator(".connections-results");
      await results.locator(".connection-card").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const positions = () => page.evaluate(() => [
        ".connections-header h1", ".connections-actions", "[data-connections-search-input]", ".connection-tag-filter summary",
      ].map(selector => document.querySelector(selector).getBoundingClientRect().top));
      const before = await positions();
      if (hasTouch) {
        const client = await page.context().newCDPSession(page);
        const box = await results.boundingBox();
        const touch = (type, fraction) => client.send("Input.dispatchTouchEvent", {
          type, touchPoints: fraction ? [{ x: box.x + 12, y: box.y + box.height * fraction }] : [],
        });
        await touch("touchStart", 0.8);
        await touch("touchMove", 0.5);
        await touch("touchMove", 0.2);
        await touch("touchEnd");
        await client.detach();
      } else {
        await results.hover();
        await page.mouse.wheel(0, 400);
      }
      await page.waitForFunction(() => document.querySelector(".connections-results").scrollTop > 50);
      assert.deepEqual(await positions(), before);
      const outer = await page.locator("#app-view").evaluate(view => ({
        windowY: window.scrollY, viewY: view.scrollTop, overflow: view.scrollHeight - view.clientHeight,
      }));
      assert.deepEqual(outer, { windowY: 0, viewY: 0, overflow: 0 });
    });
  }

  test("connection cards fit long names, tags and paths and keep touch menus reachable at the viewport edge", async t => {
    const { page, url, sample, other, connectionManager } = await createBrowserSession(t, {
      sampleFile: "search-source/archive/projects/exports/com.oli.bulkpixel/presets.sqlite3",
      withSecondConnection: true, hasTouch: true,
    });
    const label = 'MixedCase <img data-probe> "Research & Development" ' + "archive".repeat(12);
    connectionManager.updateRecentConnection(other.id, {
      filePath: other.path, label, readOnly: true, tags: ["A <b>team</b>", "Apps", "Client", "Research"],
    });
    await page.goto(url + "/#/connections");
    const active = page.locator(".connection-card.is-active");
    const inactive = page.locator(".connection-card:not(.is-active)");
    await inactive.waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await inactive.locator(".connection-card__name").innerText(), label);
    assert.equal(await inactive.locator("[data-probe], .connection-user-tag b").count(), 0);
    assert.equal(await inactive.locator(".connection-user-tag--more").textContent(), "+2");
    assert.equal(await inactive.locator(".connection-user-tag").count(), 3);
    assert.deepEqual((await inactive.innerText()).match(/read[ _-]only/gi), ["Read only"]);
    assert.doesNotMatch(await active.innerText(), /read[ _\/-]+write|allocation|last modified|recent/i);
    assert.equal(await active.locator(".connection-card__full-path").textContent(), sample.path);
    assert.equal(await active.locator(".connection-card__short-path").textContent(),
      "…" + path.sep + path.join("com.oli.bulkpixel", "presets.sqlite3"));

    for (const [width, height] of [[1920, 1080], [1440, 900], [1024, 768], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const [first, second] = await page.locator(".connection-card").evaluateAll((cards, primary) => cards.map(card => {
        const bounds = card.getBoundingClientRect();
        const button = card.querySelector(primary).getBoundingClientRect();
        return {
          left: bounds.left, right: bounds.right, height: bounds.height, overflow: card.scrollWidth - card.clientWidth,
          buttonTop: button.top, buttonHeight: button.height,
        };
      }), primary);
      for (const box of [first, second]) {
        assert.ok(box.left >= 0 && box.right <= width, JSON.stringify(box));
        assert.equal(box.overflow, 0);
        assert.equal(box.buttonHeight, 32);
      }
      if (width >= 1440) {
        assert.ok(first.height >= 185 && first.height <= 210, JSON.stringify(first));
        assert.equal(first.buttonTop, second.buttonTop);
      }
    }
    const search = page.locator("[data-connections-search-input]");
    await search.fill("search-source");
    assert.equal(await active.count(), 1);
    assert.equal(await inactive.count(), 0);
    await search.fill("");
    await page.setViewportSize({ width: 390, height: 640 });
    await inactive.locator(toggle).evaluate(button => button.scrollIntoView({ block: "end" }));
    await inactive.locator(toggle).tap();
    await checkMenuPosition(page);
    await page.locator(`${openMenu} [data-action="edit-connection"]`).tap();
    const form = page.locator('[data-form="edit-connection"]');
    assert.equal(await form.locator('[name="label"]').inputValue(), label);
    await form.locator('[data-action="close-modal"]').tap();
    await inactive.locator(toggle + ":focus").waitFor();
    assert.equal(connectionManager.getActiveConnection().id, sample.id);
  });

  test("connection card menus restore focus, copy the full path and remove only the list entry", async t => {
    const { page, url, root, sample, connectionManager } = await createBrowserSession(t, {
      sampleFile: "Café & files/archive/Pat's projects/analytics #5/monthly report.sqlite3",
    });
    const active = connectionManager.createConnection({ filePath: path.join(root, "active.db") });
    const original = fs.readFileSync(sample.path);
    const writes = [];
    page.on("request", request => {
      if (request.method() !== "GET") writes.push(request.method() + " " + new URL(request.url()).pathname);
    });
    // Keep clipboard writes in this isolated page.
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
      value: { copies: [], async writeText(value) { this.copies.push(value); } },
    }));
    await page.goto(url + "/#/connections");
    const card = page.locator(".connection-card:not(.is-active)");
    const trigger = card.locator(toggle);
    const menu = page.locator(openMenu);
    const file = card.locator(".connection-card__path");
    const fullPath = card.locator(".connection-card__full-path");
    const copy = card.locator(".connection-card__copy");
    await file.hover();
    await fullPath.waitFor();
    assert.equal(await fullPath.textContent(), sample.path);
    assert.equal(await copy.evaluate(button => getComputedStyle(button).opacity), "1");
    await page.locator(".connections-header h1").hover();
    await fullPath.waitFor({ state: "hidden" });
    await copy.focus();
    await fullPath.waitFor();
    assert.equal(await copy.evaluate(button => getComputedStyle(button).opacity), "1");
    await page.keyboard.press("Enter");
    await page.getByText("Path copied.", { exact: true }).waitFor();
    await trigger.press("Enter");
    await checkMenuPosition(page);
    await page.keyboard.press("Tab");
    await menu.locator('[data-action="edit-connection"]:focus').waitFor();
    await page.keyboard.press("Escape");
    await card.locator(toggle + ":focus").waitFor();
    assert.equal(await menu.count(), 0);
    await page.keyboard.press("Space");
    await menu.waitFor();
    await menu.locator('[data-action="remove-connection"]').press("Tab");
    await menu.waitFor({ state: "hidden" });
    await card.locator(".connection-card__copy:focus").waitFor();
    await trigger.click();
    await card.locator(".connection-card__icon").click();
    await menu.waitFor({ state: "hidden" });
    assert.equal(new URL(page.url()).hash, "#/connections");
    await trigger.click();
    await page.locator(".connections-header h1").click();
    await menu.waitFor({ state: "hidden" });
    await trigger.click();
    await menu.locator('[data-action="copy-connection-path"]').click();
    await menu.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => navigator.clipboard.copies), [sample.path, sample.path]);
    assert.deepEqual(writes, []);
    await trigger.click();
    await menu.locator('[data-action="remove-connection"]').click();
    await card.waitFor({ state: "detached" });
    assert.deepEqual(writes, ["DELETE /api/connections/recent/" + sample.id]);
    assert.equal(connectionManager.getActiveConnection().id, active.id);
    assert.deepEqual(fs.readFileSync(sample.path), original);
    assert.equal(new URL(page.url()).hash, "#/connections");
  });

  test("connection card text selection does not activate and a rapid double click switches once", async t => {
    const { page, url, other, connectionManager } = await createBrowserSession(t, { withSecondConnection: true });
    const requests = [];
    const gate = Promise.withResolvers();
    await page.route("**/api/connections/select-active", async route => {
      requests.push(route.request().postDataJSON().id);
      await gate.promise;
      await route.continue();
    });
    await page.goto(url + "/#/connections");
    const inactive = page.locator(".connection-card:not(.is-active)");
    try {
      const name = inactive.locator(".connection-card__name");
      await name.waitFor();
      // Loading the symbol font can reflow the toolbar above the grid.
      await page.evaluate(() => document.fonts.ready);
      await name.hover();
      const { left, right, y } = await name.evaluate(heading => {
        const range = document.createRange();
        range.setStart(heading.firstChild, 0);
        range.setEnd(heading.firstChild, 5);
        const bounds = range.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, y: bounds.top + bounds.height / 2 };
      });
      await page.mouse.move(left + 1, y);
      await page.mouse.down();
      await page.mouse.move(right - 1, y, { steps: 6 });
      await page.mouse.up();
      const selected = await page.evaluate(() => window.getSelection().toString());
      assert.equal(selected, other.label.slice(0, 5));
      assert.deepEqual(requests, []);
      await page.evaluate(() => window.getSelection().removeAllRanges());
      await inactive.locator(".connection-card__icon").dblclick();
    } finally {
      gate.resolve();
    }
    await waitForNotesOverview(page);
    assert.deepEqual(requests, [other.id]);
    assert.equal(connectionManager.getActiveConnection().id, other.id);

    await page.locator('nav a[href="#/connections"]').click();
    const active = page.locator(".connection-card.is-active");
    assert.equal(await active.evaluate(card => card.tabIndex), -1);
    await active.locator(primary).focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await active.locator(primary + ":focus-visible").waitFor();
    assert.notEqual(await active.locator(primary).evaluate(button => getComputedStyle(button).outlineStyle), "none");
    await page.keyboard.press("Enter");
    await waitForNotesOverview(page);
    assert.deepEqual(requests, [other.id]);
  });
}

module.exports = { connectionCardTests };
