import { renderDataGridRow } from './dataGrid.js';
import { replaceChildrenFromRenderedMarkup } from '../utils/dom.js';

// Only insert or remove rows at the edges of the window. Moving an existing
// focused node through a fragment would blur it, even if it stays on screen.
export function reconcileRows(body, grid, indices, { count, rowAt, offset, refresh }) {
    const wanted = new Set(indices);
    const nodes = new Map();
    for (const row of Array.from(body.rows)) {
        const index = Number(row.dataset.rowIndex);
        if (wanted.has(index) && !refresh?.(index)) nodes.set(index, row);
        else row.remove();
    }
    const missing = indices.filter(index => !nodes.has(index));
    if (missing.length) {
        const scratch = document.createElement('tbody');
        replaceChildrenFromRenderedMarkup(scratch, missing.map(index =>
            renderDataGridRow(grid, rowAt(index), index)).join(''));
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
        cell.style.height = (offset(until) - offset(next)) + 'px';
        body.insertBefore(spacer, cursor);
    }
    for (const index of indices) {
        leaveGap(index);
        const row = nodes.get(index);
        if (row === cursor) cursor = row.nextElementSibling;
        else body.insertBefore(row, cursor);
        next = index + 1;
    }
    leaveGap(count);
    return nodes;
}
