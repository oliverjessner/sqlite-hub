const assert = require("node:assert/strict");
const test = require("node:test");
const {
  BACKUP_FIXTURE_FILENAME,
  MENU_SCENARIOS,
} = require("../scripts/screenshot_sqlite_hub");

test("automatic screenshots include the isolated backup drawer fixture", () => {
  assert.equal(BACKUP_FIXTURE_FILENAME, "backup_drawer.png");
});

test("automatic screenshots include the dedicated Discover route", () => {
  assert.equal(MENU_SCENARIOS.find(scenario => scenario.slug === "discovery")?.path, "/discovery");
});

test("automatic screenshots cover Browse and Sheets as separate table modes", () => {
  const browse = MENU_SCENARIOS.find((scenario) => scenario.slug === "browse");
  const sheets = MENU_SCENARIOS.find((scenario) => scenario.slug === "sheets");

  assert.equal(browse?.path, "/browse");
  assert.ok(browse.drawers.some((drawer) => drawer.extra === "roweditor"));
  assert.equal(sheets?.path, "/sheets");
});
