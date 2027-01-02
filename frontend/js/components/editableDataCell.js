import { escapeHtml, formatCellValue, formatNumber, isBlobPreview, truncateMiddle } from '../utils/format.js';
import { renderDataValueBadge } from './badges.js';

const editHint = 'Enter saves changes. Tab saves changes and moves. Escape cancels.';

const columnLocks = {
    readOnly: { kind: 'read-only', reason: 'This database or table is read-only.' },
    shadow: { kind: 'shadow', reason: 'Shadow tables are read-only.' },
    unsafe: { kind: 'no-identity', reason: 'This row has no stable identity for safe updates.' },
    generated: { kind: 'generated', reason: 'Generated columns cannot be edited.' },
    hidden: { kind: 'metadata', reason: 'Column metadata does not allow editing.' },
    identity: { kind: 'primary-key', reason: 'Primary-key identity columns cannot be edited.' },
};

export function getDataColumnLock(state, columnName) {
    const table = state.dataBrowser.table;
    if (table?.isShadow) return columnLocks.shadow;
    if (state.connections?.active?.readOnly || table?.readOnly) return columnLocks.readOnly;
    if (table?.notSafelyUpdatable) return columnLocks.unsafe;
    const column = table?.columnMeta?.find(item => item.name === columnName);
    if (column?.generated) return columnLocks.generated;
    if (!column?.visible) return columnLocks.hidden;
    if (column.primaryKeyPosition > 0 || table.identityStrategy?.columns?.includes(columnName)) {
        return columnLocks.identity;
    }
    return null;
}

export function getDataCellReadonlyReason(state, row, columnName) {
    const lock = getDataColumnLock(state, columnName);
    if (lock) return lock.reason;
    if (!row?.__identity) return columnLocks.unsafe.reason;
    const value = row[columnName];
    if (isBlobPreview(value) || (value !== null && typeof value === 'object')) return 'BLOB values cannot be edited in Sheets.';
    return '';
}

export function isSameDataCell(cell, rowIndex, columnName) {
    return cell?.rowIndex === rowIndex && cell?.columnName === columnName;
}

export function isNullableDataColumn(table, columnName) {
    return table?.columnMeta?.some(column => column.name === columnName && column.notNull === false);
}

export function getAdjacentDataCell(state, cell, direction) {
    if (direction !== 1 && direction !== -1) return null;
    const table = state.dataBrowser.table;
    const columns = table?.columns ?? [];
    const rows = table?.rows ?? [];
    const offset = table?.offset ?? 0;
    const local = cell.rowIndex - offset;
    if (local < 0 || local >= rows.length) return null;
    const start = local * columns.length + columns.indexOf(cell.columnName);
    for (let index = start + direction; index >= 0 && index < rows.length * columns.length; index += direction) {
        const rowIndex = Math.floor(index / columns.length);
        const columnName = columns[index % columns.length];
        if (!getDataCellReadonlyReason(state, rows[rowIndex], columnName)) return { rowIndex: offset + rowIndex, columnName };
    }
    return null;
}

export function renderEditableDataCell(state, row, rowIndex, columnName) {
    const reason = getDataCellReadonlyReason(state, row, columnName);
    const editing = !reason && isSameDataCell(state.dataBrowser.editingCell, rowIndex, columnName);
    const attrs = `data-sheet-cell data-row-index="${rowIndex}" data-column-name="${escapeHtml(columnName)}"`;
    const cellAttrs = `${attrs} tabindex="0" ${reason ? 'aria-readonly="true"' : 'data-action="edit-data-cell"'} title="${escapeHtml(reason || `Click to edit. ${editHint} Untouched NULL values stay NULL.`)}"`;
    if (!editing) {
        const value = row[columnName];
        return {
            attrs: cellAttrs,
            markup: renderDataValueBadge(value) || `<span class="block overflow-hidden text-ellipsis whitespace-nowrap">${escapeHtml(truncateMiddle(formatCellValue(value), 48))}</span>`,
        };
    }

    const saving = isSameDataCell(state.dataBrowser.savingCell, rowIndex, columnName);
    const nullable = isNullableDataColumn(state.dataBrowser.table, columnName);
    const hint = nullable ? `${editHint} Alt+Enter sets SQL NULL.` : editHint;
    return {
        attrs: `${cellAttrs} data-sheet-editing`,
        markup: `<div class="data-sheet-editor">
          <input class="control-input min-w-0 border border-primary-container bg-surface-container-high text-[11px] text-on-surface outline-none ${saving ? 'opacity-60' : ''}"
            data-bind="data-sheet-value" aria-label="${escapeHtml(columnName)}, row ${rowIndex + 1}" aria-busy="${saving}"
            title="${saving ? 'Saving…' : hint}"
            type="text" autocomplete="off" spellcheck="false" value="${escapeHtml(state.dataBrowser.editingCell.value)}" ${saving ? 'readonly' : ''} />
          ${nullable ? `<button class="standard-button" type="button" data-action="set-data-cell-null"
            title="Set SQL NULL (Alt+Enter)" aria-keyshortcuts="Alt+Enter" ${saving ? 'disabled' : ''}>Set NULL</button>` : ''}
        </div>`,
    };
}

