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

async function renderSafetyDialog(options) {
  const { getState } = await import("../frontend/js/store.js");
  const { renderModal } = await import("../frontend/js/components/modal.js");
  return renderModal({ ...getState(), modal: { kind: "backup-safety", ...options } });
}

test("restore names its target, dates the selected backup once and preserves the different-file warning", async () => {
  const { formatDateTime } = await import("../frontend/js/utils/format.js");
  const html = await renderSafetyDialog({
    ...ready, operation: "restore", backupId: "original",
    backupName: "Weekly <copy>", backupCreatedAt: createdAt, backupSourcePath: "/tmp/old.db",
    restoreTargetPath: "/tmp/live.db", restoreTargetLabel: "Orders & <returns>",
  });
  assert.match(html, /Restore <span[^>]*><code>Orders &amp; &lt;returns&gt;<\/code>\?/);
  assert.match(html, /Weekly &lt;copy&gt;/);
  assert.ok(html.includes(`<time datetime="${createdAt}">${formatDateTime(createdAt)}</time>`));
  assert.equal(html.split(formatDateTime(createdAt)).length, 2);
  assert.match(html, /This backup was created from a different file\.[\s\S]*\/tmp\/live.db[\s\S]*\/tmp\/old.db/);
  assert.doesNotMatch(html, /Create a safety backup\?|Continue without backup/);
});

test("restoring without a backup keeps progress on the selected action", async () => {
  const html = await renderSafetyDialog({
    ...ready, operation: "restore", choice: "continue", submitting: true, restoreTargetLabel: "Notes",
  });
  assert.match(html, /data-action="backup-safety-continue"[^>]*disabled[^>]*>\s*Restoring…/);
  assert.match(html, /data-action="backup-safety-create"[^>]*disabled[^>]*>\s*Back up &amp; restore/);
});

test("SQL and import keep their original safety dialog and actions", async () => {
  for (const operation of ["sql", "import"]) {
    const html = await renderSafetyDialog({ operation, backupStatus: "error" });
    assert.match(html, /Create a safety backup\?/);
    assert.match(html, /Create backup and continue/);
    assert.match(html, /Continue without backup/);
    assert.match(html, /Could not check the last verified backup\./);
    assert.doesNotMatch(html, /data-restore-confirmation|Restore without backup|Preview changes/);
  }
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
