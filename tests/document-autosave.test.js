const assert = require("node:assert/strict");
const test = require("node:test");

async function fixture(t) {
  const previousWindow = global.window;
  global.window = { setTimeout() {}, clearTimeout() {} };
  t.after(() => { global.window = previousWindow; });
  const document = { id: "first", filename: "notes.md", content: "Original" };
  const requests = [];
  const ok = data => Response.json({ success: true, data, metadata: { databaseKey: "one" } });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/api/connections/active") return ok({ id: "one" });
    if (url === "/api/connections/select-active") requests.push("switch");
    if (url.startsWith("/api/connections/")) return ok([]);
    if (url === "/api/documents" && options.method === "POST") {
      requests.push("create");
      return ok({ id: "second", filename: "next.md", content: "" });
    }
    if (url === "/api/documents") return ok({ items: [document], folders: [] });
    if (url === "/api/documents/first" && options.method === "GET") return ok(document);
    if (url === "/api/documents/first" && options.method === "PATCH") {
      const { promise, resolve } = Promise.withResolvers();
      const body = JSON.parse(options.body);
      requests.push({
        body,
        confirm: overrides => resolve(ok({ ...document, ...body, ...overrides })),
        fail: () => resolve(Response.json({ success: false, message: "Disk full" }, { status: 503 })),
      });
      return promise;
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  const store = await import(`../frontend/js/store.js?autosave=${encodeURIComponent(t.name)}`);
  await store.setRoute({ name: "connections", path: "/connections", params: {} });
  await store.setRoute({ name: "documents", path: "/documents/first", params: { documentId: "first" } });
  store.updateCurrentDocumentDraftField("content", "Draft");
  return { store, requests };
}

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test("direct navigation waits for explicit discard after a failed save", async t => {
  const { store, requests } = await fixture(t);
  const leaving = store.setRoute({ name: "textToStruct", path: "/text-to-struct", params: {} });
  requests[0].fail();
  await nextTurn();
  assert.equal(store.getState().route.name, "documents");
  store.resolveDocumentSaveError("discard");
  await leaving;
  assert.equal(store.getState().route.name, "textToStruct");
  assert.equal(store.getState().documents.draftContent, "Original");
  assert.equal(requests.length, 1);
});

test("navigation joins an autosave and waits for edits made while the first write was in flight", async t => {
  const { store, requests } = await fixture(t);
  const saving = store.saveCurrentDocument({ toast: false });
  store.updateCurrentDocumentDraftField("filename", "renamed.md");
  store.updateCurrentDocumentDraftField("content", "Latest");
  const leaving = store.prepareDocumentNavigation();
  assert.equal(store.prepareDocumentNavigation(), leaving);
  assert.equal(requests.length, 1);
  requests[0].confirm();
  await saving;
  await nextTurn();
  assert.equal(store.getState().documents.dirty, true);
  assert.equal(store.getState().documents.selected.content, "Draft");
  assert.deepEqual(requests[1].body, { filename: "renamed.md", content: "Latest" });
  requests[1].confirm();
  assert.equal(await leaving, true);
  assert.equal(store.hasPendingDocumentChanges(), false);
  assert.equal(store.getState().documents.selected.content, "Latest");
  assert.equal(store.prepareDocumentNavigation(), null);
  assert.equal(requests.length, 2);
});

test("closing a save error cancels the database switch and keeps the unsaved draft", async t => {
  const { store, requests } = await fixture(t);
  const switching = store.selectConnection("two");
  requests[0].fail();
  await nextTurn();
  assert.equal(store.getState().modal.kind, "document-save-error");
  store.closeModal();
  assert.equal(await switching, null);
  const { documents, connections, modal } = store.getState();
  assert.equal(modal, null);
  assert.equal(documents.dirty, true);
  assert.equal(documents.draftContent, "Draft");
  assert.equal(documents.saveError.message, "Disk full");
  assert.equal(connections.active.id, "one");
  assert.equal(requests.length, 1);
});

test("a mismatched save confirmation blocks creating a document and retry resumes it only once", async t => {
  const { store, requests } = await fixture(t);
  const creating = store.createDocument({ toast: false });
  requests[0].confirm({ id: "other" });
  await nextTurn();
  assert.equal(store.getState().documents.dirty, true);
  assert.equal(store.getState().modal.kind, "document-save-error");
  store.resolveDocumentSaveError("retry");
  await nextTurn();
  store.resolveDocumentSaveError("retry");
  store.resolveDocumentSaveError("discard");
  store.closeModal();
  assert.equal(store.getState().modal.submitting, true);
  assert.equal(requests.length, 2);
  requests[1].confirm();
  assert.equal((await creating).id, "second");
  assert.deepEqual(requests.slice(2), ["create"]);
  assert.equal(store.getState().modal, null);
});

test("a failed autosave offers recovery and discard restores the last confirmed draft", async t => {
  const { store, requests } = await fixture(t);
  const first = store.saveCurrentDocument({ toast: false });
  store.updateCurrentDocumentDraftField("content", "Later");
  requests[0].confirm();
  await first;
  const second = store.saveCurrentDocument({ toast: false });
  requests[1].fail();
  await second;
  const { renderDocumentsView } = await import("../frontend/js/views/documents.js");
  const { main } = renderDocumentsView(store.getState());
  assert.match(main, /data-document-save-state="unsaved"/);
  assert.match(main, /data-action="save-document">Retry/);
  assert.match(main, /data-action="discard-document-changes">Discard Changes/);
  store.resolveDocumentSaveError("discard");
  assert.equal(store.getState().documents.draftContent, "Draft");
  assert.equal(store.hasPendingDocumentChanges(), false);
  assert.equal(requests.length, 2);
});
