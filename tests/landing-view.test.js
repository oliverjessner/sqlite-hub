const assert = require("node:assert/strict");
const test = require("node:test");

const sample = { id: "one", label: "R&D <archive>", path: '/local/<archive>/a&b.db', readOnly: true };
const saved = { id: "two", label: "Another file", path: "/local/another.db", readOnly: false };

test("start page and Connections share file actions even with an empty registry", async () => {
  const { renderLandingView } = await import("../frontend/js/views/landing.js");
  const { renderConnectionsView } = await import("../frontend/js/views/connections.js");
  const state = { connections: { active: null, recent: [], tags: [], highlightedConnectionIds: [] } };
  for (const { main } of [renderLandingView(state), renderConnectionsView(state)]) {
    assert.match(main, /data-modal="open-connection"[^>]*>\s*<span[^>]*>Open Database</);
    assert.match(main, /data-modal="create-connection"[^>]*>\s*<span[^>]*>Create Database</);
    assert.match(main, /data-action="open-database-discovery"[^>]*>\s*<span[^>]*>Find Installed Databases</);
    assert.doesNotMatch(main, /Connect Database|data-landing-database/i);
  }
});

test("the active file takes precedence, escapes its path and uses current storage measurements", async () => {
  const { renderLandingView } = await import("../frontend/js/views/landing.js");
  const { main } = renderLandingView({
    connections: {
      active: { ...sample, sizeBytes: 512 },
      recent: [{ ...saved, isLastOpened: true }, sample],
    },
    databaseStatus: { file: { sizeBytes: 2048 } },
  });
  assert.match(main, /data-landing-database="active"/);
  assert.match(main, /R&amp;D &lt;archive&gt;/);
  assert.match(main, /\/local\/&lt;archive&gt;\/a&amp;b.db/);
  assert.match(main, /Read-only/);
  assert.match(main, /Main file 2.0 KB/);
  assert.match(main, /data-to="\/overview"/);
  assert.match(main, /data-connection-id="two"/);
  assert.doesNotMatch(main, /<archive>|512 B|data-connection-id="one"|Last opened/);
});

test("saved files without an activation stay unlabelled and reopen failures stay visible", async () => {
  const { renderLandingView } = await import("../frontend/js/views/landing.js");
  const connections = { recent: [saved, sample], active: null };
  const { main } = renderLandingView({ connections });
  assert.doesNotMatch(main, /data-landing-database|Reopen/);
  assert.match(main, /data-connection-id="one"/);
  const failed = renderLandingView({
    connections: {
      ...connections,
      recent: [saved, { ...sample, isLastOpened: true }],
      error: { message: "Missing <archive>" },
    },
  }).main;
  assert.match(failed, /data-landing-database="last-opened"/);
  assert.equal(failed.match(/data-connection-id="one"/g).length, 1);
  assert.match(failed, /role="alert">Missing &lt;archive&gt;/);
});
