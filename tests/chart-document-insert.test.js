const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

test("chart Markdown uses a stable path while the public URL stays absolute", async () => {
  const moduleUrl = pathToFileURL(
    path.resolve(__dirname, "../frontend/js/lib/chartPublicUrl.js")
  ).href;
  const { buildChartMarkdownImage, buildChartPublicPath, buildChartPublicUrl } = await import(
    `${moduleUrl}?chart-document-insert=${Date.now()}`
  );
  const chart = { id: 1844, name: "AI [vs] REAL" };

  assert.equal(
    buildChartPublicPath(chart, "conn steam"),
    "/conn%20steam/chart/1844.png"
  );
  assert.equal(
    buildChartPublicUrl(chart, "conn_steam", "http://127.0.0.1:4173/"),
    "http://127.0.0.1:4173/conn_steam/chart/1844.png"
  );
  assert.equal(
    buildChartMarkdownImage(chart, "conn_steam"),
    "![AI \\[vs\\] REAL](/conn_steam/chart/1844.png)"
  );
});

test("invalid chart identifiers do not produce a public image URL", async () => {
  const moduleUrl = pathToFileURL(
    path.resolve(__dirname, "../frontend/js/lib/chartPublicUrl.js")
  ).href;
  const { buildChartMarkdownImage } = await import(
    `${moduleUrl}?invalid-chart-document-insert=${Date.now()}`
  );

  assert.equal(buildChartMarkdownImage({ id: 0, name: "Invalid" }, "db-one"), "");
  assert.equal(buildChartMarkdownImage({ id: 1, name: "Missing DB" }, ""), "");
  assert.equal(buildChartMarkdownImage({ id: 1 }, "../db"), "");
});

test("linked charts recognize only canonical paths and legacy loopback PNGs", async () => {
  const { resolveLinkedChartUrl } = await import("../frontend/js/lib/chartPublicUrl.js");
  const path = "/db-one/chart/12.png";
  for (const origin of ["", "http://127.0.0.1:4173", "http://localhost:8123", "http://[::1]:8060"]) {
    assert.deepEqual(resolveLinkedChartUrl(origin + path), { path, databaseId: "db-one", id: 12 });
  }
  for (const invalid of [
    "https://example.org" + path, "http://localhost.example.org" + path, "http://user@localhost" + path,
    "//localhost" + path, "http://localhost:65536" + path, path + "?a=1", path + "#hash",
    "/db-one/chart/0.png", "/db-one/chart/9007199254740992.png", "/../chart/12.png",
  ]) assert.equal(resolveLinkedChartUrl(invalid), null, invalid);
});

test("legacy charts resolve on the active database and repairs point only at the selected image", async () => {
  const { getLinkedChartRange, renderMarkdownPreview } = await import("../frontend/js/utils/markdownDocuments.js");
  const { buildChartMarkdownImage } = await import("../frontend/js/lib/chartPublicUrl.js");
  const old = '![Sales \\[Q4\\]](http://localhost:4173/db-one/chart/8.png)';
  const content = [old, "~~~md", old, "~~~", "  " + old + "  ", "- [ ] Done"].join("\r\n");
  const html = renderMarkdownPreview(content, "db-one");
  assert.equal(html.match(/data-linked-chart-image/g).length, 2);
  assert.match(html, /src="\/db-one\/chart\/8\.png" alt="Sales \[Q4\]"/);
  assert.match(html, /data-line-index="4" data-chart-path="\/db-one\/chart\/8\.png"/);
  assert.match(html, /data-line-index="5"/);
  assert.equal(getLinkedChartRange(content, 2), null);
  assert.equal(getLinkedChartRange(content, 5), null);
  const { start, end, source } = getLinkedChartRange(content, 4);
  assert.equal(content.slice(start, end), old);
  assert.equal(source, old);
  assert.equal(start, content.lastIndexOf(old));

  const escaped = buildChartMarkdownImage({ id: 4, name: 'Trade\\off [A] <b>\n"USD"' }, "db-one");
  assert.doesNotMatch(escaped, /\n/);
  assert.match(renderMarkdownPreview(escaped, "db-one"), /alt="Trade\\off \[A\] &lt;b&gt; &quot;USD&quot;"/);
  const other = renderMarkdownPreview(old, "db-two");
  assert.doesNotMatch(other, /<img/);
  assert.match(other, /belongs to another database/);
  assert.match(other, /data-action="relink-document-chart"/);
});

test("inline legacy images work in text and tasks without modifying code, external images or links", async t => {
  const { renderMarkdownPreview } = await import("../frontend/js/utils/markdownDocuments.js");
  const previous = globalThis.marked;
  t.after(() => { globalThis.marked = previous; });
  globalThis.marked = (await import("marked")).marked;
  const old = "http://127.0.0.1:4173/db-one/chart/3.png";
  const external = "https://example.org/db-one/chart/3.png";
  const image = `![chart](${old})`;
  const content = [`See ${image} here.`, `- [ ] ${image}`, `[URL](${old})`, `![other](${external})`,
    "\`" + image + "\`", "~~~", image, "~~~"].join("\n");
  const html = renderMarkdownPreview(content, "db-one");
  assert.equal(html.match(/src="\/db-one\/chart\/3\.png"/g).length, 2);
  assert.ok(html.includes(`href="${old}"`));
  assert.ok(html.includes(`src="${external}"`));
  assert.ok(html.includes(`<code>${image}</code>`));
  assert.doesNotMatch(html, /data-action="relink-document-chart"/);
});
