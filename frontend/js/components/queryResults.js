import { renderDataGrid } from "./dataGrid.js";
import { renderDataValueBadge } from "./badges.js";
import { escapeHtml, formatCellValue, formatNumber } from "../utils/format.js";

function getSortIcon(columnName, sortColumn, sortDirection) {
  if (columnName !== sortColumn) {
    return "unfold_more";
  }

  return sortDirection === "desc" ? "south" : "north";
}

const COPY_COLUMN_ACTIONS = [
  { mode: "column", label: "Copy column" },
  { mode: "column-with-header", label: "Copy column with header" },
  { mode: "first-10", label: "Copy first 10" },
  { mode: "markdown-todo", label: "Export as Markdown Todo" },
];

function renderColumnActionMenu(columnName, resultScope) {
  return `
    <details class="query-result-column-menu" data-copy-column-menu>
      <summary
        aria-label="Column actions for ${escapeHtml(columnName)}"
        class="query-result-column-menu__toggle"
        title="Column actions"
      >
        <span class="material-symbols-outlined" aria-hidden="true">more_vert</span>
      </summary>
      <div class="query-result-column-menu__panel" role="menu"${resultScope === "charts" ? ` aria-label="${escapeHtml(columnName)}"` : ""}>
        ${COPY_COLUMN_ACTIONS.map(
          (item) => `
            <button
              class="query-result-column-menu__item"
              data-action="open-copy-column-modal"
              data-column-name="${escapeHtml(columnName)}"
              data-copy-mode="${escapeHtml(item.mode)}"
              data-result-scope="${escapeHtml(resultScope)}"
              role="menuitem"
              type="button"
            >
              ${escapeHtml(item.label)}
            </button>
          `
        ).join("")}
      </div>
    </details>
  `;
}

function renderSortableHeader(columnName, sortColumn, sortDirection, { resultScope, sortAction }) {
  const isActive = columnName === sortColumn;
  const labelMarkup = `<span class="query-result-column-label truncate" title="${escapeHtml(columnName)}">${escapeHtml(
    columnName
  )}</span>`;

  return `
    <div
      class="query-result-column-header"
      data-column-name="${escapeHtml(columnName)}"
      data-result-column-header
      data-result-scope="${escapeHtml(resultScope)}"
    >
      ${
        sortAction
          ? `
            <button
              class="query-result-column-sort ${
                isActive ? "text-primary-container" : "text-on-surface-variant hover:text-primary-container"
              }"
              data-action="${escapeHtml(sortAction)}"
              data-column-name="${escapeHtml(columnName)}"
              type="button"
            >
              ${labelMarkup}
              <span class="material-symbols-outlined text-sm leading-none">${getSortIcon(
                columnName,
                sortColumn,
                sortDirection
              )}</span>
            </button>
          `
          : `<span class="query-result-column-static text-on-surface-variant">${labelMarkup}</span>`
      }
      ${renderColumnActionMenu(columnName, resultScope)}
    </div>
  `;
}

// Keep column widths independent of the current window. Sample only the
// initial rows, and wrap longer values without clipping the actual text.
const INITIAL_ROWS = 32;

function columnWidth(name, sample) {
  let length = name.length + 6;
  for (const row of sample) {
    if (typeof row[name] === "string") length = Math.max(length, row[name].length);
  }
  return Math.min(32, Math.max(10, Math.ceil(length / 2) + 3));
}

export function queryGridRows(names, { editable, virtual, selectedRowIndex }) {
  return {
    columns: names.map(name => ({
      cellClassName: "px-4 py-3 align-top text-on-surface",
      render: row => renderDataValueBadge(row[name]) ||
        `<span class="text-on-surface">${escapeHtml(formatCellValue(row[name]))}</span>`,
    })),
    getRowClass: (_, index) =>
      `${!virtual && selectedRowIndex === index ? "bg-surface-bright" : index % 2 === 0 ? "bg-surface-container-low" : "bg-surface-container-lowest"} transition-colors ${
        editable ? "cursor-pointer hover:bg-surface-bright" : "hover:bg-surface-bright"
      }`,
    getRowAttrs: (_, index) => {
      const action = editable ? 'data-action="select-editor-row" ' : "";
      if (!virtual) return editable ? `${action}data-row-index="${index}"` : "";
      // The header occupies the first row in the accessible table.
      return `${action}data-result-row data-row-index="${index}" aria-rowindex="${index + 2}"`;
    },
  };
}

