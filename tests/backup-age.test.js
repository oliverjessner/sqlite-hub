const assert = require("node:assert/strict");
const test = require("node:test");

const createdAt = "2026-07-14T12:15:00.000Z";
const created = Date.parse(createdAt);
const ready = { backupStatus: "ready", latestVerifiedBackup: { id: "original", createdAt } };

test("the last verified backup shows its age and local creation time once", async () => {
  const { renderBackupAge } = await import("../frontend/js/components/backupAge.js");
  const { formatDateTime } = await import("../frontend/js/utils/format.js");
  const html = renderBackupAge(ready, created + 2 * 60 * 60_000);
  assert.match(html, /data-latest-verified-backup/);
  assert.ok(html.includes(`Last verified backup · <time datetime="${createdAt}">2 hours ago</time>`));
  assert.equal(html.split(formatDateTime(createdAt)).length, 2);
});

test("backup age uses elapsed minutes, hours and days", async () => {
  const { renderBackupAge } = await import("../frontend/js/components/backupAge.js");
  for (const [minutes, label] of [
    [0, "just now"], [1, "1 minute ago"], [59, "59 minutes ago"], [60, "1 hour ago"],
    [1439, "23 hours ago"], [1440, "1 day ago"], [-2, "in 2 minutes"],
  ]) {
    assert.ok(renderBackupAge(ready, created + minutes * 60_000).includes(`>${label}</time>`), label);
  }
});

test("a missing backup is distinct from pending, failed and invalid timestamps", async () => {
  const { renderBackupAge } = await import("../frontend/js/components/backupAge.js");
  const empty = renderBackupAge({ backupStatus: "ready", latestVerifiedBackup: null });
  assert.match(empty, /No verified backup available/);
  const pending = renderBackupAge({ ...ready, backupStatus: "loading" });
  const failed = renderBackupAge({ ...ready, backupStatus: "error" });
  const invalid = renderBackupAge({ ...ready, latestVerifiedBackup: { createdAt: "<bad>" } });
  assert.match(pending, /Checking for a verified backup/);
  assert.match(failed, /Could not check/);
  assert.match(invalid, /Creation time unavailable/);
  assert.doesNotMatch(pending + failed + invalid, /No verified backup|<time|<bad>/);
});
