import { getDataColumnLock, renderEditableDataCell } from '../components/editableDataCell.js';
import { renderDataGrid } from '../components/dataGrid.js';
import { renderTableScope } from '../components/tableScope.js';
import { renderRowEditorPanel } from '../components/rowEditorPanel.js';
import { describeRowIdentity } from '../utils/rowEditorIdentity.js';
import { renderDataValueBadge, renderVirtualTableBadge } from '../components/badges.js';
import { buildWorkspaceOpenItems, renderWorkspaceOpenDropdown } from '../components/workspaceOpenDropdown.js';
import { renderDropdownButton } from '../components/dropdownButton.js';
import { escapeHtml, formatCellValue, formatNumber, isBlobPreview, truncateMiddle } from '../utils/format.js';
import { detectEmailValue } from '../utils/emailPreview.js';
import { compactPathForDisplay, detectFilePathValue } from '../utils/filePathPreview.js';
import { dataConnectionMismatch } from '../router.js';
import { SHEET_BATCH_SIZE, sheetRowActions } from '../utils/sheetRows.js';

function getSelectedRow(state) {
    if (state.dataBrowser.selectedRow) {
        return state.dataBrowser.selectedRow;
    }

    const rowIndex = state.dataBrowser.selectedRowIndex;

    if (typeof rowIndex !== 'number') {
        return null;
    }

    return state.dataBrowser.table?.rows?.[rowIndex] ?? null;
}

function getFilteredTables(tables, searchQuery) {
    const normalizedSearch = String(searchQuery ?? '')
        .trim()
        .toLowerCase();

    if (!normalizedSearch) {
        return tables;
    }

    return tables.filter(table => table.name.toLowerCase().includes(normalizedSearch));
}

export function buildDataSidebarSignature(state) {
    if (state?.route?.name !== 'data') {
        return '';
    }

    const dataBrowser = state.dataBrowser ?? {};
    const tablesVisible = dataBrowser.tablesVisible !== false;

    if (!tablesVisible) {
        return dataBrowser.compact ? 'data-sidebar:compact-hidden' : 'data-sidebar:hidden';
    }

    const tables = dataBrowser.tables ?? [];

    return JSON.stringify({
        compact: Boolean(dataBrowser.compact),
        chooserError: dataBrowser.compact ? dataBrowser.error : null,
        loadingEmpty: Boolean(dataBrowser.loading && !tables.length),
        tableSearchQuery: dataBrowser.tableSearchQuery ?? '',
        tables: tables.map(table => [
            table.name,
            table.columnCount ?? 0,
            Boolean(table.isVirtual),
            Boolean(table.isShadow),
            table.tableKind ?? '',
        ]),
    });
}

function renderDataTableSearch(state) {
    return `
      <label class="table-designer-sidebar__search">
        <span class="material-symbols-outlined text-sm text-on-surface-variant/55">search</span>
        <input
          class="table-designer-sidebar__search-input"
          data-bind="data-table-search"
          aria-label="Search tables"
          placeholder="Search tables..."
          spellcheck="false"
          type="search"
          value="${escapeHtml(state.dataBrowser.tableSearchQuery ?? '')}"
        />
      </label>
    `;
}

function renderTableList(state) {
    const tables = state.dataBrowser.tables ?? [];
    const filteredTables = getFilteredTables(tables, state.dataBrowser.tableSearchQuery);
    const activeName = state.dataBrowser.selectedTable;

    if (state.dataBrowser.loading && !tables.length) {
        return `
      <div class="flex flex-1 items-center justify-center px-6">
        <div class="text-center text-on-surface-variant/40">
          <span class="material-symbols-outlined mb-3 text-4xl">progress_activity</span>
          <p class="font-mono text-[10px] uppercase tracking-[0.22em]">LOADING_TABLES</p>
        </div>
      </div>
    `;
    }

    if (!tables.length) {
        return `
      <div class="px-6 py-6 text-sm text-on-surface-variant/55">
        No tables found in the active SQLite database.
      </div>
    `;
    }

    if (!filteredTables.length) {
        return `
      <div class="px-6 py-6 text-sm text-on-surface-variant/55">
        No tables match the current search.
      </div>
    `;
    }

    return `
    <div class="subnavi-list custom-scrollbar">
      ${filteredTables
          .map(
              table => `
            <button
              class="table-designer-sidebar__item subnavi-item border px-4 py-3 text-left transition-colors ${
                  table.name === activeName
                      ? 'is-active border-primary-container/30 bg-surface-container-high'
                      : 'border-outline-variant/10 bg-surface-container-lowest hover:bg-surface-container-high'
              }"
              data-action="select-data-table"
              data-data-table-item
              data-data-table-name="${escapeHtml(table.name)}"
              type="button"
            >
              <div class="flex min-w-0 items-center gap-2">
                <div class="table-designer-sidebar__item-name min-w-0 flex-1 ${
                    table.name === activeName ? 'is-active' : ''
                }" data-data-table-name-label>
                  ${escapeHtml(table.name)}
                </div>
                ${renderVirtualTableBadge(table)}
              </div>
              <div class="mt-1 truncate text-[10px] uppercase tracking-[0.16em] text-on-surface-variant/45">
                ${escapeHtml(formatNumber(table.columnCount ?? 0))} column${
                    Number(table.columnCount ?? 0) === 1 ? '' : 's'
                }
              </div>
            </button>
          `,
          )
          .join('')}
    </div>
  `;
}

