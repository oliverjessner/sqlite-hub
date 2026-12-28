import { renderDataGridRow } from './dataGrid.js';
import { queryGridRows } from './queryResults.js';
import { ResultRowHeights } from './resultRowHeights.js';
import { replaceChildrenFromRenderedMarkup } from '../utils/dom.js';

const BUFFER = 6;

// Only insert or remove rows at the edges of the window. Moving an existing
// focused node through a fragment would blur it, even if it stays on screen.
function reconcileRows(body, grid, rows, indices, heights) {
    const wanted = new Set(indices);
    const nodes = new Map();
    for (const row of Array.from(body.rows)) {
        const index = Number(row.dataset.rowIndex);
        if (wanted.has(index)) nodes.set(index, row);
        else row.remove();
    }
    const missing = indices.filter(index => !nodes.has(index));
    if (missing.length) {
        const scratch = document.createElement('tbody');
        replaceChildrenFromRenderedMarkup(scratch, missing.map(index =>
            renderDataGridRow(grid, rows[index], index)).join(''));
        for (const row of scratch.rows) nodes.set(Number(row.dataset.rowIndex), row);
    }

    let cursor = body.firstElementChild;
    let next = 0;
    function leaveGap(until) {
        if (until <= next) return;
        const spacer = document.createElement('tr');
        spacer.dataset.resultSpacer = '';
        spacer.setAttribute('aria-hidden', 'true');
        const cell = spacer.insertCell();
        cell.colSpan = grid.columns.length;
        cell.style.height = (heights.offset(until) - heights.offset(next)) + 'px';
        body.insertBefore(spacer, cursor);
    }
    for (const index of indices) {
        leaveGap(index);
        const row = nodes.get(index);
        if (row === cursor) cursor = row.nextElementSibling;
        else body.insertBefore(row, cursor);
        next = index + 1;
    }
    leaveGap(rows.length);
    return nodes;
}

