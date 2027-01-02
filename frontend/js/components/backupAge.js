import { escapeHtml, formatDateTime } from "../utils/format.js";

const relativeTime = new Intl.RelativeTimeFormat("en-GB");

function formatAge(created, now) {
  const minutes = Math.trunc((created - now) / 60_000);
  if (Math.abs(minutes) >= 1440) return relativeTime.format(Math.trunc(minutes / 1440), "day");
  if (Math.abs(minutes) >= 60) return relativeTime.format(Math.trunc(minutes / 60), "hour");
  return minutes ? relativeTime.format(minutes, "minute") : "just now";
}

export function renderBackupAge(modal, now = Date.now()) {
  const backup = modal.latestVerifiedBackup;
  const restore = modal.operation === "restore";
  let content;
  if (modal.backupStatus === "loading") {
    content = "Checking for a verified backup…";
  } else if (modal.backupStatus !== "ready") {
    if (restore) {
      return `<div class="restore-warning" data-latest-verified-backup role="alert">
        <span class="material-symbols-outlined" aria-hidden="true">warning</span>
        Could not check when the last verified backup was created.
      </div>`;
    }
    content = "Could not check the last verified backup.";
  } else if (!backup) {
    content = "No verified backup available";
  } else {
    const created = Date.parse(backup.createdAt);
    if (Number.isFinite(created)) {
      const iso = new Date(created).toISOString();
      content = `Last verified backup · <time datetime="${iso}">${escapeHtml(formatAge(created, now))}</time>`;
      if (!restore || backup.id !== modal.backupId) {
        content += ` <span class="text-on-surface-variant">(${escapeHtml(formatDateTime(iso))})</span>`;
      }
    } else {
      content = "Last verified backup · Creation time unavailable";
    }
  }
  return `<div class="text-sm text-on-surface" data-latest-verified-backup role="status">${content}</div>`;
}
