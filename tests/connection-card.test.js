const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

let connectionCardModulePromise = null;

function loadConnectionCardModule() {
  if (!connectionCardModulePromise) {
    connectionCardModulePromise = import(
      pathToFileURL(path.resolve(__dirname, "../frontend/js/components/connectionCard.js")).href
    );
  }

  return connectionCardModulePromise;
}

function createConnection(overrides = {}) {
  return {
    id: "conn_one",
    label: "Customers",
    path: "/tmp/customers.sqlite",
    sizeBytes: 1024,
    lastModifiedAt: "2026-06-28T10:00:00.000Z",
    lastOpenedAt: "2026-06-28T11:00:00.000Z",
    readOnly: false,
    ...overrides,
  };
}

test("connection cards show size and read-only access once without redundant metadata", async () => {
  const { renderConnectionCard } = await loadConnectionCardModule();
  const readOnlyMarkup = renderConnectionCard(createConnection({ readOnly: true }), "conn_one");
  const readWriteMarkup = renderConnectionCard(createConnection({ readOnly: false }), "conn_one");

  assert.deepEqual(readOnlyMarkup.match(/\bread[ _-]only\b/gi), ["Read only"]);
  assert.match(readOnlyMarkup, /connection-card__read-only"><span[^>]*>lock<\/span> Read only/);
  assert.doesNotMatch(readWriteMarkup, /Read only|>lock<|Read \/ Write|connection-user-tags/);
  for (const html of [readOnlyMarkup, readWriteMarkup]) {
    assert.match(html, /<span>1\.0 KB<\/span>/);
    assert.doesNotMatch(html, /RECENT|Allocation|Last Modified|Mode|2026-06-28/);
  }
});

test("the active state changes the primary action and preserves the database icon and label", async () => {
  const { renderConnectionCard } = await loadConnectionCardModule();
  const database = createConnection({ id: "x", label: "BulkPixel", isNewlyImported: true });
  const active = renderConnectionCard(database, database.id);
  const inactive = renderConnectionCard(database, "other");

  assert.match(active, /class="connection-card is-active"/);
  assert.match(active, /connection-card__active">Active</);
  assert.match(active, /Open Overview\s+<span[^>]*>arrow_right_alt</);
  assert.doesNotMatch(inactive, /is-active|Open Overview|connection-card__active/);
  assert.match(inactive, /Set Active\s+<span[^>]*>arrow_right_alt</);
  for (const html of [active, inactive]) {
    assert.match(html, /<h3[^>]*>BulkPixel<\/h3>/);
    assert.match(html, /connection-card__new">NEW</);
    assert.match(html, />database<\/span>/);
    assert.doesNotMatch(html, /connection-avatar|primary-container/);
    assert.equal(html.match(/data-action="select-connection" data-connection-id="x"/g).length, 1);
    assert.match(html, /<details[^]*>more_horiz<[^]*data-action="edit-connection"[^]*Copy path[^]*<hr>[^]*Remove from list[^]*<\/details>/);
  }
});

test("last opened uses local calendar days across midnight and year boundaries", async () => {
  const { formatLastOpened } = await loadConnectionCardModule();
  const now = new Date(2027, 0, 1, 15, 30);
  assert.equal(formatLastOpened(new Date(2027, 0, 1, 14).toISOString(), now), "Opened today at 14:00");
  assert.equal(formatLastOpened(new Date(2026, 11, 31, 11, 57), now), "Opened yesterday at 11:57");
  assert.equal(formatLastOpened(new Date(2026, 11, 16, 16, 24), now), "Opened 16 Dec at 16:24");
  for (const missing of [null, undefined, "", "invalid"]) {
    assert.equal(formatLastOpened(missing, now), "Never opened");
  }
});

test("connection paths prioritize the final directory and highlight the filename on both platforms", async () => {
  const { renderConnectionCard } = await loadConnectionCardModule();
  for (const [file, prefix, name] of [
    ["/Users/oli/projects/BulkPixel/presets.sqlite3", "…/BulkPixel/", "presets.sqlite3"],
    ["C:\\Users\\oli\\work\\My Data\\DB.sqlite", "…\\My Data\\", "DB.sqlite"],
    ["/tmp/file.db", "/tmp/", "file.db"],
    ["file.db", "", "file.db"],
  ]) {
    const html = renderConnectionCard(createConnection({ path: file }));
    assert.ok(html.includes(`<bdi dir="ltr">${prefix}<span>${name}</span></bdi>`));
    assert.ok(html.includes(`role="tooltip">${file}</span>`));
    assert.match(html, /aria-describedby="connection-path-conn_one"/);
  }
});

test("names, tags, paths and IDs are escaped in text, controls and descriptions", async () => {
  const { renderConnectionCard } = await loadConnectionCardModule();
  const html = renderConnectionCard(createConnection({
    id: 'a" autofocus="true',
    label: "A & <img>",
    path: '/dir/<script>/"file".sqlite',
    tags: [{ name: "<b>hello</b>" }],
  }));
  for (const raw of ["<img>", "<script>", "<b>", '" autofocus="']) {
    assert.equal(html.includes(raw), false, raw);
  }
  assert.ok(html.includes('data-connection-id="a&quot; autofocus=&quot;true"'));
  assert.match(html, /aria-label="Actions for A &amp; &lt;img&gt;"/);
  assert.match(html, /&lt;script&gt;\/<span>&quot;file&quot;\.sqlite/);
  assert.match(html, /&lt;b&gt;hello&lt;\/b&gt;/);
});

test("connection card shows two tag names and a remaining tag count", async () => {
  const { renderConnectionCard } = await loadConnectionCardModule();
  const markup = renderConnectionCard(
    createConnection({
      tags: [
        { id: 1, name: "Journalism" },
        { id: 2, name: "Stocks" },
        { id: 3, name: "Research" },
        { id: 4, name: "Client" },
      ],
    }),
    "conn_other"
  );

  assert.match(markup, /Journalism/);
  assert.match(markup, /Stocks/);
  assert.match(markup, /\+2/);
  assert.doesNotMatch(markup, /connection-user-tag">Research/);
});