export function mountVirtualResults(view, editor, previous) {
    const scroll = view.querySelector('[data-virtual-results]');
    if (!scroll) return null;
    const table = scroll.querySelector('table');
    const body = table.tBodies[0];
    const { rows, columns } = editor.result;
    const editable = scroll.dataset.editable === 'true';
    const grid = queryGridRows(columns, { virtual: true, editable });
    const key = JSON.stringify([editor.activeQueryTabId, editor.result.historyId,
        editor.resultSortColumn, editor.resultSortDirection]);
    const revision = editor.resultRevision;
    const saved = previous?.key === key ? previous : null;
    let width = table.offsetWidth;
    let heights = saved?.width === width && saved.revision === revision && saved.heights.count === rows.length
        ? saved.heights : new ResultRowHeights(rows.length);
    let selected = editor.selectedRowIndex;
    let nodes = new Map();
    let range = '';
    let frame = 0;

    function focusedIndex() {
        return body.contains(document.activeElement) ? Number(document.activeElement.dataset.rowIndex) : null;
    }

    function syncSelection() {
        const current = focusedIndex() ?? (nodes.has(selected) ? selected : heights.indexAt(scroll.scrollTop));
        for (const [index, row] of nodes) {
            row.tabIndex = index === current ? 0 : -1;
            if (index === selected) row.setAttribute('aria-current', 'true');
            else row.removeAttribute('aria-current');
        }
    }

    function schedule() {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            update();
        });
    }

    function availableHeight() {
        return Math.max(1, scroll.clientHeight - table.tHead.offsetHeight);
    }

    function atBottom() {
        return scroll.scrollTop > 0 && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 2;
    }

    function update(top = scroll.scrollTop, bottom = atBottom(), remeasure = false, focus = focusedIndex()) {
        const available = availableHeight();
        if (width !== table.offsetWidth) {
            // Wrapping changed. Keep the same logical row at the top.
            const index = heights.indexAt(top);
            width = table.offsetWidth;
            heights = new ResultRowHeights(rows.length);
            top = heights.offset(index);
            range = '';
        }
        const max = Math.max(0, heights.offset(rows.length) - available);
        top = bottom ? max : Math.max(0, Math.min(top, max));
        const anchor = heights.indexAt(top);
        const first = Math.max(0, anchor - BUFFER);
        const end = Math.min(rows.length, heights.indexAt(top + available) + 1 + BUFFER);
        const pinned = focus !== null && (focus < first || focus >= end) ? focus : null;
        const nextRange = [first, end, pinned].join('/');
        const changed = range !== nextRange;
        if (changed) {
            const indices = Array.from({ length: end - first }, (_, i) => first + i);
            if (pinned !== null) {
                if (pinned < first) indices.unshift(pinned);
                else indices.push(pinned);
            }
            nodes = reconcileRows(body, grid, rows, indices, heights);
            range = nextRange;
        }
        if (changed || remeasure) {
            // Corrections inside the rendered window need no spacer changes.
            // Compensate only for changed heights above the visible anchor.
            const before = heights.offset(anchor);
            let measured = false;
            for (const [index, row] of nodes) {
                if (heights.measure(index, row.getBoundingClientRect().height)) measured = true;
            }
            top += heights.offset(anchor) - before;
            if (measured) schedule();
        }
        const target = bottom ? scroll.scrollHeight : top;
        if (Math.abs(scroll.scrollTop - target) > 0.5) scroll.scrollTop = target;
        if (changed) syncSelection();
    }

    function focusRow(index) {
        if (!Number.isInteger(index) || index < 0 || index >= rows.length) return;
        // A long jump can reveal previously unmeasured, wrapped cells.
        // Materialize the destination before deciding how far to scroll.
        if (!nodes.has(index)) update(heights.offset(index), false);
        const start = heights.offset(index);
        const end = heights.offset(index + 1);
        const available = availableHeight();
        if (start < scroll.scrollTop || end > scroll.scrollTop + available) {
            const top = start < scroll.scrollTop ? start : Math.min(start, end - available);
            scroll.scrollTop = top;
        }
        nodes.get(index)?.focus({ preventScroll: true });
    }

    function onKeyDown(event) {
        if (!event.target.matches('[data-result-row]') || event.defaultPrevented || event.isComposing ||
            event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const index = Number(event.target.dataset.rowIndex);
        const targets = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: rows.length - 1 };
        if (event.key === 'Enter' ? !editable : !Object.hasOwn(targets, event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Enter') {
            if (!event.repeat) event.target.click();
        } else {
            focusRow(targets[event.key]);
        }
    }

    const observer = new ResizeObserver(() => update(scroll.scrollTop, atBottom(), true));
    observer.observe(scroll);
    observer.observe(table);
    scroll.addEventListener('scroll', schedule, { passive: true });
    body.addEventListener('keydown', onKeyDown);
    body.addEventListener('focusin', syncSelection);
    body.addEventListener('focusout', schedule);
    // A rerender can follow a manual scroll far away from the focused row.
    // Restore both independently and never transfer focus to a different record.
    const restoreFocus = saved?.revision === revision ? saved?.focus ?? null : null;
    update(saved ? heights.offset(saved.index) + saved.inset : 0, saved?.bottom ?? false, false, restoreFocus);
    nodes.get(restoreFocus)?.focus({ preventScroll: true });

    return {
        get selectedIndex() { return selected; },
        select(index) {
            if (index === selected) return;
            selected = index;
            syncSelection();
        },
        focusRow,
        destroy() {
            observer.disconnect();
            cancelAnimationFrame(frame);
            scroll.removeEventListener('scroll', schedule);
            body.removeEventListener('keydown', onKeyDown);
            body.removeEventListener('focusin', syncSelection);
            body.removeEventListener('focusout', schedule);
            const index = heights.indexAt(scroll.scrollTop);
            return { key, revision, width, heights, index, inset: scroll.scrollTop - heights.offset(index),
                bottom: atBottom(), focus: focusedIndex() };
        },
    };
}