const browseDestinations = [
    {
        icon: 'account_tree',
        key: 'structure',
        label: 'Structure',
        target: tableName => `/structure/${encodeURIComponent(tableName)}`,
    },
    {
        icon: 'table_chart',
        key: 'table-designer',
        label: 'Table Designer',
        target: tableName => `/table-designer/${encodeURIComponent(tableName)}`,
    },
    {
        icon: 'troubleshoot',
        key: 'table-advisor',
        label: 'Table Advisor',
        target: tableName => `/table-advisor/${encodeURIComponent(tableName)}`,
    },
    { key: 'sql-editor' },
];

function renderBrowseActions(state, table) {
    const generateDisabled = !table || table.isShadow;
    const { tableLoading, exportLoading, selectedTable } = state.dataBrowser;
    const exportDisabled = !table || tableLoading || exportLoading || table.name !== selectedTable;
    const duplicateDisabled = exportDisabled || state.editor?.executing || state.connections?.resolvingTransaction;
    const duplicateLabel = exportLoading && !state.modal ? 'Duplicating…' : 'Duplicate table…';
    if (state.dataBrowser.compact) {
        return renderDropdownButton({
            label: 'More',
            title: 'Table actions',
            items: [
                { action: 'refresh-view', icon: 'refresh', label: 'Reload Data' },
                { action: 'open-data-export-modal', icon: 'download', label: 'Export', disabled: exportDisabled },
                { action: 'duplicate-data-table', icon: 'content_copy', label: duplicateLabel, disabled: duplicateDisabled },
                { action: 'open-generate-data-modal', icon: 'auto_awesome', label: 'Generate', disabled: generateDisabled },
                ...buildWorkspaceOpenItems({ tableName: table?.name, destinations: browseDestinations }),
            ],
        });
    }

    const generateTitle = !table
        ? 'Select a table before generating rows'
        : table.isShadow
          ? 'Shadow tables are read-only in Tables'
          : 'Generate synthetic test rows for this table';

    return `
      <div class="browse-table-actions flex flex-wrap items-center justify-end gap-2">
        <button
          class="standard-button"
          data-action="open-generate-data-modal"
          title="${escapeHtml(generateTitle)}"
          type="button"
          ${generateDisabled ? 'disabled aria-disabled="true"' : ''}
        >
          <span class="material-symbols-outlined text-sm">auto_awesome</span>
          Generate
        </button>
        ${
            table
                ? renderWorkspaceOpenDropdown({ tableName: table.name, destinations: browseDestinations })
                : ''
        }
        ${
            table
                ? `<button class="standard-button" data-action="open-data-export-modal" type="button"
                           ${exportDisabled ? 'disabled' : ''}>
                    <span class="material-symbols-outlined text-sm" aria-hidden="true">download</span>
                    Export
                  </button>
                  <button class="standard-button" data-action="duplicate-data-table" type="button"
                          ${duplicateDisabled ? 'disabled' : ''}>
                    <span class="material-symbols-outlined text-sm" aria-hidden="true">content_copy</span>
                    ${duplicateLabel}
                  </button>`
                : ''
        }
        <button class="standard-button" data-action="refresh-view" type="button">Reload Data</button>
      </div>
    `;
}

function renderSheetRowActions(state) {
    const browser = state.dataBrowser;
    if (!browser.table) return '';
    const { identity, busy, busyReason, insertDisabled, insertReason } = sheetRowActions(state);
    return `
      <div class="sheet-row-actions">
        <button class="standard-button" data-action="insert-data-sheet-row" type="button"
                ${insertDisabled ? 'disabled' : ''}
                ${insertReason ? `aria-describedby="sheet-insert-reason" title="${escapeHtml(insertReason)}"` : ''}>
          <span class="material-symbols-outlined" aria-hidden="true">add</span>
          ${browser.sheetInsertingRow ? 'Adding row…' : 'Add row'}
        </button>
        ${identity ? `
          <button class="standard-button" data-action="show-new-sheet-row" type="button"
                  aria-controls="app-panel" aria-expanded="${Boolean(browser.selectedRow)}"
                  ${busy ? `disabled title="${escapeHtml(busyReason)}"` : ''}>
            ${browser.sheetOpeningRow ? 'Opening…' : 'Show new row'}
          </button>` : ''}
      </div>
    `;
}

function renderSheetStatus(state) {
    const { busyReason, insertReason } = sheetRowActions(state);
    const count = state.dataBrowser.table.columns.length;
    return `
      <footer class="sheet-context" role="status" aria-atomic="true">
        <span data-sheet-cell-status></span>
        <span class="sheet-context-default">
          ${insertReason
              ? `${busyReason ? '' : 'Add row · '}<span id="sheet-insert-reason">${escapeHtml(insertReason)}</span>`
              : `${formatNumber(count)} ${count === 1 ? 'column' : 'columns'}`}
        </span>
      </footer>`;
}

