import { escapeHtml, formatBytes, formatNumber } from "../utils/format.js";

export function formatStorageSize(bytes) {
  return Number.isFinite(bytes) && bytes >= 0 ? formatBytes(bytes) : "Unknown";
}

export function renderDatabaseSizes(status, { compact = false } = {}) {
  const wal = status?.sqlite?.journalMode?.toLowerCase() === "wal";
  const sizes = [
    ["main", compact ? "Main" : "Main file", status?.file?.sizeBytes, "SQLite database file"],
  ];
  if (wal) {
    sizes.push(["wal", compact ? "WAL" : "WAL file", status.file?.walSizeBytes, "Write-ahead log file"]);
  }
  if (!compact || wal) {
    sizes.push(["logical", compact ? "Logical" : "Logical size", status?.estimatedSizeBytes, "Page count × page size, including free pages"]);
  }
  return sizes.map(([kind, label, bytes, description]) => {
    const known = Number.isFinite(bytes) && bytes >= 0;
    const value = status ? formatStorageSize(bytes) : "Loading…";
    const title = known ? `${description} (${formatNumber(bytes)} bytes)` : description;
    return `<span class="${compact ? "status-bar-link" : "block"}" data-db-${kind}-size
      data-size-bytes="${known ? bytes : ""}" title="${escapeHtml(title)}">${label} ${escapeHtml(value)}</span>`;
  }).join("");
}
