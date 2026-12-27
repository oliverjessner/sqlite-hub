const assert = require("node:assert/strict");
const test = require("node:test");

async function render(modal) {
  const { getState } = await import("../frontend/js/store.js");
  const { renderModal } = await import("../frontend/js/components/modal.js");
  return renderModal({ ...getState(), modal });
}

test("the shared dialog is named by its heading and exposes a labelled close button", async () => {
  assert.equal(await render(null), "");
  for (const [kind, title] of [
    ["open-connection", "Open Database"],
    ["delete-row", "Delete Row"],
    ["transaction-switch", "Transaction open"],
  ]) {
    const html = await render({ kind });
    const shell = html.match(/<div\b[^>]*role="dialog"[^>]*>/g);
    assert.equal(shell?.length, 1);
    assert.match(shell[0], /class="app-modal-shell\b/);
    assert.match(shell[0], /aria-modal="true"/);
    assert.match(shell[0], /aria-labelledby="app-modal-title"/);
    assert.match(shell[0], /tabindex="-1"/);
    assert.ok(shell[0].includes(`data-modal-kind="${kind}"`));
    assert.equal(html.match(/id="app-modal-title"/g)?.length, 1);
    assert.equal(html.match(/<h2[^>]*id="app-modal-title"[^>]*>([^<]+)<\/h2>/)?.[1].trim(), title);
    assert.match(html, /<button[^>]*data-action="close-modal"[^>]*aria-label="Close dialog"[^>]*>\s*<span[^>]*aria-hidden="true">close<\/span>/);
  }
});

test("the dialog shell leaves focus to the error field or safe action and remains focusable while busy", async () => {
  const invalid = await render({ kind: "open-connection", error: { code: "FILE_NOT_FOUND", message: "Missing file" } });
  assert.equal(invalid.match(/\bautofocus\b/g)?.length, 1);
  assert.match(invalid, /<input[^>]*id="open-database-path"[^>]*autofocus/);

  const confirmation = await render({ kind: "transaction-switch" });
  assert.equal(confirmation.match(/\bautofocus\b/g)?.length, 1);
  assert.match(confirmation, /<button[^>]*autofocus[^>]*>\s*Cancel\s*<\/button>/);

  const busy = await render({ kind: "transaction-switch", submitting: true });
  assert.match(busy, /role="dialog"[^>]*tabindex="-1"/);
  assert.match(busy, /aria-label="Close dialog"[^>]*disabled/);
  assert.ok(busy.match(/<button\b[^>]*>/g).every(tag => tag.includes("disabled")));
});