function renderWorkspaceHeader(state) {
    const table = state.dataBrowser.table;
    const tablesVisible = state.dataBrowser.tablesVisible !== false;
    const mode = state.dataBrowser.mode === 'sheets' ? 'sheets' : 'browse';
    const scope = renderTableScope(table, {
        busy: Boolean(state.dataBrowser.tableLoading || state.dataBrowser.savingCell ||
            state.dataBrowser.sheetOpeningRow || (mode === 'sheets' && state.dataBrowser.selectedRow) ||
            state.dataBrowser.sheetInsertingRow || state.dataBrowser.sheetSchemaChanging),
    });

    if (state.dataBrowser.compact) {
        const filterVisible = Boolean(state.dataBrowser.filterVisible);
        return `
          <header class="compact-data-header">
            <div class="compact-data-actions">
              <button class="standard-button" data-action="toggle-data-tables" type="button" aria-expanded="${tablesVisible}">
                <span class="material-symbols-outlined" aria-hidden="true">table_rows</span>Tables
              </button>
              ${mode === 'browse' ? `
                <button class="standard-button panel-toggle-button ${filterVisible || table?.filter ? 'is-active' : ''}"
                        data-action="toggle-data-filter" aria-expanded="${filterVisible}" type="button"
                        ${table?.columns?.length ? '' : 'disabled'}>
                  <span class="material-symbols-outlined" aria-hidden="true">filter_alt</span>Filter
                </button>
                ${renderBrowseActions(state, table)}
              ` : renderSheetRowActions(state)}
            </div>
            ${scope}
          </header>
        `;
    }

    return `
    <header class="workspace-header">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div class="flex items-center gap-3">
          ${
              table
                  ? `<button
                    class="standard-button panel-toggle-button ${tablesVisible ? '' : 'is-active'}"
                    aria-pressed="${tablesVisible ? 'false' : 'true'}"
                    data-action="toggle-data-tables"
                    type="button"
                  >
                    ${
                        tablesVisible
                            ? '<span class="material-symbols-outlined text-sm">visibility_off</span> Hide Tables'
                            : '<span class="material-symbols-outlined text-sm">visibility</span> Show Tables'
                    }
                  </button>
                  `
                  : ''
          }
        </div>
        ${scope}
        ${mode === 'browse' ? renderBrowseActions(state, table) : renderSheetRowActions(state)}
      </div>
    </header>
  `;
}

function renderWorkspaceError(state) {
    if (!state.dataBrowser.error) {
        return '';
    }

    return `
    <div class="border-b border-error/20 bg-error-container/10 px-6 py-4 text-sm text-on-surface">
      <div class="font-body text-xs font-bold uppercase tracking-[0.18em] text-error">
        ${escapeHtml(state.dataBrowser.error.code)}
      </div>
      <div class="mt-2">${escapeHtml(state.dataBrowser.error.message)}</div>
    </div>
  `;
}

function getCellWidthClass(columnName) {
    const normalized = String(columnName ?? '').toLowerCase();

    if (/(path|url|hash|sql|query|content|description|message|title|name)/.test(normalized)) {
        return 'max-w-[18rem]';
    }

    if (/(date|time|modified|created|updated|timestamp)/.test(normalized)) {
        return 'max-w-[11rem]';
    }

    if (/(id|uuid|token|key)/.test(normalized)) {
        return 'max-w-[10rem]';
    }

    return 'max-w-[12rem]';
}

function getSortIcon(columnName, sortColumn, sortDirection) {
    if (columnName !== sortColumn) {
        return 'unfold_more';
    }

    return sortDirection === 'desc' ? 'south' : 'north';
}

function columnKey(name) {
    // SQLite folds ASCII case in identifiers but keeps spaces in quoted names.
    return name.replace(/[A-Z]/g, letter => letter.toLowerCase());
}

function displayIdentifier(name) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

function getSheetReferences(foreignKeys) {
    const references = new Map();
    for (const { referencedTable, mappings } of foreignKeys) {
        const tableName = displayIdentifier(referencedTable);
        for (const mapping of mappings ?? []) {
            if (mapping.from == null) continue;
            const key = columnKey(mapping.from);
            const target = mapping.to ?? mapping.resolvedTo;
            if (!references.has(key)) references.set(key, new Set());
            references.get(key).add(target == null ? `${tableName} (primary key)` : `${tableName}.${displayIdentifier(target)}`);
        }
    }
    return references;
}

function renderSheetColumnIndicators(lock, targets) {
    const icons = [];
    if (targets?.size) {
        const label = escapeHtml(`Foreign key → ${[...targets].join(', ')}`);
        icons.push(`<span class="material-symbols-outlined shrink-0 text-sm leading-none text-primary-container"
            data-sheet-column-link role="img" aria-label="${label}" title="${label}">link</span>`);
    }
    if (lock) {
        const label = escapeHtml(lock.reason);
        icons.push(`<span class="material-symbols-outlined shrink-0 text-sm leading-none opacity-60"
            data-sheet-column-lock="${lock.kind}" role="img" aria-label="${label}" title="${label}">lock</span>`);
    }
    return icons.join('');
}

function renderSortableHeader(columnName, sortColumn, sortDirection, action) {
    const isActive = columnName === sortColumn;

    return `
    <button
      class="flex w-full items-center justify-between gap-2 text-left transition-colors ${
          isActive ? 'text-primary-container' : 'text-on-surface-variant hover:text-primary-container'
      }"
      data-action="${action}"
      data-column-name="${escapeHtml(columnName)}"
      type="button"
    >
      <span class="flex min-w-0 items-center gap-2">
        <span class="truncate">${escapeHtml(columnName)}</span>
      </span>
      <span class="material-symbols-outlined text-sm leading-none" aria-hidden="true">${getSortIcon(
          columnName,
          sortColumn,
          sortDirection,
      )}</span>
    </button>
  `;
}

