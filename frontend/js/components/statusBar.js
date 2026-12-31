import { escapeHtml, formatDateTime } from "../utils/format.js";
import { renderDatabaseSizes } from "./databaseStorage.js";

export function renderStatusBar(state) {
  const active = state.connections.active;
  const status = state.databaseStatus;
  const mode = status?.sqlite?.journalMode?.toUpperCase() ?? (status ? "Unknown" : "Loading…");
  const result = state.editor.result;
  const inEditor = state.route.name === "editor" || state.route.name === "editorResults";

  return `
    <div class="status-bar-shell">
      <div class="status-bar-primary">
        <span class="status-bar-text">
          ${
            active
              ? `ACTIVE_DB // ${escapeHtml(active.label)}`
              : "NO_ACTIVE_DATABASE // OPEN DATABASE"
          }
        </span>
        <div class="status-bar-dot"></div>
      </div>
      <div class="status-bar-secondary">
        <span class="status-bar-link">
          ${active ? (active.readOnly ? "READ_ONLY" : "READ_WRITE") : "IDLE"}
        </span>
        ${active ? `
          <span class="status-bar-link" data-db-journal>Journal ${escapeHtml(mode)}</span>
          ${renderDatabaseSizes(status, { compact: true })}
        ` : ""}
        ${result || !inEditor ? `
          <span class="status-bar-link">
            ${result ? `last query ${escapeHtml(String(result.timingMs ?? 0))}ms` : "no query executed"}
          </span>
        ` : ""}
        ${active?.lastOpenedAt ? `<span class="status-bar-link">${escapeHtml(formatDateTime(active.lastOpenedAt))}</span>` : ""}
      </div>
    </div>
  `;
}
