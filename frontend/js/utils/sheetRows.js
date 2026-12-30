export const SHEET_BATCH_SIZE = 100;
export const SHEET_CACHE_SIZE = 5 * SHEET_BATCH_SIZE;

export function sheetRowActions({ dataBrowser: browser, connections }) {
    const table = browser.table;
    const active = connections?.active;
    const latest = browser.newSheetRow;
    const identity = latest && latest.tableName === table?.name && latest.connectionId === active?.id
        ? latest.identity : null;
    const busy = !table || browser.selectedTable !== table.name || browser.loading || browser.tableLoading ||
        browser.savingCell || browser.sheetInsertingRow || browser.sheetOpeningRow || browser.sheetSchemaChanging ||
        browser.deleting || browser.selectedRow;
    const readOnly = active?.readOnly || table?.readOnly || table?.isShadow;
    const insertReason = readOnly ? 'This database or table is read-only.'
        : table?.defaultInsertRequiresValues ? null : table?.defaultInsertBlockedReason;
    const insertDisabled = Boolean(busy || table?.defaultInsertRequiresValues || insertReason);
    return { identity, busy: Boolean(busy), insertDisabled, insertReason };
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