function renderSheetColumnHeader(columnName, sortColumn, sortDirection, indicators, { schemaReason, busyReason }) {
    const isActive = columnName === sortColumn;
    const nextSortLabel = isActive && sortDirection === 'asc' ? 'Sort descending' : 'Sort ascending';
    const disabledAttribute = schemaReason ? `disabled aria-disabled="true" title="${escapeHtml(schemaReason)}"` : '';
    const itemClass = 'query-result-column-menu__item';

    return `
      <div class="data-sheet-column-header flex min-w-0 items-center gap-1" data-column-name="${escapeHtml(columnName)}">
        <span class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          <span class="max-w-full truncate" title="${escapeHtml(columnName)}">${escapeHtml(columnName)}</span>
          ${indicators}
          ${
              isActive
                  ? `<span class="material-symbols-outlined shrink-0 text-sm leading-none" aria-hidden="true">${getSortIcon(columnName, sortColumn, sortDirection)}</span>`
                  : ''
          }
        </span>
        <details class="query-result-column-menu" data-data-sheet-column-menu>
          <summary class="query-result-column-menu__toggle" aria-label="Column actions for ${escapeHtml(columnName)}" title="Column actions"
                   ${schemaReason ? `aria-description="${escapeHtml(schemaReason)}"` : ''}>
            <span class="material-symbols-outlined text-base leading-none">more_vert</span>
          </summary>
          <div class="query-result-column-menu__panel" role="menu">
            <button class="${itemClass}" data-action="sort-data-column" data-column-name="${escapeHtml(columnName)}" type="button" ${busyReason ? `disabled title="${escapeHtml(busyReason)}"` : ''}>
              <span class="material-symbols-outlined text-sm">${isActive && sortDirection === 'asc' ? 'south' : 'north'}</span>${nextSortLabel}
            </button>
            <button class="${itemClass}" data-action="insert-data-sheet-column-left" data-column-name="${escapeHtml(columnName)}" type="button" ${disabledAttribute}>
              <span class="material-symbols-outlined text-sm">view_column_2</span>Insert column left
            </button>
            <button class="${itemClass}" data-action="insert-data-sheet-column-right" data-column-name="${escapeHtml(columnName)}" type="button" ${disabledAttribute}>
              <span class="material-symbols-outlined text-sm">view_column_2</span>Insert column right
            </button>
            <button class="${itemClass}" data-action="open-rename-data-sheet-column-modal" data-column-name="${escapeHtml(columnName)}" type="button" ${disabledAttribute}>
              <span class="material-symbols-outlined text-sm">edit</span>Rename column
            </button>
            <button class="${itemClass} data-sheet-column-menu__danger" data-action="open-delete-data-sheet-column-modal" data-column-name="${escapeHtml(columnName)}" type="button" ${disabledAttribute}>
              <span class="material-symbols-outlined text-sm">delete</span>Delete column
            </button>
          </div>
        </details>
        <span class="data-sheet-column-resizer" data-data-sheet-column-resizer data-column-name="${escapeHtml(columnName)}" role="separator" aria-label="Resize ${escapeHtml(columnName)} column" aria-orientation="vertical"></span>
      </div>
    `;
}

function getActiveFilterColumn(table, state) {
    const availableColumns = table?.columns ?? [];

    return availableColumns.includes(state.dataBrowser.searchColumn)
        ? state.dataBrowser.searchColumn
        : (availableColumns[0] ?? '');
}

function isTextFilterColumn(table, columnName) {
    const column = (table?.columnMeta ?? []).find(item => item.name === columnName);

    return String(column?.affinity ?? '').toUpperCase() === 'TEXT';
}

function getFilterOperatorLabel(operator, textColumn) {
    if (textColumn && operator === '=') {
        return 'contains';
    }

    if (textColumn && operator === 'equals') {
        return 'equals';
    }

    if (textColumn && operator === '!=') {
        return 'not contains';
    }

    return operator;
}

function renderTableFilterBar(table, state, activeColumn) {
    const columns = table?.columns ?? [];

    if (!columns.length || (state.dataBrowser.compact && !state.dataBrowser.filterVisible)) {
        return '';
    }

    const columnOptions = columns
        .map(columnName =>
            [
                '<option value="',
                escapeHtml(columnName),
                '" ',
                columnName === activeColumn ? 'selected' : '',
                '>',
                escapeHtml(columnName),
                '</option>',
            ].join(''),
        )
        .join('');
    const activeColumnIsText = isTextFilterColumn(table, activeColumn);
    const operators = activeColumnIsText ? ['=', 'equals', '!=', '<', '>', '<=', '>='] : ['=', '!=', '<', '>', '<=', '>='];
    const activeOperator = operators.includes(state.dataBrowser.filterOperator) ? state.dataBrowser.filterOperator : '=';
    const operatorOptions = operators
        .map(operator =>
            [
                '<option value="',
                escapeHtml(operator),
                '" ',
                operator === activeOperator ? 'selected' : '',
                '>',
                escapeHtml(getFilterOperatorLabel(operator, activeColumnIsText)),
                '</option>',
            ].join(''),
        )
        .join('');
    const filterValue = String(state.dataBrowser.searchQuery ?? '');

    return [
        '<div class="data-filter-bar flex flex-wrap items-center gap-3 border-b border-outline-variant/10 bg-surface-container-low px-6 py-4">',
        '<span class="material-symbols-outlined text-base text-on-surface-variant/55" aria-hidden="true">filter_alt</span>',
        '<select class="control-select min-w-[14rem] border border-outline-variant/20 bg-surface-container-lowest font-mono text-xs tracking-[0.04em] text-on-surface outline-none" data-bind="data-search-column" aria-label="Filter column">',
        columnOptions,
        '</select>',
        '<select class="control-select min-w-[7rem] border border-outline-variant/20 bg-surface-container-lowest font-mono text-xs tracking-[0.04em] text-on-surface outline-none" data-bind="data-filter-operator" aria-label="Filter operator">',
        operatorOptions,
        '</select>',
        '<label class="control-shell flex min-w-[18rem] flex-1 items-center gap-3 border border-outline-variant/20 bg-surface-container-lowest px-3">',
        '<input class="control-input control-input--ghost min-w-0 flex-1 text-sm text-on-surface outline-none placeholder:text-on-surface-variant/40" data-bind="data-search-query" aria-label="Filter value" placeholder="Value..." type="search" value="',
        escapeHtml(filterValue),
        '" /></label>',
        '</div>',
    ].join('');
}

