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
