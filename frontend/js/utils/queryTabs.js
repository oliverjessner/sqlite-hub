const LEGACY_DRAFT_KEY = 'sqlite_hub_sql_editor_query_draft';
const TABS_PREFIX = 'sqlite_hub_sql_editor_tabs:';

function storageKey(connection) {
    return TABS_PREFIX + JSON.stringify(connection ? [connection.id, connection.path] : null);
}

function readSnapshot(raw) {
    if (!raw) return null;
    let data;
    try {
        data = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!Array.isArray(data?.queryTabs)) return null;

    const ids = new Set();
    const queryTabs = [];
    for (const tab of data.queryTabs) {
        if (typeof tab?.id !== 'string' || !tab.id || ids.has(tab.id) || typeof tab.sqlText !== 'string') continue;
        ids.add(tab.id);
        queryTabs.push({
            id: tab.id,
            title: typeof tab.title === 'string' ? tab.title : `Query ${queryTabs.length + 1}`,
            origin: typeof tab.origin === 'string' ? tab.origin : '',
            sqlText: tab.sqlText,
        });
    }
    if (!queryTabs.length) return null;
    const activeQueryTabId = ids.has(data.activeQueryTabId) ? data.activeQueryTabId : queryTabs[0].id;
    return { queryTabs, activeQueryTabId };
}

export function createQueryTabStorage() {
    // Keep only unsaved snapshots in memory. Tab updates always replace the array.
    const unsaved = new Map();
    let legacyOwner = null;

    function write(key, snapshot) {
        try {
            globalThis.localStorage.setItem(key, JSON.stringify(snapshot));
        } catch {
            unsaved.set(key, snapshot);
            return false;
        }
        unsaved.delete(key);
        if (key === legacyOwner) {
            try {
                globalThis.localStorage.removeItem(LEGACY_DRAFT_KEY);
                legacyOwner = null;
            } catch {
                // The recovered tab is already saved. Retry cleanup on the next save.
            }
        }
        return true;
    }

    function save(connection, { queryTabs, activeQueryTabId }) {
        return write(storageKey(connection), { queryTabs, activeQueryTabId });
    }

    function retryUnsaved() {
        for (const [key, snapshot] of unsaved) write(key, snapshot);
        return unsaved.size === 0;
    }

    function load(connection) {
        const key = storageKey(connection);
        let snapshot = unsaved.get(key);
        let legacy = '';
        let readFailed = false;
        try {
            snapshot ??= readSnapshot(globalThis.localStorage?.getItem(key));
            if (connection && !legacyOwner) legacy = globalThis.localStorage?.getItem(LEGACY_DRAFT_KEY) ?? '';
        } catch {
            readFailed = true;
        }

        // The old draft had no database identity. Claim it once, even if the first write fails.
        if (legacy.trim()) {
            legacyOwner = key;
            const recovered = { id: 'recovered-draft', title: 'Recovered draft', origin: 'Check database', sqlText: legacy };
            if (!snapshot) {
                snapshot = { queryTabs: [recovered], activeQueryTabId: recovered.id };
            } else if (!snapshot.queryTabs.some(tab => tab.id === recovered.id)) {
                snapshot.queryTabs.push(recovered);
            }
            save(connection, snapshot);
        }

        snapshot ??= {
            queryTabs: [{ id: 'query-1', title: 'Query 1', origin: '', sqlText: '' }],
            activeQueryTabId: 'query-1',
        };
        return {
            ...snapshot,
            sqlText: snapshot.queryTabs.find(tab => tab.id === snapshot.activeQueryTabId).sqlText,
            tabStorageError: readFailed || unsaved.has(key),
        };
    }

    return { load, save, retryUnsaved, needsRetry: connection => unsaved.has(storageKey(connection)) };
}
