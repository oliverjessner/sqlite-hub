const titleColumns = ['displayname', 'canonicalname', 'fullname', 'name', 'title', 'label'];

function rowTitle(table, row) {
    let title = '';
    let priority = titleColumns.length;
    for (const column of table.columns ?? Object.keys(row)) {
        const rank = titleColumns.indexOf(column.toLowerCase().replace(/[_ -]/g, ''));
        if (rank < 0 || rank >= priority) continue;
        const value = row[column];
        if (typeof value !== 'string' || value.length > 120 || /[\r\n]/.test(value)) continue;
        const text = value.trim();
        if (!text || /^(?:https?:\/\/|\{|\[)/i.test(text)) continue;
        title = text;
        priority = rank;
    }
    return title;
}

export function describeRowIdentity(table, row) {
    const title = rowTitle(table, row);
    const unavailable = { title, keyLabel: '', copyText: null, copyLabel: '' };
    const identity = row.__identity;
    const rowid = identity?.kind === 'rowid';
    const columns = rowid ? ['rowid'] : identity?.columns ?? table.identityStrategy?.columns;
    if ((!rowid && identity?.kind !== 'primaryKey') || !columns?.length) return unavailable;
    if (rowid && table.columns?.some(name => name.toLowerCase() === 'rowid' || name === '__rowid__')) return unavailable;

    // A BLOB preview, partial key or unsafe integer cannot identify a row reliably.
    const entries = columns.map(name => [name, identity.values?.[name]]);
    for (const [, value] of entries) {
        if (typeof value === 'string') continue;
        if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) return unavailable;
    }
    const single = entries.length === 1;
    return {
        title,
        keyLabel: entries.map(([name, value]) => `${name} ${value === '' ? '""' : value}`).join(' · '),
        copyText: single ? String(entries[0][1]) : JSON.stringify(Object.fromEntries(entries)),
        copyLabel: rowid ? 'Copy rowid' : single && columns[0].toLowerCase() === 'id' ? 'Copy ID' : 'Copy key',
    };
}
