import { renderDropdownButton } from "./dropdownButton.js";
import { escapeHtml, highlightSql } from "../utils/format.js";

function renderLineNumbers(query) {
  const lineCount = Math.max(1, String(query || "").split("\n").length);

  return Array.from({ length: lineCount }, (_, index) => index + 1)
    .map((value) => `<span>${String(value).padStart(2, "0")}</span>`)
    .join("");
}

function renderHighlightedQuery(query) {
  if (query) {
    return highlightSql(query);
  }

  return '<span class="text-on-surface-variant/35">SELECT name FROM sqlite_master WHERE type = \'table\';</span>';
}

function renderEditorSurface({ query }) {
  return [
    '<div class="query-editor-shell flex min-h-0 flex-1 overflow-hidden">',
    '<div class="flex w-12 min-h-0 overflow-hidden bg-surface-container-lowest py-4 font-mono text-xs select-none text-outline-variant/30">',
    '<div class="query-editor-gutter-track flex w-full flex-col items-center" data-query-editor-gutter>',
    renderLineNumbers(query),
    "</div></div>",
    '<div class="relative min-h-0 flex-1 overflow-hidden bg-surface-container p-6 font-mono text-sm leading-relaxed">',
    '<div class="pointer-events-none absolute right-0 top-0 p-4 opacity-5"><span class="material-symbols-outlined text-[120px] font-thin">terminal</span></div>',
    '<div class="query-editor-layer relative z-10 h-full min-h-[140px]">',
    '<div aria-hidden="true" class="query-editor-highlight" data-query-editor-highlight>',
    renderHighlightedQuery(query),
    "</div>",
    '<textarea class="query-editor-input custom-scrollbar relative z-10 h-full min-h-[140px] w-full resize-none border-none focus:ring-0" data-bind="current-query" placeholder="SELECT name FROM sqlite_master WHERE type = \'table\';" spellcheck="false">',
    escapeHtml(query),
    "</textarea></div></div></div>",
  ].join("");
}

function renderQueryTabs(tabs = [], activeTabId = '') {
  return `
    <div class="flex min-h-10 items-stretch overflow-x-auto border-b border-outline-variant/10 bg-surface-container-lowest" role="tablist" aria-label="SQL editor tabs">
      ${tabs
        .map(tab => {
          const active = tab.id === activeTabId;

          return `
            <button
              class="flex min-w-36 max-w-64 items-center gap-2 border-r border-outline-variant/10 px-3 py-2 text-left ${active ? "bg-surface-container text-primary-container" : "text-on-surface-variant/60 hover:bg-surface-container-low"}"
              data-action="select-editor-query-tab"
              data-tab-id="${escapeHtml(tab.id)}"
              role="tab"
              aria-selected="${active ? "true" : "false"}"
              type="button"
            >
              <span class="material-symbols-outlined text-sm">${tab.origin ? "auto_fix_high" : "description"}</span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-xs font-bold">${escapeHtml(tab.title || "Query")}</span>
                ${tab.origin ? `<span class="block truncate font-mono text-[9px] uppercase tracking-[0.12em]">${escapeHtml(tab.origin)}</span>` : ""}
              </span>
            </button>
          `;
        })
        .join("")}
    </div>
  `;
}

export function renderQueryEditor({
  query,
  queryTabs = [],
  activeQueryTabId = '',
  executing = false,
  resolvingTransaction = false,
  exporting = false,
  editorVisible = true,
  historyVisible = true,
}) {
  const secondaryButtonClass = "standard-button";
  const left = `
    <button
      class="${secondaryButtonClass} panel-toggle-button ${editorVisible ? "" : "is-active"}"
      aria-pressed="${editorVisible ? "false" : "true"}"
      data-action="toggle-editor-panel"
      data-next-value="${editorVisible ? "false" : "true"}"
      type="button"
    >
      <span class="material-symbols-outlined text-sm">${editorVisible ? "keyboard_arrow_down" : "terminal"}</span>
      ${editorVisible ? "Hide Editor" : "Show Editor"}
    </button>
  `;

  const center = `
    ${renderDropdownButton({
      icon: "edit_note",
      label: "Editor",
      title: "Editor actions",
      items: [
        {
          action: "format-current-query",
          icon: "format_align_left",
          label: "Format",
        },
        {
          action: "clear-query",
          icon: "delete_sweep",
          label: "Clear",
          danger: true,
        },
        {
          action: "copy-current-query",
          icon: "content_copy",
          label: "Copy to Clipboard",
        },
      ],
    })}
    <button
      class="${secondaryButtonClass}"
      data-action="open-query-export-modal"
      type="button"
    >
      <span class="material-symbols-outlined text-sm">download</span>
      ${exporting ? "Exporting..." : "Export"}
    </button>
    <button
      class="signature-button"
      data-action="execute-query"
      type="button"
      ${executing ? 'disabled aria-busy="true"' : resolvingTransaction ? 'disabled' : ''}
    >
      ${executing ? "RUNNING..." : "EXECUTE"}
    </button>
  `;

  const right = `
    <button
      class="${secondaryButtonClass} panel-toggle-button ${historyVisible ? "" : "is-active"}"
      aria-expanded="${historyVisible ? "true" : "false"}"
      data-action="toggle-query-history-panel"
      data-next-value="${historyVisible ? "false" : "true"}"
      type="button"
    >
      <span class="material-symbols-outlined text-sm" aria-hidden="true">${historyVisible ? "visibility_off" : "visibility"}</span>
      ${historyVisible ? "Hide History" : "Show History"}
    </button>
  `;

  return `
    <div class="flex h-full min-h-0 flex-col">
      <div class="workspace-header workspace-header--low">
        <div class="query-editor-toolbar">
          <div class="query-editor-toolbar__left">${left}</div>
          <div class="query-editor-toolbar__center">${center}</div>
          <div class="query-editor-toolbar__right">${right}</div>
        </div>
      </div>
      ${
        editorVisible
          ? `
            <div class="flex min-h-0 flex-1 flex-col">
              ${renderQueryTabs(queryTabs, activeQueryTabId)}
              ${renderEditorSurface({ query })}
            </div>
          `
          : ""
      }
    </div>
  `;
}
