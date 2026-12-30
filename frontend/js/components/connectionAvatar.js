import { escapeHtml } from '../utils/format.js';

const colors = [
    'var(--color-primary-container)', '#ffb454', '#ff9280', '#ff88b6',
    '#ed95ff', '#bd9fff', '#93acff', '#70ccff',
    'var(--color-tertiary-dim)', '#53ebba', '#86e57c', '#cbec64',
];
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function connectionInitials(label, path) {
    const name = String(label ?? '').trim() || String(path ?? '').split(/[\\/]/).pop();
    const stem = name.normalize().replace(/\.(?:db3?|sqlite3?)$/i, '').toUpperCase();
    const [first, second] = stem.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}\u200C\u200D]*/gu);
    if (!first) return 'DB';

    // Take graphemes after uppercasing, which can turn a single letter into several.
    const [initial, next] = graphemes.segment(first[0]);
    const other = second ? graphemes.segment(second[0]).containing(0) : next;
    return initial.segment + (other?.segment ?? '');
}

export function connectionColor(id) {
    let hash = 0;
    for (const character of String(id ?? '')) {
        hash = (Math.imul(hash, 31) + character.codePointAt(0)) >>> 0;
    }
    return colors[hash % colors.length];
}

export function renderConnectionAvatar(connection, className = '') {
    const initials = connectionInitials(connection.label, connection.path);
    return `<span aria-hidden="true" class="connection-avatar ${className}" style="color: ${connectionColor(connection.id)}">${escapeHtml(initials)}</span>`;
}
