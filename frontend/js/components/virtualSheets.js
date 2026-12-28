import { dataGridDefinition } from '../views/data.js';
import { sheetPageStart, sheetRow } from '../utils/sheetRows.js';
import { reconcileRows } from './virtualRows.js';

const ROW_HEIGHT = 40;
const BUFFER = 8;
// Bound the spacer height even when the table exceeds browser layout limits.
// Only the space outside the viewport is compressed. Cells remain full-sized.
const MAX_HEIGHT = 16_000_000;

export function sheetViewport(count, scrollTop, available) {
    const total = count * ROW_HEIGHT;
    const height = Math.min(total, MAX_HEIGHT);
    const max = Math.max(0, height - available);
    const top = Math.min(max, Math.max(0, scrollTop));
    const scale = max > 0 ? (total - available) / max : 1;
    const logical = top * scale;
    const anchor = Math.floor(logical / ROW_HEIGHT);
    const first = Math.max(0, anchor - BUFFER);
    const end = Math.min(count, Math.ceil((logical + available) / ROW_HEIGHT) + BUFFER);
    const shift = Math.round(logical - top);
    return {
        first, end, anchor, shift,
        offset(index) {
            if (index === count) return height;
            return Math.max(0, Math.min(height, index * ROW_HEIGHT - shift));
        },
        reveal(index) {
            const start = index * ROW_HEIGHT;
            if (start < logical) return start / scale;
            if (start + ROW_HEIGHT > logical + available) return (start + ROW_HEIGHT - available) / scale;
            return scrollTop;
        },
    };
}

export function mountVirtualSheets(scroll, state, loadPage, previous) {
    const table = scroll.querySelector('table');
    const body = table.tBodies[0];
    const add = scroll.querySelector('[data-action="insert-data-sheet-row"]');
    const disabled = add.disabled;
    const status = scroll.querySelector('[data-sheet-status]');
    const retry = status.querySelector('button');
    const label = status.querySelector('span');
    const initial = state.dataBrowser.table;
    const key = JSON.stringify([state.connections.active?.id, initial.name, initial.filter, initial.sort]);
    let browser;
    let grid;
    let lastRange;
    let frame = 0;
    let pending = false;
    let failedPage = null;
    let destroyed = false;

    function viewport(top) {
        const available = Math.max(1, scroll.clientHeight - table.tHead.offsetHeight);
        return sheetViewport(browser.table.rowCount, top, available);
    }

    function schedule() {
        if (frame || destroyed) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            render(scroll.scrollTop);
            requestMissingRows();
        });
    }

    function requestMissingRows() {
        if (destroyed || pending || browser.sheetsLoadingMore || browser.savingCell?.navigating || browser.tableLoading ||
            browser.sheetInsertingRow || browser.loading) return;
        const { first, end, anchor } = viewport(scroll.scrollTop);
        const data = browser.table;
        // Fetch the visible page first on a jump. Fill either side when the
        // buffer crosses a page boundary. Only one page read is in flight.
        const missing = [anchor, first, end - 1].find(index => !sheetRow(data, index));
        if (missing == null) {
            failedPage = null;
            status.hidden = true;
            return;
        }
        const page = sheetPageStart(missing);
        if (failedPage === page) return;
        pending = true;
        failedPage = null;
        status.hidden = false;
        retry.hidden = true;
        label.hidden = false;
        let failed = false;
        loadPage(missing, { onError: () => { failed = true; } }).then(() => {
            if (destroyed) return;
            pending = false;
            // A read superseded by a write is retried on the next frame.
            if (failed) {
                failedPage = page;
                label.hidden = true;
                retry.hidden = false;
            }
            schedule();
        });
    }

    function render(top, refresh) {
        const { first, end, shift, offset } = viewport(top);
        const { table: data, editingCell: draft } = browser;
        const focused = document.activeElement?.closest('[data-sheet-row]');
        const focus = focused && body.contains(focused) ? Number(focused.dataset.rowIndex) : null;
        const range = [first, end, shift, focus].join('/');
        if (range === lastRange && !refresh) return;
        lastRange = range;
        const indices = new Set();
        for (let index = first; index < end; index++) {
            if (sheetRow(data, index)) indices.add(index);
        }
        // Keep the actual input mounted, including selection and IME state.
        if (draft) indices.add(draft.rowIndex);
        if (focus !== null && (sheetRow(data, focus) || !refresh?.(focus))) indices.add(focus);
        reconcileRows(body, grid, [...indices].sort((a, b) => a - b), {
            count: data.rowCount,
            rowAt: index => draft?.rowIndex === index ? draft.originalRow : sheetRow(data, index),
            offset, refresh,
        });
    }

    function sync(next, top = scroll.scrollTop) {
        const old = browser;
        browser = next.dataBrowser;
        const draft = browser.editingCell;
        const prior = old?.editingCell;
        const editingChanged = draft?.rowIndex !== prior?.rowIndex || draft?.columnName !== prior?.columnName ||
            Boolean(old?.savingCell) !== Boolean(browser.savingCell);
        const dataChanged = old?.sheetRevision !== browser.sheetRevision;
        add.hidden = browser.sheetsHasMore;
        add.disabled = disabled || Boolean(browser.savingCell);
        scroll.setAttribute('aria-busy', String(browser.sheetsLoadingMore));
        if (dataChanged || editingChanged || !old) {
            const extending = old && (old.table.offset !== browser.table.offset ||
                old.table.rows.length !== browser.table.rows.length);
            grid = dataGridDefinition({ dataBrowser: browser, connections: next.connections });
            render(top, index => {
                if (index === draft?.rowIndex || index === prior?.rowIndex) return editingChanged;
                // A page extension leaves the overlapping rows untouched.
                // Replacing their nodes would drop keyboard focus.
                if (extending && sheetRow(old.table, index)) return false;
                return dataChanged;
            });
        }
        schedule();
    }

    function tryAgain() {
        failedPage = null;
        schedule();
    }

    const observer = new ResizeObserver(schedule);
    observer.observe(scroll);
    scroll.addEventListener('scroll', schedule, { passive: true });
    body.addEventListener('focusout', schedule);
    retry.addEventListener('click', tryAgain);
    const top = previous?.key === key ? previous.top : 0;
    sync(state, top);
    scroll.scrollTop = top;

    return {
        sync,
        reveal(index) {
            if (index < 0 || index >= browser.table.rowCount) return;
            scroll.scrollTop = viewport(scroll.scrollTop).reveal(index);
            render(scroll.scrollTop);
        },
        destroy() {
            destroyed = true;
            observer.disconnect();
            cancelAnimationFrame(frame);
            scroll.removeEventListener('scroll', schedule);
            body.removeEventListener('focusout', schedule);
            retry.removeEventListener('click', tryAgain);
            return { key, top: scroll.scrollTop };
        },
    };
}