// Called by the application's single delegated keyboard listener, before global Escape handling.
export async function handleDataCellKeydown(event, { commit, cancel, focus }) {
    if (event.isComposing || !['Enter', 'Escape', 'Tab'].includes(event.key)) return false;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') cancel();
    else if (event.key === 'Enter' && event.altKey) {
        if (event.repeat || event.ctrlKey || event.metaKey || event.shiftKey ||
            !event.target.closest('.data-sheet-editor')?.querySelector('[data-action="set-data-cell-null"]:enabled')) return true;
        await commit(0, { setNull: true });
    } else await commit(event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : 0);
    focus();
    return true;
}

export function focusDataCellEditor(root) {
    const input = root.querySelector('[data-bind="data-sheet-value"]');
    if (input) {
        input.focus({ preventScroll: true });
        input.select();
    }
}

// Focus follows the mounted cells, including virtual rows. Never read or save a draft here.
export function syncSheetFocus(target) {
    const cell = target.closest('[data-sheet-cell], [data-data-sheet-header]');
    if (!cell) return;
    const workspace = cell.closest('[data-data-workspace]');
    const status = workspace.querySelector('[data-sheet-cell-status]');
    const { columnName, rowIndex } = cell.dataset;
    const heading = rowIndex == null;
    const location = document.createElement('code');
    location.textContent = heading ? columnName : `Row ${formatNumber(Number(rowIndex) + 1)} · ${columnName}`;
    const reason = heading
        ? cell.querySelector('summary')?.getAttribute('aria-description') || cell.querySelector('[data-sheet-column-lock]')?.title
        : cell.getAttribute('aria-readonly') ? cell.title : '';
    const hint = heading ? 'Column actions' : cell.hasAttribute('data-sheet-editing') ? 'Editing' : 'Enter to edit';
    status.replaceChildren(location, ` ${reason || hint}`);

    // Don't move a pointer target between pointerdown and click.
    if (heading || !target.matches(':focus-visible')) return;
    // Tab can move an editor past the viewport or behind the sticky row numbers.
    const scroll = cell.closest('[data-sheets-infinite-scroll]');
    const bounds = scroll.getBoundingClientRect();
    const rect = cell.getBoundingClientRect();
    const left = bounds.left + cell.parentElement.firstElementChild.offsetWidth;
    const right = bounds.left + scroll.clientWidth;
    if (rect.left < left || rect.width > right - left) scroll.scrollLeft += rect.left - left;
    else if (rect.right > right) scroll.scrollLeft += rect.right - right;
    const top = cell.closest('table').tHead.getBoundingClientRect().height + bounds.top;
    const bottom = bounds.top + scroll.clientHeight;
    if (rect.top < top) scroll.scrollTop -= Math.ceil(top - rect.top);
    else if (rect.bottom > bottom) scroll.scrollTop += Math.ceil(rect.bottom - bottom);
}

export function positionColumnMenu(menu) {
    const panel = menu.querySelector('[role="menu"]');
    const scroll = menu.closest('[data-sheets-infinite-scroll], [data-chart-rows]');
    const bounds = scroll.getBoundingClientRect();
    const end = menu.getBoundingClientRect().right - bounds.left;
    const available = bounds.top + scroll.clientHeight - panel.getBoundingClientRect().top;
    panel.style.maxHeight = `${Math.max(0, available)}px`;
    panel.style.maxWidth = `${scroll.clientWidth}px`;
    const right = Math.max(panel.offsetWidth, Math.min(end, scroll.clientWidth));
    panel.style.right = `${end - right}px`;
    // A disabled menu item is skipped by Tab. Keep its reason reachable in short windows.
    const reason = panel.querySelector('.data-sheet-column-menu__reason');
    if (reason) reason.tabIndex = panel.scrollHeight > panel.clientHeight ? 0 : -1;
}

// Keep the existing grid and scroll container mounted when only cell content changed.
export function patchDataGridCells(currentWorkspace, nextWorkspace) {
    const stripRows = markup => markup
        .replace(/(<tbody\b[^>]*>)[\s\S]*?<\/tbody>/, '$1</tbody>')
        .replace(/(<span data-sheet-cell-status[^>]*>)[\s\S]*?<\/span>/, '$1</span>');
    if (stripRows(currentWorkspace.innerHTML) !== stripRows(nextWorkspace.innerHTML)) return false;
    const currentCells = currentWorkspace.querySelectorAll('[data-sheet-cell]');
    const nextCells = nextWorkspace.querySelectorAll('[data-sheet-cell]');
    if (!currentCells.length || currentCells.length !== nextCells.length) return false;
    currentCells.forEach((cell, index) => {
        if (cell.outerHTML !== nextCells[index].outerHTML) cell.replaceWith(nextCells[index]);
    });
    return true;
}
