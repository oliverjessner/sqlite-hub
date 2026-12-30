const assert = require("node:assert/strict");
const test = require("node:test");

const sample = { id: "one", label: "R&D <archive>", path: "/local/<archive>/a&b.db", readOnly: true };
const saved = { id: "two", label: "Another file", path: "/local/another.db", readOnly: false };

async function render(connections, databaseStatus) {
  const { renderConnectionsView } = await import("../frontend/js/views/connections.js");
  return renderConnectionsView({ connections: { recent: [], active: null, ...connections }, databaseStatus }).main;
}

function checkActions(main) {
  assert.equal(main.match(/data-modal="open-connection"/g)?.length, 1);
  assert.equal(main.match(/data-modal="create-connection"/g)?.length, 1);
  assert.equal(main.match(/data-action="open-database-discovery"/g)?.length, 1);
  assert.match(main, /data-modal="open-connection"[^>]*>\s*<span>Open Database</);
  assert.match(main, /data-modal="create-connection"[^>]*>\s*<span>Create Database</);
  assert.match(main, /data-action="open-database-discovery"[^>]*>\s*<span>Find Installed Databases</);
}

function cardIds(main) {
  return Array.from(main.matchAll(/data-action="select-connection" data-connection-id="([^"]+)"/g), match => match[1]);
}

test("Connections offers the file actions once in the empty state", async () => {
  const main = await render({});
  checkActions(main);
  assert.match(main, /<h1[^>]*>Connections<\/h1>/);
  assert.match(main, /connections-empty[^]*No Recorded SQLite Connections[^]*connections-actions/);
  assert.doesNotMatch(main, /create-backup|data-connections-search-input|connection-card/);
});

test("loading and request failures keep one set of header actions available", async () => {
  const loading = await render({ loading: true });
  const failed = await render({ error: { code: "MISSING", message: "Missing <archive>" } });
  for (const main of [loading, failed]) {
    checkActions(main);
    assert.doesNotMatch(main, /connections-empty|create-backup/);
  }
  assert.match(loading, /role="status"[^]*LOADING_CONNECTIONS/);
  assert.match(failed, /role="alert"[^]*MISSING[^]*Missing &lt;archive&gt;/);
});

test("the active file appears once with live measurements, backup and overview actions", async () => {
  const main = await render({
    active: { ...sample, sizeBytes: 512 },
    recent: [saved, sample],
    backupLoading: true,
  }, { file: { sizeBytes: 2048 } });
  checkActions(main);
  assert.match(main, /connections-header[^]*connections-actions[^]*<\/header>/);
  assert.deepEqual(cardIds(main), ["one", "two"]);
  assert.match(main, /class="connection-card is-active"/);
  assert.match(main, /R&amp;D &lt;archive&gt;/);
  assert.match(main, /\/local\/&lt;archive&gt;\/a&amp;b.db/);
  assert.match(main, /Read only/);
  assert.match(main, /2.0 KB/);
  assert.match(main, /data-action="create-backup"[^>]*disabled/);
  assert.match(main, />\s*Open Overview\s+<span[^>]*>arrow_right_alt</);
  assert.match(main, />\s*Set Active\s+<span[^>]*>arrow_right_alt</);
  assert.doesNotMatch(main, /<archive>|512 B/);
});

test("saved files remain in server order and accessible after a failed open", async () => {
  const main = await render({
    recent: [saved, sample],
    error: { message: "Missing <archive>" },
    highlightedConnectionIds: ["one"],
  });
  checkActions(main);
  assert.deepEqual(cardIds(main), ["two", "one"]);
  assert.match(main, /role="alert"[^]*Missing &lt;archive&gt;/);
  assert.match(main, />NEW<\/span>/);
  assert.doesNotMatch(main, /is-active|Open Overview|create-backup/);
});

test("search and tag filters include active records and distinguish no matches from no connections", async () => {
  const tag = { id: 5, name: "R&D" };
  const registry = {
    recent: [saved, { ...sample, tags: [tag] }],
    active: sample,
    tags: [tag],
    selectedTagIds: ["5"],
  };
  const matches = await render({ ...registry, searchQuery: "archive" });
  assert.deepEqual(cardIds(matches), ["one"]);
  assert.match(matches, /checked\s+data-bind="connection-tag-filter"/);
  assert.match(matches, /connection-tag-filter-row__count">1</);
  assert.match(matches, /connection-user-tag">R&amp;D</);

  const noMatches = await render({ ...registry, searchQuery: "another" });
  checkActions(noMatches);
  assert.deepEqual(cardIds(noMatches), []);
  assert.match(noMatches, /NO_CONNECTIONS_FOUND/);
  assert.match(noMatches, /data-connections-search-input/);
  assert.doesNotMatch(noMatches, /connections-empty/);
});
