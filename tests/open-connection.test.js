const assert = require("node:assert/strict");
const test = require("node:test");

test("Open Database keeps the latest values on repeated errors and clears them on close", async t => {
  const store = await import("../frontend/js/store.js?open-retry");
  const { renderOpenConnectionForm } = await import("../frontend/js/components/modal.js");
  const render = () => renderOpenConnectionForm(store.getState().modal);
  const errors = [
    { code: "VALIDATION_ERROR", message: "Invalid file <notes>" },
    { code: "SQLITE_BUSY", message: "The database is busy." },
  ];
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ success: false, error: errors.shift() }, { status: 400 }));
  store.openModal("open-connection");
  const draft = { path: '/data/"notes".db', label: "A & B", readOnly: true };
  const pending = store.submitOpenConnection(draft);
  assert.match(render(), /<fieldset[^>]*disabled/);
  assert.match(render(), /type="submit"[^>]*disabled/);
  await pending;
  const invalid = render();
  assert.match(invalid, /value="\/data\/&quot;notes&quot;\.db"/);
  assert.match(invalid, /value="A &amp; B"/);
  assert.match(invalid, /checked\s+name="readOnly"/);
  assert.match(invalid, /name="path"[^>]*autofocus[^>]*aria-invalid="true"/);
  assert.match(invalid, /id="open-database-path-error"[^>]*>Invalid file &lt;notes&gt;/);

  const revised = { path: "/data/other.db", label: "", readOnly: false };
  await store.submitOpenConnection(revised);
  assert.deepEqual(store.getState().modal.draft, revised);
  const busy = render();
  assert.match(busy, /value="\/data\/other\.db"/);
  assert.match(busy, /The database is busy/);
  assert.doesNotMatch(busy, /aria-invalid|open-database-path-error|checked|A &amp; B|disabled/);

  store.closeModal();
  store.openModal("open-connection");
  assert.doesNotMatch(render(), /other\.db|busy|checked|aria-invalid/);
});

test("Open Database ignores a duplicate submission and a late error after reopening", async t => {
  const store = await import("../frontend/js/store.js?open-late");
  const request = Promise.withResolvers();
  const send = t.mock.method(globalThis, "fetch", () => request.promise);
  store.openModal("open-connection");
  const pending = store.submitOpenConnection({ path: "/missing.db", label: "Old", readOnly: true });
  assert.equal(await store.submitOpenConnection({ path: "/new.db" }), null);
  assert.equal(send.mock.callCount(), 1);
  store.closeModal();
  store.openModal("open-connection");
  const fresh = store.getState().modal;
  request.resolve(Response.json({ success: false, error: { code: "NOT_FOUND" } }, { status: 404 }));
  await pending;
  assert.deepEqual(store.getState().modal, fresh);
});
