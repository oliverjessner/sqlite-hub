import { escapeHtml, formatNumber } from '../utils/format.js';

function rowLabel(count) {
    return `${formatNumber(count)} ${count === 1 ? 'row' : 'rows'}`;
}

function describeRows({ filter, rowCount, totalRowCount }) {
    if (!filter) {
        const count = totalRowCount === undefined ? rowCount : totalRowCount;
        return count == null ? 'All rows' : rowLabel(count);
    }
    if (rowCount == null) return 'Matching rows';
    if (totalRowCount == null) return `${formatNumber(rowCount)} matching ${rowCount === 1 ? 'row' : 'rows'}`;
    return `${formatNumber(rowCount)} of ${rowLabel(totalRowCount)}`;
}

function describeFilter(filter) {
    const operator = filter.matchMode === 'contains' ? 'contains'
        : filter.matchMode === 'notContains' ? 'not contains' : filter.operator;
    return `${filter.column} ${operator} ${filter.value}`;
}

export function describeTableCount(table) {
    const countState = table.countsPending ? 'pending' : table.countsFailed ? 'failed' : 'ready';
    const countLabel = countState === 'pending' ? 'Counting rows…'
        : countState === 'failed' ? 'Row count unavailable' : describeRows(table);
    return { countState, countLabel };
}

export function dataExportLabel(table) {
    const count = table?.filter ? table.rowCount : table?.totalRowCount ?? table?.rowCount;
    if (count == null || table.countsPending || table.countsFailed) {
        return table?.filter ? 'Export matching rows' : 'Export all rows';
    }
    return table.filter
        ? `Export ${formatNumber(count)} matching ${count === 1 ? 'row' : 'rows'}`
        : `Export ${rowLabel(count)}`;
}

// Use the selection that produced the rows. The controls can already hold a newer request.
export function renderTableScope(table, { forExport = false, busy = false } = {}) {
    if (!table) return '';
    const filter = table.filter && describeFilter(table.filter);
    const sort = table.sort?.column
        ? `${table.sort.column} ${table.sort.direction === 'desc' ? 'descending' : 'ascending'}`
        : '';
    const name = escapeHtml(table.name);
    const { countState, countLabel } = describeTableCount(table);

    return `
      <div class="table-scope flex flex-wrap items-center gap-3 text-xs text-on-surface-variant"
           ${forExport ? 'data-data-export-scope' : 'data-table-scope'}>
        <strong class="max-w-full truncate font-mono text-on-surface" title="${name}">${name}</strong>
        <span class="font-mono" aria-live="polite" data-row-count-state="${countState}">${countLabel}</span>
        ${forExport && table.columns ? `<span>${formatNumber(table.columns.length)} ${table.columns.length === 1 ? 'column' : 'columns'}</span>` : ''}
        ${filter ? `
          <div class="flex min-w-0 max-w-full items-center gap-2 text-primary-container">
            <span class="material-symbols-outlined text-base" aria-hidden="true">filter_alt</span>
            <span class="truncate font-mono" title="${escapeHtml(filter)}">${escapeHtml(filter)}</span>
            ${forExport ? '' : `
              <button class="standard-button shrink-0" type="button" data-action="clear-data-filter"
                      aria-label="Clear filter" title="Clear filter" ${busy ? 'disabled' : ''}>
                <span class="material-symbols-outlined" aria-hidden="true">close</span>
              </button>`}
          </div>` : ''}
        ${sort ? `
          <span class="flex min-w-0 max-w-full items-center gap-2" title="${escapeHtml(sort)}">
            <span class="material-symbols-outlined text-base" aria-hidden="true">sort</span>
            <span class="truncate font-mono">${escapeHtml(sort)}</span>
          </span>` : ''}
      </div>
    `;
}
