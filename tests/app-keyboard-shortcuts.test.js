const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("escape closes the backup compare drawer", () => {
  const source = readFileSync(path.resolve(__dirname, "../frontend/js/app.js"), "utf8");

  assert.match(
    source,
    /state\.route\.name === 'backups' && state\.backups\.diff\?\.visible[\s\S]{0,180}?closeBackupDiffDrawer\(\);/
  );
});

test("document todo changes use the autosave debounce", () => {
  const source = readFileSync(path.resolve(__dirname, "../frontend/js/app.js"), "utf8");

  assert.match(
    source,
    /case 'toggle-document-todo':[\s\S]{0,180}?toggleCurrentDocumentTodo\(actionNode\.dataset\.lineIndex\)[\s\S]{0,180}?scheduleDocumentAutosave\(getState\(\)\.documents\.selectedId\);/
  );
});

test("document saved state patches text nodes without replacing the view", () => {
  const source = readFileSync(path.resolve(__dirname, "../frontend/js/app.js"), "utf8");

  assert.match(source, /function patchDocumentsTextOnlyUi\(state, nextMainMarkup\)/);
  assert.match(source, /patchDocumentsTextNodes\('\[data-document-save-state\]', scratch\)/);
  assert.match(source, /patchDocumentsTextNodes\('\[data-document-list-meta\]', scratch\)/);
  assert.match(
    source,
    /canPatchDocumentsMain[\s\S]{0,180}?mainPatched = patchDocumentsTextOnlyUi\(state, main\);/
  );
});

test("document insert actions use the remembered editor cursor range", () => {
  const source = readFileSync(path.resolve(__dirname, "../frontend/js/app.js"), "utf8");

  assert.match(source, /let lastDocumentEditorInsertionRange = null;/);
  assert.match(source, /function rememberDocumentEditorInsertionRange\(textarea\)/);
  assert.match(source, /function rememberDocumentEditorInsertionRangeFromTarget\(target\)/);
  assert.match(source, /document\.addEventListener\('selectionchange'/);
  assert.match(
    source,
    /case 'insert-document-time-metadata':[\s\S]{0,120}?getCurrentDocumentEditorInsertionRange\(\)/
  );
  assert.match(
    source,
    /case 'insert-document-saved-queries':[\s\S]{0,120}?getCurrentDocumentEditorInsertionRange\(\)/
  );
  assert.match(
    source,
    /case 'insert-document-database-info':[\s\S]{0,120}?getCurrentDocumentEditorInsertionRange\(\)/
  );
  assert.match(
    source,
    /case 'open-document-insert-chart-modal':[\s\S]{0,120}?getCurrentDocumentEditorInsertionRange\(\)/
  );
});

test("Tab and Shift+Tab stay in a busy dialog with no enabled controls", async () => {
  const { wrapModalTab } = await import("../frontend/js/components/modalFocus.js");
  const disabled = { tabIndex: 0, matches: selector => selector === ":disabled" };
  for (const shiftKey of [true, false]) {
    let prevented = false;
    let focused = false;
    const dialog = { querySelectorAll: () => [disabled], focus() { focused = true; } };
    wrapModalTab({ shiftKey, target: dialog, preventDefault() { prevented = true; } }, dialog);
    assert.ok(prevented && focused);
  }
});
