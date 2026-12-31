export const SHEET_BATCH_SIZE = 100;
export const SHEET_CACHE_SIZE = 5 * SHEET_BATCH_SIZE;

function sheetBusyReason(browser) {
    if (!browser.table || browser.selectedTable !== browser.table.name || browser.loading || browser.tableLoading) {
        return 'Loading the table…';
    }
    if (browser.savingCell) return 'Saving the cell…';
    if (browser.sheetInsertingRow) return 'Adding a row…';
    if (browser.sheetOpeningRow) return 'Opening the new row…';
    if (browser.sheetSchemaChanging) return 'Updating the table schema…';
    if (browser.deleting) return 'Deleting a row…';
    return browser.selectedRow ? 'Close the Row Editor first.' : '';
}

export function sheetRowActions({ dataBrowser: browser, connections }) {
    const table = browser.table;
    const active = connections?.active;
    const latest = browser.newSheetRow;
    const identity = latest && latest.tableName === table?.name && latest.connectionId === active?.id
        ? latest.identity : null;
    const busyReason = sheetBusyReason(browser);
    const schemaReason = busyReason || (table?.isShadow ? 'Shadow tables are read-only.'
        : active?.readOnly || table?.readOnly ? 'This database or table is read-only.' : '');
    const insertReason = schemaReason || table?.defaultInsertBlockedReason ||
        (table?.defaultInsertRequiresValues ? 'Required columns need values.' : '');
    return { identity, busy: Boolean(busyReason), busyReason, schemaReason, insertDisabled: Boolean(insertReason), insertReason };
}

export function sheetPageStart(index) {
    return Math.max(0, Math.floor(index / SHEET_BATCH_SIZE) * SHEET_BATCH_SIZE);
}

export function sheetRow(table, index) {
    return table?.rows?.[index - (table?.offset ?? 0)];
}

// The cache is one contiguous range. A scrollbar jump can replace it in
// one request, without fetching or allocating the intervening rows.
export function mergeSheetPage(table, page) {
    let { offset, rows } = page;
    if (table.rowCount === page.rowCount) {
        if (offset === table.offset + table.rows.length) {
            rows = [...table.rows, ...rows];
            // Drop whole pages so a partial last page remains addressable.
            offset = table.offset;
            if (rows.length > SHEET_CACHE_SIZE) {
                rows = rows.slice(SHEET_BATCH_SIZE);
                offset += SHEET_BATCH_SIZE;
            }
        } else if (offset + rows.length === table.offset) {
            rows = [...rows, ...table.rows].slice(0, SHEET_CACHE_SIZE);
        }
    }
    return { ...page, rows, offset, page: Math.floor(offset / SHEET_BATCH_SIZE) + 1 };
}
