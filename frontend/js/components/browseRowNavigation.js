const rowSelector = 'tr[data-action="select-data-row"]';
const sortSelector = 'button[data-action="sort-data-column"]';

// Keep navigation local to the rendered page, without cloning the store on every arrow key.
export function handleBrowseRowKeydown(event, openRow) {
    const row = event.target;
    // Holding Enter after opening the panel must not activate its newly focused close button.
    if (event.key === 'Enter' && event.repeat &&
        row?.matches?.('[data-action="clear-data-row-selection"], [data-action="clear-editor-row-selection"]')) {
        event.preventDefault();
        return true;
    }
    if (!row?.matches?.(rowSelector) || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;

    if (event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) openRow(row);
        return true;
    }

    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
    event.preventDefault();
    const next = event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
    if (next?.matches(rowSelector)) next.focus({ preventScroll: true });
    return true;
}

export function syncBrowseRowFocus(row) {
    if (!row?.matches?.(rowSelector)) return;
    if (row.tabIndex !== 0) {
        const previous = row.parentElement.querySelector('tr[tabindex="0"]');
        if (previous) previous.tabIndex = -1;
        row.tabIndex = 0;
    }
    if (!row.matches(':focus-visible')) return;

    // Scroll vertically only. A wide row may extend well past the visible columns.
    const viewport = row.closest('[data-table-horizontal-scroll]');
    const viewportTop = viewport.getBoundingClientRect().top;
    const top = viewport.querySelector('thead th')?.getBoundingClientRect().bottom ?? viewportTop;
    const bottom = viewportTop + viewport.clientHeight;
    const bounds = row.getBoundingClientRect();
    if (bounds.top < top) viewport.scrollTop -= Math.ceil(top - bounds.top);
    else if (bounds.bottom > bottom) viewport.scrollTop += Math.ceil(bounds.bottom - bottom);
}

export function browsePageKey(state) {
    const { table, mode } = state.dataBrowser;
    if (state.route.name !== 'data' || mode !== 'browse' || !table) return null;
    return JSON.stringify([state.connections.active?.id, table.name, table.offset, table.limit, table.filter, table.sort]);
}

export function restoreBrowseFocus(view, previous, samePage) {
    if (!previous || previous.isConnected) return;
    if (previous.matches(sortSelector)) {
        const column = CSS.escape(previous.dataset.columnName);
        view.querySelector(`${sortSelector}[data-column-name="${column}"]`)?.focus({ preventScroll: true });
    } else if (samePage && previous.matches(rowSelector)) {
        const index = CSS.escape(previous.dataset.rowIndex);
        view.querySelector(`${rowSelector}[data-row-index="${index}"]`)?.focus({ preventScroll: true });
    }
}
