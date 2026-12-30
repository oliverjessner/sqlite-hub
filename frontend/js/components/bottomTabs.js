import { escapeHtml, formatBytes, formatExecutionTimeMs, formatNumber } from "../utils/format.js";
import { renderStatusBadge } from "./badges.js";

function renderPerformanceDetails(metrics) {
  const values = metrics && [
    ["Execution Time", formatExecutionTimeMs(metrics.timingMs)],
    ["Statements", formatNumber(metrics.statementCount)],
    ["Rows Returned", formatNumber(metrics.rowCount)],
    ["Rows Affected", formatNumber(metrics.affectedRowCount)],
    ["Result Size", formatBytes(metrics.resultSize)],
  ];

  return `
    <details class="dropdown-button dropdown-button--align-right" data-dropdown-button data-query-performance>
      <summary class="standard-button dropdown-button__toggle" aria-label="Performance details" title="Performance details">
        <span class="material-symbols-outlined" aria-hidden="true">speed</span>
        <span class="material-symbols-outlined dropdown-button__chevron" aria-hidden="true">expand_more</span>
      </summary>
      <div class="dropdown-button__panel query-performance-panel custom-scrollbar" tabindex="0" role="region" aria-label="Query performance">
        ${values
          ? `<dl>${values.map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`).join("")}</dl>`
          : "<p>Details are available after a successful run.</p>"}
      </div>
    </details>
  `;
}

export function renderBottomTabs(activeTab, counts = {}, modified = false, metrics = null) {
  const tabs = [
    { key: "results", label: "results", meta: counts.resultRows ?? 0 },
    { key: "messages", label: "messages", meta: counts.messages ?? 0 },
  ];

  return `
    <div class="editor-result-tabs flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-outline-variant/5 bg-surface-container-low/50 px-4 min-h-10">
      <div class="editor-result-tabs__controls flex flex-wrap items-center gap-4">
        ${tabs
          .map(
            (tab) => `
              <button
                class="bottom-tab ${activeTab === tab.key ? "is-active" : ""}"
                data-action="set-editor-tab"
                data-tab="${tab.key}"
                aria-pressed="${activeTab === tab.key}"
                type="button"
              >
                ${tab.label}
                <span class="ml-2 text-[9px] opacity-50">${escapeHtml(String(tab.meta))}</span>
              </button>
            `
          )
          .join("")}
        ${renderPerformanceDetails(metrics)}
      </div>
      <span data-query-modified role="status" title="The displayed rows come from an earlier query." ${modified ? "" : "hidden"}>
        ${renderStatusBadge("Query modified", "primary")}
      </span>
      <div class="editor-result-tabs__engine flex items-center gap-2">
        <span class="material-symbols-outlined text-xs text-on-surface-variant/30">database</span>
        <span class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/45">
          sqlite
        </span>
      </div>
    </div>
  `;
}
