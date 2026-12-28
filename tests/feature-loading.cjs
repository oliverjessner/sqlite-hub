const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const synchronousScripts = [
  "/vendor/echarts/dist/echarts.min.js",
  "/vendor/elkjs/lib/elk.bundled.js",
  "/vendor/cytoscape-elk/dist/cytoscape-elk.js",
  "/vendor/marked/lib/marked.umd.js",
];

async function landing(page, url, variant) {
  const source = fs.readFileSync(path.join(__dirname, "../frontend/index.html"), "utf8");
  const tags = synchronousScripts.map(src => `<script src="${src}"></script>`).join("\n");
  const body = variant === "sync" ? source.replace('<script src="js/app.js"', tags + '\n<script src="js/app.js"') : source;
  const external = [];
  const scripts = [];
  // Both variants intercept the same HTML. All resources and APIs use the real local server.
  await page.route(target => target.origin !== url || target.pathname === "/", route => {
    const request = route.request();
    if (new URL(request.url()).origin !== url) {
      external.push(request.url());
      return route.abort();
    }
    return route.fulfill({ contentType: "text/html; charset=utf-8", body });
  });
  page.on("response", response => {
    const pathname = new URL(response.url()).pathname;
    if (pathname.startsWith("/vendor/") && response.request().resourceType() === "script") {
      scripts.push(response.ok() ? pathname.split("/")[2] : `${response.status()} ${pathname}`);
    }
  });
  const expected = new Set(variant === "sync" ? synchronousScripts.map(src => src.split("/")[2]) : []);
  function checkLoads(feature) {
    if (feature) expected.add(feature);
    assert.deepEqual(external, [], "Only the isolated local server may be contacted");
    assert.deepEqual(scripts.toSorted(), [...expected].sort(), "Load each required library exactly once");
  }

  await page.addInitScript(() => window.performance.setResourceTimingBufferSize(1000));
  await page.goto(url + "/");
  await page.locator(".landing-view").getByText(/Open a local SQLite file/).waitFor();
  await page.waitForFunction(() => window.performance.getEntriesByName("first-contentful-paint").length > 0);
  const metrics = await page.evaluate(async () => {
    await document.fonts.ready;
    const timing = window.performance;
    // The HTML is a navigation entry, outside the resource sum.
    return {
      encodedBytes: timing.getEntriesByType("resource").reduce((sum, entry) => sum + entry.encodedBodySize, 0),
      fcpMs: timing.getEntriesByName("first-contentful-paint")[0].startTime,
      loadMs: timing.getEntriesByType("navigation")[0].loadEventEnd,
    };
  });
  checkLoads();
  return { metrics, checkLoads };
}

async function visit(page, hash, selector) {
  // The active card can appear before the landing page finishes refreshing connections.
  const responses = ["active", "recent", "tags"].map(async name => {
    const response = await page.waitForResponse(`**/api/connections/${name}`);
    assert.ok(response.ok() || response.status() === 304);
    await response.finished();
  });
  await Promise.all([...responses, page.evaluate(() => { location.hash = "#/"; })]);
  await page.locator('[data-landing-database="active"]').waitFor();
  // Keep Playwright round trips outside the timed interval.
  return page.evaluate(async ({ hash, selector }) => {
    const start = window.performance.now();
    location.hash = hash;
    while (window.performance.now() - start < 30000) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const ready = [...document.querySelectorAll(selector)].some(node => {
        if (node.closest("[inert]")) return false;
        const box = node.getBoundingClientRect();
        if (!box.width || !box.height) return false;
        if (node instanceof HTMLCanvasElement) return node.width > 0 && node.height > 0;
        return node.textContent === "Two notes";
      });
      if (ready) return window.performance.now() - start;
    }
    throw new Error(`Missing rendered feature on ${hash}: ${selector}`);
  }, { hash, selector });
}

async function sampleRun(t, createBrowserSession, seed, variant) {
  const session = await createBrowserSession(t, { sampleFile: null });
  const { page, url, root, connectionManager, services } = session;
  const { metrics, checkLoads } = await landing(page, url, variant);
  const sample = connectionManager.createConnection({
    filePath: path.join(root, "notes.db"),
    makeActive: false,
    initialize: db => db.exec(`
      CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT);
      CREATE TABLE tags (note_id INTEGER REFERENCES notes(id), label TEXT);
      INSERT INTO notes VALUES (1, 'First'), (2, 'Second');
      INSERT INTO tags VALUES (1, 'Draft');
    `),
  });
  const { query, first } = await seed({ ...session, sample });
  const doc = services.appStateStore.createDatabaseDocument(sample.id, {
    filename: "notes.md", content: "# Summary\n\n**Two notes**",
  });
  // Open the file in the same document. No reload or fresh script cache between measurements.
  await page.locator('.landing-view [data-modal="open-connection"]').click();
  const form = page.locator('[data-form="open-connection"]');
  await form.locator('input[name="path"]').fill(sample.path);
  await form.locator('button[type="submit"]').click();
  await page.locator("[data-overview-storage]").waitFor();
  await page.locator("[data-overview-details-loading]").waitFor({ state: "detached" });
  checkLoads();
  for (const pass of ["First", "Repeat"]) {
    metrics[`chart${pass}Ms`] = await visit(page, `#/charts/${query.id}`, `[data-query-chart-id="${first.id}"] canvas`);
    checkLoads("echarts");
    metrics[`graph${pass}Ms`] = await visit(page, "#/structure", "[data-structure-graph-canvas] canvas");
    checkLoads("cytoscape");
    metrics[`markdown${pass}Ms`] = await visit(page, `#/documents/${doc.id}`, "[data-document-preview] strong");
    checkLoads("marked");
  }
  return metrics;
}

module.exports = async function measureFeatureLoading(t, createBrowserSession, seed) {
  const results = { sync: [], lazy: [] };
  for (let run = 1; run <= 3; run++) {
    for (const variant of run % 2 ? ["sync", "lazy"] : ["lazy", "sync"]) {
      await t.test(`${variant} run ${run}`, async subtest => {
        results[variant].push(await sampleRun(subtest, createBrowserSession, seed, variant));
      });
    }
  }
  for (const [variant, samples] of Object.entries(results)) {
    if (samples.length !== 3) continue;
    const median = Object.fromEntries(Object.keys(samples[0]).map(key => {
      const value = samples.map(sample => sample[key]).sort((a, b) => a - b)[1];
      return [key, Math.round(value * 10) / 10];
    }));
    t.diagnostic(`feature-loading ${variant} median n=3 ${JSON.stringify(median)}`);
  }
};
