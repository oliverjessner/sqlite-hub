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

function columnKey(name) {
    // SQLite folds ASCII case in identifiers but keeps spaces in quoted names.
    return name.replace(/[A-Z]/g, letter => letter.toLowerCase());
}

function displayIdentifier(name) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

// Schema restrictions apply to columns, independently of whether a cell is editable.
export function sheetColumnActions(table) {
    const metadata = table.columnMeta ?? [];
    const keys = new Set(table.identityStrategy?.type === 'primaryKey'
        ? table.identityStrategy.columns
        : metadata.filter(column => column.primaryKeyPosition > 0).map(column => column.name));
    const visible = metadata.length ? metadata.filter(column => column.visible).length : table.columns.length;
    const columns = new Map();
    const names = new Map();
    for (const name of table.columns) {
        const reason = keys.has(name)
            ? (keys.size > 1 ? 'Part of a composite primary key.' : 'This column is the primary key.')
            : visible <= 1 ? 'A table must keep at least one visible column.' : '';
        names.set(columnKey(name), name);
        columns.set(name, { reason, sources: new Set(), targets: new Set() });
    }
    for (const { sourceTable, sourceColumn, targetColumn } of table.incomingReferences ?? []) {
        const column = columns.get(targetColumn);
        if (column) column.sources.add(`${displayIdentifier(sourceTable)}.${displayIdentifier(sourceColumn)}`);
    }
    for (const { referencedTable, mappings } of table.foreignKeys ?? []) {
        const tableName = displayIdentifier(referencedTable);
        for (const mapping of mappings ?? []) {
            if (mapping.from == null) continue;
            const target = mapping.to ?? mapping.resolvedTo;
            columns.get(names.get(columnKey(mapping.from)))?.targets.add(
                target == null ? `${tableName} (primary key)` : `${tableName}.${displayIdentifier(target)}`,
            );
        }
    }
    return columns;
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
