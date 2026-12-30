const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

let storeId = 0;
async function importStore() {
  const moduleUrl = pathToFileURL(path.resolve(__dirname, "../frontend/js/store.js")).href;
  const store = await import(`${moduleUrl}?generate-data-store=${++storeId}`);

  return store;
}

test("generate data field change does not rerender when input already updated state", async () => {
  const store = await importStore();

  store.openModal("generate-data", {
    tableName: "checks",
    columns: [
      {
        name: "score",
        visible: true,
        generated: false,
        primaryKeyPosition: 0,
        declaredType: "INTEGER",
        affinity: "INTEGER",
      },
    ],
    rowCount: 100,
    mappings: [{ columnName: "score", generator: "randomInteger", options: { min: 1, max: 1000 } }],
    previewColumns: ["score"],
    previewRows: [],
    previewLoading: false,
    previewRequestId: 0,
  });

  let renderCount = 0;
  const unsubscribe = store.subscribe(() => {
    renderCount += 1;
  });

  try {
    store.updateGenerateDataModal("rowCount", "12", { notify: false });
    store.updateGenerateDataModal("rowCount", "12");
    store.updateGenerateDataMapping("score", "min", "5", { notify: false });
    store.updateGenerateDataMapping("score", "min", "5");

    assert.equal(renderCount, 0);
    assert.equal(store.getState().modal.rowCount, "12");
    assert.equal(
      store.getState().modal.mappings.find((mapping) => mapping.columnName === "score").options.min,
      "5"
    );
  } finally {
    unsubscribe();
    store.closeModal();
  }
});

test("Generate Data discards pending previews on edit and when reopening the same table", async t => {
  const store = await importStore();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const open = () => store.openModal("generate-data", { tableName: "notes", rowCount: 1, previewRows: [] });
  const response = title => Response.json({ success: true, data: { columns: ["title"], rows: [{ title }] } });
  const edited = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const replies = [edited.promise, closed.promise, response("Current")];
  const send = t.mock.method(globalThis, "fetch", () => replies.shift());

  open();
  const beforeEdit = store.previewGenerateDataRows();
  store.updateGenerateDataModal("rowCount", "2");
  const waiting = store.getState().modal;
  edited.resolve(response("Stale"));
  await beforeEdit;
  assert.deepEqual(store.getState().modal, waiting);
  store.closeModal();
  open();
  t.mock.timers.tick(1000);
  assert.equal(send.mock.callCount(), 1);

  const beforeClose = store.previewGenerateDataRows();
  store.closeModal();
  open();
  await store.previewGenerateDataRows();
  closed.resolve(response("From the previous dialog"));
  await beforeClose;
  assert.deepEqual(store.getState().modal.previewRows, [{ title: "Current" }]);
});

test("Generate Data checks the current connection again before submitting a preview", async t => {
  const store = await importStore();
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const previousWindow = global.window;
  global.window = { setTimeout() {} };
  t.after(() => { global.window = previousWindow; });
  const writable = { id: "local", path: "/notes.db", readOnly: false };
  let active = writable;
  const posts = [];
  const ok = data => Response.json({ success: true, data });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/api/connections/active") return ok(active);
    if (url === "/api/connections/recent") return ok(active ? [active] : []);
    if (url === "/api/connections/tags") return ok([]);
    if (options.method === "POST") posts.push(url);
    if (url === "/api/data/notes/generate/preview") return ok({ columns: ["title"], rows: [{ title: "Test" }] });
    if (url === "/api/data/notes/generate/insert") return ok({ insertedRowCount: 1 });
    throw new Error(`Unexpected request: ${url}`);
  });

  await store.refreshCurrentRoute();
  store.openModal("generate-data", { tableName: "notes", rowCount: 1 });
  for (const count of ["", "0", "1.5", "10001"]) {
    store.updateGenerateDataModal("rowCount", count);
    assert.equal(await store.previewGenerateDataRows(), null);
    assert.equal(await store.submitGenerateDataRows(), null);
    assert.deepEqual(posts, []);
  }
  store.updateGenerateDataModal("rowCount", "1");
  await store.previewGenerateDataRows();
  const preview = store.getState().modal;
  assert.deepEqual(preview.previewRows, [{ title: "Test" }]);
  for (const connection of [{ ...writable, readOnly: true }, null]) {
    active = connection;
    await store.refreshCurrentRoute();
    assert.match(renderModal(store.getState()), /type="submit"[^>]*\sdisabled\b/);
    assert.equal(await store.submitGenerateDataRows(), null);
    assert.deepEqual(store.getState().modal, preview);
    assert.deepEqual(posts, ["/api/data/notes/generate/preview"]);
  }

  active = writable;
  await store.refreshCurrentRoute();
  const html = renderModal(store.getState());
  assert.doesNotMatch(html, /generate-data-insert-hint|type="submit"[^>]*\sdisabled\b/);
  const pending = store.submitGenerateDataRows();
  assert.equal(await store.submitGenerateDataRows(), null);
  assert.deepEqual(await pending, { insertedRowCount: 1 });
  assert.deepEqual(posts, ["/api/data/notes/generate/preview", "/api/data/notes/generate/insert"]);
  assert.equal(store.getState().modal, null);
});
