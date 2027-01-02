const assert = require("node:assert/strict");
const test = require("node:test");

function existing(name, type = "TEXT") {
  return {
    mode: "edit", tableName: name, originalTableName: name,
    columns: [{ id: "c1", name: "title", originalName: "title", type, originalType: type, isNew: false }],
  };
}

const previewKey = "sqlite_hub_table_designer_sql_preview_visible";

async function fixture(t, preferences = new Map()) {
  const previous = global.window;
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: key => preferences.get(key) ?? null,
      setItem: (key, value) => preferences.set(key, value),
    },
  });
  global.window = { setTimeout() {}, clearTimeout() {} };
  t.after(() => {
    global.window = previous;
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else delete globalThis.localStorage;
  });
  const session = {
    tables: new Map([["notes", existing("notes")], ["other", existing("other")]]),
    writes: [],
    save: () => Response.json({ success: false, message: "Disk full" }, { status: 503 }),
  };
  const ok = data => Response.json({ success: true, data, metadata: { databaseKey: "one" } });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/api/connections/active") return ok({ id: "one", path: "/one.db" });
    if (url.startsWith("/api/connections/")) return ok([]);
    if (url === "/api/table-designer") {
      return ok({ tables: [...session.tables.keys()].map(name => ({ name })), supportedTypes: ["TEXT", "INTEGER"] });
    }
    if (url === "/api/table-designer/save") {
      session.writes.push(JSON.parse(options.body));
      return session.save();
    }
    if (url.startsWith("/api/table-designer/")) return ok({ draft: session.tables.get(url.split("/").pop()) });
    throw new Error(`Unexpected request: ${url}`);
  });
  const store = await import(`../frontend/js/store.js?designer=${encodeURIComponent(t.name)}`);
  const { parseHash } = await import("../frontend/js/router.js");
  const open = path => store.setRoute(parseHash("#/" + path));
  await open("connections");
  const designer = () => store.getState().tableDesigner;
  return { store, open, designer, session, ok };
}

test("SQL preview follows pending changes without storing automatic decisions", async t => {
  const preferences = new Map();
  const { store, open, designer, session, ok } = await fixture(t, preferences);
  await open("table-designer/notes");
  assert.equal(designer().sqlPreviewVisible, false);
  store.updateCurrentTableDesignerField("tableName", "articles", { notify: false });
  assert.equal(designer().sqlPreviewVisible, true);
  assert.match(designer().draft.sqlPreview, /RENAME TO "articles"/);
  store.updateCurrentTableDesignerField("tableName", "notes", { notify: false });
  assert.equal(designer().sqlPreviewVisible, false);

  const newColumn = store.addCurrentTableDesignerColumn();
  assert.equal(designer().sqlPreviewVisible, true);
  store.removeCurrentTableDesignerColumn(newColumn);
  assert.equal(designer().sqlPreviewVisible, false);

  store.updateCurrentTableDesignerField("tableName", "articles");
  session.save = () => ok({ savedTableName: "articles", draft: existing("articles") });
  assert.equal(await store.saveCurrentTableDesignerDraft(), "articles");
  assert.equal(designer().sqlPreviewVisible, false);
  assert.equal(preferences.has(previewKey), false);
});

for (const visible of [true, false]) {
  test(`SQL preview respects an explicit ${visible ? "open" : "closed"} preference`, async t => {
    const preferences = new Map([[previewKey, String(visible)]]);
    const { store, open, designer } = await fixture(t, preferences);
    await open("table-designer/notes");
    assert.equal(designer().sqlPreviewVisible, visible);
    store.addCurrentTableDesignerColumn();
    assert.equal(designer().sqlPreviewVisible, visible);
    store.setTableDesignerSqlPreviewVisibility(!visible);
    assert.equal(preferences.get(previewKey), String(!visible));
    await open("table-designer/other");
    assert.equal(designer().sqlPreviewVisible, !visible);
    await open("table-designer/notes");
    assert.equal(designer().sqlPreviewVisible, !visible);
  });
}