function describePageRows(table, compact) {
    const offset = table.offset ?? 0;
    const length = table.rows?.length ?? 0;
    if (!length) return 'No rows on this page';
    const range = `${formatNumber(offset + 1)}-${formatNumber(offset + length)}`;
    if (table.rowCount == null) return `Rows ${range}`;
    const total = formatNumber(table.rowCount);
    if (compact) return `${range} of ${total}`;
    return `showing ${range} of ${total}${table.filter ? ' filtered' : ''} rows`;
}

export function browsePagination(browser) {
    const { table, compact } = browser;
    const page = table.page ?? browser.page ?? 1;
    const pageCount = table.pageCount ?? (table.rowCount == null ? null : Math.max(1, Math.ceil(table.rowCount / (table.limit ?? 50))));
    const pageText = pageCount == null ? `page ${formatNumber(page)}`
        : `${compact ? '' : 'page '}${formatNumber(page)} / ${formatNumber(pageCount)}`;
    const columns = compact ? '' : ` // columns ${formatNumber(table.columns?.length ?? 0)}`;
    return {
        page, pageText, rowsText: describePageRows(table, compact) + columns,
        hasNext: pageCount == null ? table.hasMore === true : page < pageCount,
    };
}

export function dataGridDefinition(state) {
    const table = state.dataBrowser.table;
    const sheetsMode = state.dataBrowser.mode === 'sheets';
    const sheetActions = sheetsMode && sheetRowActions(state);
    const virtual = sheetsMode && table.rowCount > SHEET_BATCH_SIZE;
    // The requested order may still be loading. Describe the rows currently on screen.
    const sortColumn = table.sort?.column;
    const sortDirection = table.sort?.direction;
    const tableMeta = {
        columns: table.columnMeta ?? [],
        foreignKeys: table.foreignKeys ?? [],
    };
    const sheetReferences = sheetsMode ? getSheetReferences(tableMeta.foreignKeys) : null;
    const dataColumns = (table.columns ?? []).map(columnName => {
        const sheetColumnWidth = state.dataBrowser.sheetColumnWidths?.[columnName] ?? 192;

        return {
        colAttrs: sheetsMode ? `data-data-sheet-col="${escapeHtml(columnName)}"` : '',
        colStyle: sheetsMode ? `width:${sheetColumnWidth}px` : '',
        headerClassName:
            `border-b border-primary-container/20 px-4 py-3 text-[10px] font-bold tracking-[0.08em] text-primary-container ${sheetsMode ? 'relative' : ''}`,
        headerAttrs: [
            'scope="col"',
            sheetsMode ? `data-data-sheet-header data-column-name="${escapeHtml(columnName)}"` : '',
            columnName === sortColumn ? `aria-sort="${sortDirection === 'desc' ? 'descending' : 'ascending'}"` : '',
        ].filter(Boolean).join(' '),
        renderHeader: () => sheetsMode
            ? renderSheetColumnHeader(
                  columnName,
                  sortColumn,
                  sortDirection,
                  renderSheetColumnIndicators(getDataColumnLock(state, columnName), sheetReferences.get(columnKey(columnName))),
                  sheetActions,
              )
            : renderSortableHeader(columnName, sortColumn, sortDirection, 'sort-data-column'),
        cellClassName: `px-4 py-2 align-top text-[11px] text-on-surface ${sheetsMode ? 'relative data-sheet-cell' : ''}`,
        getCellAttrs: (row, index) => sheetsMode
            ? renderEditableDataCell(state, row, index, columnName).attrs : '',
        render: (row, index) => {
            if (sheetsMode) {
                return renderEditableDataCell(state, row, index, columnName).markup;
            }
            const rawValue = row[columnName];
            const badge = renderDataValueBadge(rawValue);
            if (badge) return badge;
            const email = detectEmailValue(rawValue);
            const filePath = detectFilePathValue(rawValue, columnName, tableMeta);
            const value = formatCellValue(rawValue);
            const widthClass = getCellWidthClass(columnName);

            if (email) {
                return `
                  <span
                    class="inline-flex ${widthClass} items-center gap-2 overflow-hidden whitespace-nowrap text-on-surface"
                    title="${escapeHtml(email.value)}"
                  >
                    <span class="material-symbols-outlined text-sm text-primary-container/75">alternate_email</span>
                    <span class="min-w-0 overflow-hidden text-ellipsis">${escapeHtml(
                        truncateMiddle(email.value, 48),
                    )}</span>
                  </span>
                `;
            }

            if (filePath) {
                return `
                  <span
                    class="inline-flex ${widthClass} items-center gap-2 overflow-hidden whitespace-nowrap text-on-surface"
                    title="${escapeHtml(filePath.rawValue)}"
                  >
                    <span class="material-symbols-outlined text-sm text-on-surface-variant/55">folder</span>
                    <span class="min-w-0 overflow-hidden text-ellipsis">${escapeHtml(
                        compactPathForDisplay(filePath.rawValue, 48),
                    )}</span>
                  </span>
                `;
            }

            return `<span class="block ${widthClass} overflow-hidden text-ellipsis whitespace-nowrap text-on-surface" title="${escapeHtml(value)}">${escapeHtml(truncateMiddle(value, 48))}</span>`;
        },
        };
    });
    const numberWidth = virtual ? Math.max(44, 18 + formatNumber(table.rowCount).length * 8) : 44;
    const columns =
        sheetsMode
            ? [
                  {
                      key: '__sheetRowNumber',
                      label: '#',
                      colAttrs: 'data-data-sheet-row-number-col',
                      colStyle: `width:${numberWidth}px`,
                      headerClassName:
                          'data-sheet-row-number border-b border-r border-primary-container/20 px-3 py-3 text-center text-[10px] font-bold text-on-surface-variant/45',
                      cellClassName:
                          'data-sheet-row-number border-r border-outline-variant/15 px-3 py-2 text-center text-[10px] text-on-surface-variant/45',
                      render: (_row, index) => escapeHtml(formatNumber(index + 1)),
                  },
                  ...dataColumns,
              ]
            : dataColumns;
    const sheetTableWidth = sheetsMode
        ? numberWidth + (table.columns ?? []).reduce(
              (total, columnName) => total + Number(state.dataBrowser.sheetColumnWidths?.[columnName] ?? 192),
              0,
          )
        : 0;
    const selectedIndex = state.dataBrowser.selectedRowIndex;
    const tabStop = table.rows?.[selectedIndex] ? selectedIndex : 0;
    return {
        columns,
        rowOffset: sheetsMode ? table.offset ?? 0 : 0,
        rowCount: virtual ? table.rowCount + 1 : null,
        tableClass: `data-table data-browser-grid text-left font-mono text-xs ${sheetsMode ? 'data-sheet-grid' : 'min-w-full'}`,
        tableStyle: sheetsMode ? `width:${sheetTableWidth}px` : '',
        theadClass: 'bg-surface-container-highest',
        tbodyClass: 'divide-y divide-outline-variant/5',
        getRowClass: (_, rowIndex) => {
            return [
                'data-browser-row',
                rowIndex % 2 === 0 ? 'data-browser-row--even' : 'data-browser-row--odd',
                state.dataBrowser.selectedRowIndex === rowIndex ? 'is-selected' : '',
                sheetsMode || state.dataBrowser.tableLoading ? '' : 'cursor-pointer transition-colors',
            ]
                .filter(Boolean)
                .join(' ');
        },
        getRowAttrs: (_, rowIndex) => {
            if (virtual) return `data-sheet-row data-row-index="${rowIndex}" aria-rowindex="${rowIndex + 2}"`;
            if (sheetsMode) return '';
            if (state.dataBrowser.tableLoading) return 'aria-disabled="true"';
            return `data-action="select-data-row" data-row-index="${rowIndex}" tabindex="${rowIndex === tabStop ? 0 : -1}"
                    aria-describedby="browse-row-keys" aria-controls="app-panel"${rowIndex === selectedIndex ? ' aria-current="true"' : ''}`;
        },
    };
}

