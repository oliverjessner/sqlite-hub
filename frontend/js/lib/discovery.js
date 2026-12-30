import * as api from '../api.js';

export const PAGE_SIZE = 40;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function createResults() {
    return {
        items: new Map(), visible: [], selected: new Set(), sources: new Set(), page: 0,
        filters: {
            search: '', sourceDirectory: '', showAlreadyConnected: false, writableOnly: false,
            walOnly: false, recentOnly: false, minSizeMb: '', maxSizeMb: '', sortBy: 'modifiedAt', sortDirection: 'desc',
        },
    };
}

function predicate(filters) {
    const term = filters.search.trim().toLowerCase();
    const cutoff = Date.now() - 7 * 86400000;
    const min = Number(filters.minSizeMb) * 1024 ** 2;
    const max = Number(filters.maxSizeMb) > 0 ? Number(filters.maxSizeMb) * 1024 ** 2 : Infinity;
    return item => (filters.showAlreadyConnected || !item.isAlreadyConnected)
        && (!filters.sourceDirectory || item.sourceDirectory === filters.sourceDirectory)
        && (!filters.writableOnly || item.isWritable)
        && (!filters.walOnly || item.hasWal)
        && (!filters.recentOnly || Date.parse(item.modifiedAt) >= cutoff)
        && item.sizeBytes >= min && item.sizeBytes <= max
        && (!term || [item.name, item.applicationName, item.path].some(value => value?.toLowerCase().includes(term)));
}

function compare({ sortBy, sortDirection }) {
    const sign = sortDirection === 'asc' ? 1 : -1;
    return (a, b) => sign * (sortBy === 'sizeBytes'
        ? a.sizeBytes - b.sizeBytes
        : collator.compare(a[sortBy] ?? '', b[sortBy] ?? ''));
}

// Index each new match just once. A progress-only response never touches the list.
export function appendResults(list, rows) {
    if (!rows.length) return;
    const matches = predicate(list.filters);
    const order = compare(list.filters);
    for (const item of rows) {
        if (list.items.has(item.id)) continue;
        list.items.set(item.id, item);
        list.sources.add(item.sourceDirectory);
        if (!matches(item)) continue;
        let lo = 0, hi = list.visible.length;
        while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2);
            if (order(item, list.visible[mid]) < 0) hi = mid;
            else lo = mid + 1;
        }
        list.visible.splice(lo, 0, item);
    }
}

export function filterResults(list) {
    list.page = 0;
    list.visible = Array.from(list.items.values()).filter(predicate(list.filters)).sort(compare(list.filters));
}

export function selectResults(list, items, checked) {
    for (const item of items) {
        if (checked && !item.isAlreadyConnected) list.selected.add(item.id);
        else list.selected.delete(item.id);
    }
}

// This private state is deliberately outside the cloned application store. Detaching
// the view pauses reads, not the server job. Each request owns a single generation.
export function createScanSession(client = api) {
    let current = { status: 'idle', list: createResults() };
    let onChange, timer, request, generation = 0;

    function pause() {
        clearTimeout(timer);
        request?.abort();
        request = null;
        generation++;
    }

    function expire() {
        pause();
        current = { status: 'expired', list: createResults() };
        onChange?.('reset');
    }

    function schedule() {
        clearTimeout(timer);
        if (!onChange || !current.id || current.busy) return;
        const remaining = Date.parse(current.expiresAt) - Date.now();
        if (remaining <= 0) return expire();
        if (current.more || current.status === 'running') {
            timer = setTimeout(() => read(false), current.more ? 0 : 400);
        } else if (Number.isFinite(remaining)) {
            timer = setTimeout(expire, remaining);
        }
    }

    function accept(data) {
        const { id, status, wrapped, progress, startedAt, completedAt, expiresAt, results, nextOffset, resultCount } = data;
        appendResults(current.list, results);
        Object.assign(current, {
            id, status, progress, wrapped, startedAt, completedAt, expiresAt, offset: nextOffset,
            more: nextOffset < resultCount, busy: false, interrupted: false,
        });
        onChange?.(results.length ? 'rows' : 'progress');
        schedule();
    }

    async function read(cancel) {
        pause();
        const version = generation;
        const { id, offset } = current;
        if (cancel) {
            current.busy = true;
            onChange?.('progress');
        }
        request = new AbortController();
        try {
            const response = cancel ? await client.cancelDatabaseDiscoveryScan(id, offset)
                : await client.getDatabaseDiscoveryScan(id, offset, request.signal);
            if (version === generation && response.data.id === id) accept(response.data);
        } catch (error) {
            if (version !== generation) return;
            if (error.status === 404) return expire();
            current.busy = false;
            current.interrupted = true;
            onChange?.('progress');
        }
    }

    return {
        get snapshot() { return current; },
        mount(listener) {
            onChange = listener;
            listener('reset');
            schedule();
            return () => {
                onChange = null;
                // POST must still deliver its id/status if navigation happened mid-request.
                if (!current.busy) pause();
            };
        },
        async start(locationKeys, customDirectories) {
            if (current.busy || current.status === 'running' || !(locationKeys.length || customDirectories.length)) return;
            pause();
            current = { status: 'starting', busy: true, list: createResults() };
            onChange?.('reset');
            try {
                const response = await client.startDatabaseDiscovery({
                    locationKeys, customDirectories, showAlreadyConnected: true,
                });
                accept(response.data);
            } catch {
                current.busy = false;
                current.status = 'failed';
                onChange?.('progress');
            }
        },
        cancel() {
            if (!current.busy && current.status === 'running') return read(true);
        },
        resume() {
            if (current.interrupted && !current.busy) return read(false);
        },
        expire,
    };
}
