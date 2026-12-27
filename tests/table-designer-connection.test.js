const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createRuntime } = require("../server/bootstrap/createRuntime");
const { listen } = require("../server/bootstrap/listen");

test("Table Designer binds drafts to the database that supplied them and accepts legacy saves", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-designer-"));
  const runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
  const { server, url } = await listen(runtime.app, 0);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function request(route, body, status = 200) {
    const response = await fetch(`${url}/api/table-designer${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    assert.equal(response.status, status, payload.message);
    return payload;
  }

  const { connectionManager } = runtime.services;
  const first = connectionManager.createConnection({ filePath: path.join(root, "first.db") });
  const create = { mode: "create", tableName: "notes", columns: [{ name: "title", type: "TEXT" }] };
  await request("/save", { draft: create });
  const overview = await request("/");
  const detail = await request("/notes");
  assert.equal(overview.metadata.databaseKey, first.id);
  assert.equal(detail.metadata.databaseKey, first.id);

  const second = connectionManager.createConnection({ filePath: path.join(root, "second.db") });
  assert.equal((await request("/")).metadata.databaseKey, second.id);
  await request("/save", { databaseKey: second.id, draft: create });
  const db = connectionManager.getActiveDatabase();
  const schemaVersion = db.pragma("schema_version", { simple: true });
  const draft = { ...detail.data.draft, tableName: "renamed" };
  const conflict = await request("/save", { databaseKey: first.id, draft }, 409);
  assert.equal(conflict.error.code, "DATABASE_CHANGED");
  assert.equal(db.pragma("schema_version", { simple: true }), schemaVersion);
  assert.equal((await request("/notes")).metadata.databaseKey, second.id);

  connectionManager.selectActiveConnection(first.id);
  const saved = await request("/save", { databaseKey: first.id, draft });
  assert.equal(saved.data.savedTableName, "renamed");
});
