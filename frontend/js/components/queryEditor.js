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

function renderQueryTabs(tabs = [], activeTabId = '', busy = false) {
  return `
    <div class="query-editor-tabs flex min-h-10 items-stretch gap-1 border-b border-outline-variant/10 bg-surface-container-lowest">
      <div class="flex min-w-0 overflow-x-auto" role="tablist" aria-label="SQL editor tabs">
        ${tabs.map(tab => {
          const active = tab.id === activeTabId;
          const closeDisabled = active && busy;
          const title = escapeHtml(tab.title || "Query");
          const id = escapeHtml(tab.id);

          return `
            <div
              class="query-editor-tab flex min-w-36 max-w-64 shrink-0 gap-1 border-r border-outline-variant/10 ${active ? "bg-surface-container text-primary-container" : "text-on-surface-variant/60 hover:bg-surface-container-low"}"
              role="presentation"
            >
              <button
                class="flex min-w-0 flex-1 items-center gap-2 pl-3 py-2 text-left"
                data-action="select-editor-query-tab"
                data-tab-id="${id}"
                role="tab"
                aria-selected="${active}"
                type="button"
              >
                <span class="material-symbols-outlined text-sm" aria-hidden="true">${tab.origin ? "auto_fix_high" : "description"}</span>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-xs font-bold">${title}</span>
                  ${tab.origin ? `<span class="block truncate font-mono text-[9px] uppercase tracking-[0.12em]">${escapeHtml(tab.origin)}</span>` : ""}
                </span>
              </button>
              <button
                class="query-history-icon-button shrink-0 self-center"
                data-action="close-editor-query-tab"
                data-tab-id="${id}"
                aria-label="Close tab ${title}"
                title="${closeDisabled ? "Wait for the SQL operation to finish" : "Close tab"}"
                type="button"
                ${closeDisabled ? "disabled" : ""}
              >
                <span class="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
              </button>
            </div>
          `;
        }).join("")}
      </div>
      <button
        class="query-history-icon-button shrink-0 self-center"
        data-action="new-editor-query-tab"
        aria-label="New query tab"
        title="${busy ? "Wait for the SQL operation to finish" : "New query tab"}"
        type="button"
        ${busy ? "disabled" : ""}
      >
        <span class="material-symbols-outlined text-[18px]" aria-hidden="true">add</span>
      </button>
    </div>
  `;
}

export function renderQueryEditor({
  query,
  queryTabs = [],
  activeQueryTabId = '',
  canReopenTab = false,
  executing = false,
  resolvingTransaction = false,
  exporting = false,
  editorVisible = true,
  historyVisible = true,
}) {
  const secondaryButtonClass = "standard-button";
  const busy = executing || resolvingTransaction;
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
          action: "new-editor-query-tab",
          icon: "add",
          label: "New tab",
          disabled: busy,
        },
        ...(canReopenTab ? [{
          action: "reopen-closed-editor-query-tab",
          icon: "undo",
          label: "Reopen closed tab",
          disabled: busy,
        }] : []),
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
              ${renderQueryTabs(queryTabs, activeQueryTabId, busy)}
              ${renderEditorSurface({ query })}
            </div>
          `
          : ""
      }
    </div>
  `;
}