function renderTableSurface(state, deferSheetRows) {
    const table = state.dataBrowser.table;

    if (state.dataBrowser.tableLoading && !table) {
        return `
      <div class="flex flex-1 items-center justify-center">
        <div class="text-center text-on-surface-variant/40">
          <span class="material-symbols-outlined mb-3 text-4xl">progress_activity</span>
          <p class="font-mono text-[10px] uppercase tracking-[0.22em]">LOADING_TABLE_DATA</p>
        </div>
      </div>
    `;
    }

    if (!table) {
        return `
      <div class="flex flex-1 items-center justify-center px-8 text-center">
        <div>
          <div class="text-[10px] font-bold uppercase tracking-[0.2em] text-primary-container">
            Full Table
          </div>
          <p class="mt-3 text-sm text-on-surface-variant/55">
            Select a table to browse and edit its rows.
          </p>
        </div>
      </div>
    `;
    }

    const sheetsMode = state.dataBrowser.mode === 'sheets';
    const activeColumn = getActiveFilterColumn(table, state);
    const rowOffset = table.offset ?? 0;
    const { page, pageText, rowsText, hasNext } = browsePagination(state.dataBrowser);
    const pageSizes = Object.freeze([25, 50, 100, 250]);
    const hasActiveFilter = Boolean(table.filter);
    const grid = dataGridDefinition(state);
    const virtual = grid.rowCount != null;
    const deferred = virtual && deferSheetRows;
    const rows = table.rows ?? [];
    const gridMarkup = renderDataGrid({ ...grid, rows: deferred ? [] : virtual ? rows.slice(0, 24) : rows });
    const emptyMarkup = !table.rows?.length
        ? [
              '<div class="flex min-h-[180px] items-center justify-center border-t border-outline-variant/10">',
              '<p class="font-mono text-[10px] uppercase tracking-[0.22em] text-on-surface-variant/40">',
              !sheetsMode && rowOffset > 0 ? 'NO_ROWS_ON_THIS_PAGE'
                  : hasActiveFilter ? 'NO_ROWS_MATCH_FILTER' : 'TABLE_IS_EMPTY',
              '</p></div>',
          ].join('')
        : '';
    const compact = state.dataBrowser.compact;
    const currentPageSize = table.limit ?? state.dataBrowser.pageSize;
    const pageSizeControls = compact
        ? `<select class="control-select" data-bind="data-page-size" aria-label="Rows per page">
             ${pageSizes.map(size => `<option value="${size}" ${size === currentPageSize ? 'selected' : ''}>${size}</option>`).join('')}
           </select>`
        : pageSizes
        .map(pageSize =>
            [
                '<button class="standard-button ',
                pageSize === currentPageSize ? 'is-active' : '',
                '" data-action="set-data-page-size" data-page-size="',
                pageSize,
                '" type="button">',
                pageSize,
                '</button>',
            ].join(''),
        )
        .join('');
    const sheetsLoadState = deferred
        ? '<div data-sheet-status role="status" hidden><span>Loading rows…</span><button class="standard-button" type="button" hidden>Retry loading rows</button></div>'
        : sheetsMode && state.dataBrowser.sheetsLoadingMore
        ? '<div class="flex items-center justify-center gap-2 border-t border-outline-variant/10 px-6 py-4 font-mono text-[10px] uppercase tracking-[0.16em] text-on-surface-variant/55" data-sheets-loading-more><span class="material-symbols-outlined animate-spin text-sm">progress_activity</span>Loading rows</div>'
        : '';
    const paginationFooter = sheetsMode
        ? renderSheetStatus(state)
        : [
              '<footer class="data-pagination flex flex-wrap items-center justify-between gap-4 border-t border-outline-variant/10 bg-surface-container px-6 py-4">',
              '<div data-page-rows class="text-[10px] font-mono uppercase tracking-[0.16em] text-on-surface-variant/55">',
              escapeHtml(rowsText),
              '</div>',
              '<div class="data-pagination-controls flex flex-wrap items-center gap-4">',
              compact ? pageSizeControls : `
                <div class="flex items-center gap-2">
                  <span class="text-[10px] font-mono uppercase tracking-[0.16em] text-on-surface-variant/55">rows</span>
                  <div class="flex items-center gap-2">${pageSizeControls}</div>
                </div>`,
              '<div class="flex items-center gap-2">',
              '<button class="standard-button" data-action="set-data-page" data-page="',
              page - 1,
              '" type="button" ',
              state.dataBrowser.tableLoading || page <= 1 ? 'disabled' : '',
              '>Prev</button>',
              '<div class="data-page-number min-w-[7rem] text-center text-[10px] font-mono uppercase tracking-[0.16em] text-on-surface-variant/55">',
              escapeHtml(pageText),
              '</div>',
              '<button class="standard-button" data-action="set-data-page" data-page="',
              page + 1,
              '" type="button" ',
              !state.dataBrowser.tableLoading && hasNext ? '' : 'disabled',
              '>Next</button>',
              '</div></div></footer>',
          ].join('');

    return [
        '<div class="flex flex-1 min-h-0 flex-col bg-surface-container-lowest">',
        state.dataBrowser.mode === 'sheets' ? '' : renderTableFilterBar(table, state, activeColumn),
        '<div class="custom-scrollbar flex-1 overflow-auto" data-table-horizontal-scroll ',
        !sheetsMode && state.dataBrowser.tableLoading ? 'aria-busy="true" ' : '',
        sheetsMode ? 'data-sheets-infinite-scroll tabindex="-1" ' : '',
        virtual ? 'data-virtual-sheets ' : '',
        'data-table-scroll-key="data:',
        escapeHtml(table.name),
        '">',
        sheetsMode ? '' : '<span id="browse-row-keys" hidden>Use Up and Down to move between rows. Press Enter to open the Row Editor.</span>',
        gridMarkup,
        emptyMarkup,
        sheetsLoadState,
        '</div>',
        paginationFooter,
        '</div>',
    ].join('');
}