test("Table Designer retains incomplete edits by original table and revalidates the live schema", async t => {
  const { store, open, designer, session } = await fixture(t);
  await open("table-designer/notes");
  store.updateCurrentTableDesignerField("tableName", "articles", { notify: false });
  const column = store.addCurrentTableDesignerColumn();
  store.updateCurrentTableDesignerColumnField(column, "type", "INTEGER", { notify: false });
  const draft = designer().draft;
  assert.equal(draft.canSave, false);
  await open("table-designer/other");
  assert.equal(designer().hasDraft, false);
  store.updateCurrentTableDesignerField("tableName", "elsewhere");
  await open("table-designer/notes");
  assert.deepEqual(designer().draft, draft);
  assert.equal(designer().sqlPreviewVisible, true);
  store.updateCurrentTableDesignerColumnField(column, "name", "views");
  assert.equal(designer().draft.canSave, true);
  session.tables.set("notes", existing("notes", "INTEGER"));
  await store.refreshCurrentRoute();
  assert.equal(designer().error.code, "SCHEMA_CHANGED");
  assert.equal(designer().draft.tableName, "articles");
  store.updateCurrentTableDesignerField("tableName", "articles2");
  assert.equal(designer().draft.canSave, false);
  assert.equal(await store.saveCurrentTableDesignerDraft(), null);
  const discard = store.discardCurrentTableDraft();
  store.confirmDiscardTableDraft();
  await discard;
  assert.equal(designer().sqlPreviewVisible, false);
  assert.equal(designer().draft.tableName, "notes");
  assert.equal(designer().draft.columns[0].type, "INTEGER");
  await open("table-designer/other");
  assert.equal(designer().draft.tableName, "elsewhere");
  assert.deepEqual(session.writes, []);
});

test("a replacement import needs explicit consent and failed saves keep the draft and row mapping", async t => {
  const { store, open, designer, session } = await fixture(t);
  await open("table-designer/new");
  assert.equal(designer().sqlPreviewVisible, false);
  store.addCurrentTableDesignerColumn();
  assert.equal(store.hasUnsavedTableDrafts(), true);
  const importFile = () => store.queueTableDesignerImport("sample.tsv", "id\tname\n1\tAda", { format: "tsv" });
  const first = importFile();
  assert.equal(store.getState().modal.kind, "discard-table-draft");
  store.closeModal();
  assert.equal(await first, null);
  await store.refreshCurrentRoute();
  assert.equal(designer().draft.columns.length, 2);
  const second = importFile();
  store.confirmDiscardTableDraft();
  assert.equal((await second).importedRowCount, 1);
  await open("table-designer/new");
  assert.equal(designer().sqlPreviewVisible, true);
  store.updateCurrentTableDesignerField("fillImportedRows", false);
  const before = designer().draft;
  assert.equal(await store.saveCurrentTableDesignerDraft(), null);
  assert.equal(designer().saveError.message, "Disk full");
  assert.equal(session.writes[0].databaseKey, "one");
  await open("discovery");
  await open("table-designer");
  assert.deepEqual(designer().draft, before);
  assert.equal(designer().draft.columns[1].importedValueIndex, 1);
  assert.deepEqual(designer().draft.importRows, [["1", "Ada"]]);
  assert.equal(store.hasUnsavedTableDrafts(), true);
});

test("a delayed successful save clears only its submitted draft without navigating back", async t => {
  const { store, open, designer, session, ok } = await fixture(t);
  await open("table-designer/new");
  await store.queueTableDesignerCsvImport("people.csv", "name\nAda");
  await open("table-designer/new");
  const { promise, resolve } = Promise.withResolvers();
  session.save = () => promise;
  const saving = store.saveCurrentTableDesignerDraft();
  assert.equal(await store.saveCurrentTableDesignerDraft(), null);
  assert.equal(session.writes.length, 1);
  await open("discovery");
  assert.equal(store.hasUnsavedTableDrafts(), true);
  resolve(ok({ savedTableName: "people", draft: existing("people") }));
  assert.equal(await saving, null);
  assert.equal(store.getState().route.name, "discovery");
  assert.equal(store.hasUnsavedTableDrafts(), false);
  await open("table-designer/new");
  assert.equal(designer().draft.tableName, "");
  assert.deepEqual(designer().draft.importRows, []);
});
