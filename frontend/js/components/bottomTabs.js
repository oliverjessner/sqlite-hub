import { escapeHtml } from "../utils/format.js";
import { renderStatusBadge } from "./badges.js";

export function renderBottomTabs(activeTab, counts = {}, modified = false) {
  const tabs = [
    { key: "results", label: "results", meta: counts.resultRows ?? 0 },
    { key: "performance", label: "performance", meta: counts.statementCount ?? 0 },
    { key: "messages", label: "messages", meta: counts.messages ?? 0 },
  ];

  return `
    <div class="editor-result-tabs flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-outline-variant/5 bg-surface-container-low/50 px-4 min-h-10">
      <div class="flex flex-wrap items-center gap-6">
        ${tabs
          .map(
            (tab) => `
              <button
                class="bottom-tab ${activeTab === tab.key ? "is-active" : ""}"
                data-action="set-editor-tab"
                data-tab="${tab.key}"
                type="button"
              >
                ${tab.label}
                <span class="ml-2 text-[9px] opacity-50">${escapeHtml(String(tab.meta))}</span>
              </button>
            `
          )
          .join("")}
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