export function renderDataRowEditorPanel(state) {
    const sheet = state.dataBrowser.mode === 'sheets';
    if (sheet && (!state.dataBrowser.selectedRow || !sheetRowActions(state).identity)) return '';
    const table = state.dataBrowser.table;
    const rowIndex = state.dataBrowser.selectedRowIndex;
    const row = getSelectedRow(state);
    const isIndexedRow = typeof rowIndex === 'number';

    if (!table || !row) {
        return '';
    }

    const foreignKeyColumnNames = new Set(
        (table.foreignKeys ?? []).flatMap(foreignKey =>
            (foreignKey.mappings ?? []).map(mapping => String(mapping.from ?? '').trim()).filter(Boolean),
        ),
    );
    const getColumnTypeBadge = column =>
        String(column.declaredType || column.affinity || 'BLOB')
            .trim()
            .toUpperCase();
    const getColumnNumberInputMeta = column => {
        const affinity = String(column.affinity ?? '').toUpperCase();

        if (affinity === 'INTEGER') {
            return { inputType: 'number', numberStep: '1' };
        }

        if (affinity === 'NUMERIC') {
            return { inputType: 'number', numberStep: 'any' };
        }

        return {};
    };
    const getColumnBadges = column => {
        const badges = [{ label: getColumnTypeBadge(column), tone: 'type' }];

        if (column.primaryKeyPosition > 0) {
            badges.push({
                label: column.primaryKeyPosition > 1 ? `PK ${column.primaryKeyPosition}` : 'PK',
                tone: 'primary-key',
            });
        }

        if (foreignKeyColumnNames.has(column.name)) {
            badges.push({ label: 'FK', tone: 'foreign-key' });
        }

        return badges;
    };

    const identityColumns = table.identityStrategy?.type === 'primaryKey' ? (table.identityStrategy.columns ?? []) : [];
    const editableColumns = (table.columnMeta ?? []).filter(column => {
        if (!column.visible || column.generated) {
            return false;
        }

        if (identityColumns.includes(column.name)) {
            return false;
        }

        const value = row[column.name];
        if (isBlobPreview(value) || (value && typeof value === 'object')) {
            return false;
        }

        return true;
    });
    const readonlyColumns = (table.columnMeta ?? []).filter(column => {
        if (!column.visible) {
            return false;
        }

        if (identityColumns.includes(column.name) || column.generated) {
            return true;
        }

        const value = row[column.name];
        return isBlobPreview(value) || (value && typeof value === 'object');
    });

    return renderRowEditorPanel({
        title: table.name,
        sectionLabel: 'Row Editor',
        subtitle: sheet ? 'new row' : '',
        browseRecord: sheet ? null : describeRowIdentity(table, row),
        closeAction: 'clear-data-row-selection',
        formName: 'save-data-row',
        hiddenFields: isIndexedRow
            ? [{ name: 'rowIndex', value: String(rowIndex) }]
            : [{ name: 'rowIdentity', value: JSON.stringify(row.__identity ?? null) }],
        disabledMessage: state.connections.active?.readOnly
            ? 'The active database is opened read-only, so row editing is disabled.'
            : table.isShadow
              ? 'Shadow tables are read-only in Tables.'
            : table.notSafelyUpdatable
              ? 'This table has no stable identity column, so SQLite Hub cannot safely update rows.'
              : '',
        editableFields: editableColumns.map(column => {
            const value = row[column.name];

            return {
                name: column.name,
                label: column.name,
                badges: getColumnBadges(column),
                ...getColumnNumberInputMeta(column),
                allowedValues: column.allowedValues ?? [],
                notNull: Boolean(column.notNull),
                rawValue: value,
                value: value === null || value === undefined ? '' : String(value),
            };
        }),
        readonlyFields: readonlyColumns.map(column => ({
            name: column.name,
            label: {
                label: column.name,
                badges: getColumnBadges(column),
            },
            rawValue: row[column.name],
            value: formatCellValue(row[column.name]),
        })),
        tableMeta: {
            columns: table.columnMeta ?? [],
            foreignKeys: table.foreignKeys ?? [],
        },
        saveError: state.dataBrowser.saveError,
        deleting: state.dataBrowser.deleting,
        deleteAction: 'delete-data-row',
        deleteRowIndex: isIndexedRow ? rowIndex : null,
        deleteEnabled: Boolean(row.__identity) && !table.isShadow,
        reloadAction: sheet ? '' : 'reload-data-route',
        jsonActionsEnabled: true,
    });
}