export function renderQueryResultsPane(
  result,
  {
    selectedRowIndex = null,
    editable = false,
    sortColumn = null,
    sortDirection = null,
    resultScope = "editor",
    sortAction = "sort-editor-results-column",
    scrollKey = "",
    revision = 0,
  } = {}
) {
  if (!result) {
    return `
      <div class="flex h-full flex-col items-center justify-center bg-surface-container-lowest text-on-surface-variant/30">
        <span class="material-symbols-outlined mb-3 text-5xl">database_off</span>
        <p class="font-mono text-[10px] uppercase tracking-[0.22em]">
          NO_QUERY_RESULTS_AVAILABLE
        </p>
      </div>
    `;
  }

  const names = result.columns ?? [];
  const rows = result.rows ?? [];
  const virtual = resultScope === "editor" && names.length > 0 && rows.length > 100;
  const initial = virtual ? rows.slice(0, INITIAL_ROWS) : rows;
  const grid = queryGridRows(names, { editable, selectedRowIndex, virtual });
  let minWidth = 0;
  grid.columns.forEach((column, index) => {
    const name = names[index];
    column.headerClassName =
      "query-result-header-cell border-b-2 border-primary-container px-4 py-3 text-[10px] font-bold uppercase tracking-widest";
    column.renderHeader = () => renderSortableHeader(name, sortColumn, sortDirection, { resultScope, sortAction });
    if (virtual) {
      const width = columnWidth(name, initial);
      column.colStyle = `width:${width}rem`;
      minWidth += width;
    }
  });

  return `
    <div class="relative flex h-full min-h-0 flex-col overflow-hidden bg-surface-container">
      ${
        result.truncated && resultScope !== "charts"
          ? `
              <div class="border-b border-primary-container/20 bg-primary-container/10 px-4 py-2 text-xs text-on-surface">
                Showing the first ${escapeHtml(String(result.rowLimit ?? result.rows?.length ?? 0))} rows. Refine the query or export it to process the complete result set.
              </div>
            `
          : ""
      }
      <div
        class="custom-scrollbar min-h-0 flex-1 overflow-auto bg-surface-container-lowest"
        ${resultScope === "charts" ? 'data-chart-rows tabindex="0" role="region" aria-label="Query rows"' : ""}
        ${virtual ? `data-virtual-results data-revision="${Number(revision)}" data-editable="${Boolean(editable)}"` : ""}
        ${
          scrollKey
            ? `data-table-horizontal-scroll data-table-scroll-key="${escapeHtml(scrollKey)}"`
            : ""
        }
      >
        ${
          result.columns?.length
              ? renderDataGrid({
                  ...grid,
                  rows: initial,
                  rowCount: virtual ? rows.length + 1 : null,
                  tableStyle: virtual ? `min-width:${minWidth}rem` : "",
                  tableClass: "data-table min-w-full border-collapse text-left font-mono text-xs",
                  theadClass: "sticky top-0 z-10 bg-surface-container-highest text-on-surface",
                  tbodyClass: "divide-y divide-outline-variant/5",
                })
            : `
                <div class="flex h-full flex-col items-center justify-center text-center text-on-surface-variant/35">
                  <span class="material-symbols-outlined mb-3 text-4xl">rule</span>
                  <p class="font-mono text-[10px] uppercase tracking-[0.22em]">
                    STATEMENT_RETURNED_NO_RESULT_SET
                  </p>
                </div>
              `
        }
      </div>
    </div>
  `;
}
