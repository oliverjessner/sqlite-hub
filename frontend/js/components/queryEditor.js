import { renderDropdownButton } from "./dropdownButton.js";
import { escapeHtml, highlightSql } from "../utils/format.js";

// Keep the split across workspace renders without saving a browser preference.
let editorShare;

export function mountEditorSplitter(view) {
  const splitter = view.querySelector(".editor-splitter");
  if (!splitter) return;
  const workspace = splitter.parentElement;
  let drag = null;

  function resize(value) {
    editorShare = Math.max(0, Math.min(100, Math.round(value)));
    workspace.style.setProperty("--editor-share", editorShare);
    splitter.setAttribute("aria-valuenow", editorShare);
  }

  resize(editorShare ?? Number(splitter.getAttribute("aria-valuenow")));
  splitter.addEventListener("pointerdown", event => {
    if (event.button !== 0 || drag) return;
    // Only the space above both panes' minimum heights is adjustable.
    const panes = [splitter.previousElementSibling, splitter.nextElementSibling];
    const range = panes.reduce((sum, pane) => sum + pane.offsetHeight - parseFloat(getComputedStyle(pane).flexBasis), 0);
    if (range <= 0) return;
    event.preventDefault();
    splitter.focus({ preventScroll: true });
    splitter.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, y: event.clientY, share: editorShare, range };
  });
  splitter.addEventListener("pointermove", event => {
    if (event.pointerId === drag?.id) resize(drag.share + (event.clientY - drag.y) * 100 / drag.range);
  });
  splitter.addEventListener("pointercancel", event => {
    if (event.pointerId === drag?.id) resize(drag.share);
  });
  splitter.addEventListener("lostpointercapture", event => {
    if (event.pointerId === drag?.id) drag = null;
  });
  splitter.addEventListener("keydown", event => {
    if (event.key === "Escape" && drag) {
      event.preventDefault();
      resize(drag.share);
      splitter.releasePointerCapture(drag.id);
      drag = null;
      return;
    }
    const steps = { ArrowUp: editorShare - 5, ArrowDown: editorShare + 5, Home: 0, End: 100 };
    if (!Object.hasOwn(steps, event.key) || drag) return;
    event.preventDefault();
    resize(steps[event.key]);
  });
}

export function renderHighlightedQuery(query) {
  const placeholder = '<span class="text-on-surface-variant/35">SELECT name FROM sqlite_master WHERE type = \'table\';</span>';
  // Keep each number with its logical line, including blank lines and soft wraps.
  return String(query ?? "").split("\n")
    .map((line, index) => `<span class="query-editor-line" data-line="${String(index + 1).padStart(2, "0")}">${query ? highlightSql(line) : placeholder}</span>`)
    .join("");
}

function renderEditorSurface({ query }) {
  return [
    '<div id="sql-editor-input" class="query-editor-shell relative min-h-0 overflow-hidden bg-surface-container font-mono text-sm leading-relaxed">',
    '<div class="pointer-events-none absolute right-0 top-0 p-4 opacity-5"><span class="material-symbols-outlined text-[120px] font-thin">terminal</span></div>',
    '<div class="query-editor-layer relative z-10">',
    '<div aria-hidden="true" class="query-editor-highlight custom-scrollbar" data-query-editor-highlight>',
    renderHighlightedQuery(query),
    "</div>",
    '<textarea class="query-editor-input custom-scrollbar relative z-10 h-full resize-none border-none focus:ring-0" data-bind="current-query" aria-label="SQL query" placeholder="SELECT name FROM sqlite_master WHERE type = \'table\';" spellcheck="false">',
    escapeHtml(query),
    "</textarea></div></div>",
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
              class="query-editor-tab flex min-w-36 max-w-80 shrink-0 gap-1 border-r border-outline-variant/10 ${active ? "bg-surface-container text-primary-container" : "text-on-surface-variant/60 hover:bg-surface-container-low"}"
              role="presentation"
            >
              <button
                class="flex min-w-0 flex-1 items-center gap-2 pl-3 py-2 text-left"
                data-action="select-editor-query-tab"
                data-tab-id="${id}"
                role="tab"
                title="${title}"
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
  output = "",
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
      <div class="workspace-header workspace-header--low shrink-0">
        <div class="query-editor-toolbar">
          <div class="query-editor-toolbar__left">${left}</div>
          <div class="query-editor-toolbar__center">${center}</div>
          <div class="query-editor-toolbar__right">${right}</div>
        </div>
      </div>
      ${editorVisible ? renderQueryTabs(queryTabs, activeQueryTabId, busy) : ""}
      <div class="editor-panes flex min-h-0 flex-1 flex-col">
        ${editorVisible ? renderEditorSurface({ query }) : ""}
        ${output}
      </div>
  `;
}