function renderConnectionChoice(state) {
    const { connectionId, tableName, mode } = state.route.params;
    const { recent, loading, error } = state.connections;
    const target = recent.find(item => item.id === connectionId);
    const view = mode === 'sheets' ? 'Sheets' : 'Browse';
    const message = target
        ? `Switch to “${target.label || target.path}” to open “${tableName}” in ${view}.`
        : `The database linked to “${tableName}” is unavailable. Open it from Connections and retry the link.`;

    return {
        main: `
          <section class="view-surface h-full overflow-auto p-8">
            <div class="shell-section mx-auto max-w-xl space-y-4 p-6">
              <h1 class="font-body text-xl font-black text-primary-container">
                ${target ? 'Switch database?' : 'Database unavailable'}
              </h1>
              <p class="break-words text-sm">${escapeHtml(message)}</p>
              ${target?.path && target.label ? `<p class="break-all font-mono text-xs">${escapeHtml(target.path)}</p>` : ''}
              ${error ? `<p role="alert" class="text-sm text-error">${escapeHtml(error.message)}</p>` : ''}
              <div class="flex flex-wrap gap-3">
                ${target ? `<button class="signature-button" type="button" data-action="switch-data-connection"
                    ${loading ? 'disabled' : ''}>Switch Database</button>` : ''}
                <a class="standard-button" href="#/connections">Connections</a>
              </div>
            </div>
          </section>
        `,
        panel: '',
    };
}

export function renderDataView(state, { deferSheetRows = false } = {}) {
    if (dataConnectionMismatch(state.route, state.connections?.active)) return renderConnectionChoice(state);
    const tablesVisible = state.dataBrowser.tablesVisible !== false;
    const { compact } = state.dataBrowser;
    const chooserOpen = compact && tablesVisible;
    const gridLayout = compact ? 'data-view-grid--compact' : tablesVisible ? 'data-view-grid--with-subnavi' : '';

    return {
        main: `
      <section class="view-surface min-h-full bg-surface-container flex h-full min-h-0 flex-col overflow-hidden" data-data-view>
        <div class="data-view-grid ${gridLayout}" data-data-view-grid>
          ${chooserOpen ? '<div class="data-tables-backdrop" data-action="close-data-tables" aria-hidden="true"></div>' : ''}
          ${
              tablesVisible
                  ? `
                    <aside class="data-view__sidebar subnavi-panel" data-data-sidebar aria-label="Tables">
                      <div class="subnavi-header">
                        <div>
                          <div class="subnavi-header-title">Tables</div>
                          <div class="subnavi-header-details">
                            total ${escapeHtml(formatNumber(state.dataBrowser.tables.length))}
                          </div>
                          ${chooserOpen ? `
                            <button type="button" class="standard-button" data-action="close-data-tables" aria-label="Close tables">
                              <span class="material-symbols-outlined" aria-hidden="true">close</span>
                            </button>` : ''}
                        </div>
                      </div>
                      ${chooserOpen ? renderWorkspaceError(state) : ''}
                      ${renderDataTableSearch(state)}
                      ${renderTableList(state)}
                    </aside>
                  `
                  : ''
          }
          <section class="flex min-h-0 flex-col overflow-hidden" data-data-workspace ${chooserOpen ? 'inert' : ''}>
            ${renderWorkspaceHeader(state)}
            ${state.dataBrowser.mode !== 'sheets' && state.dataBrowser.table && state.connections?.transactionId ? `
              <p role="status" class="px-6 py-2 text-sm text-primary-container">
                Transaction open. Exports and table duplicates may include uncommitted changes.
              </p>` : ''}
            ${chooserOpen ? '' : renderWorkspaceError(state)}
            ${renderTableSurface(state, deferSheetRows)}
          </section>
        </div>
      </section>
    `,
        panel: renderDataRowEditorPanel(state),
    };
}
