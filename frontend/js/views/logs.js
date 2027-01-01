import { renderStatusBadge } from '../components/badges.js';
import { renderTextInput } from '../components/formControls.js';
import { escapeHtml, formatCompactDateTime, formatDurationMs, formatNumber, truncateMiddle } from '../utils/format.js';

const FILTERS = {
    range: ['Time window', [
        ['all', 'All time'], ['1h', 'Last hour'], ['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'],
    ]],
    status: ['Status', [['all', 'Any status'], ['success', 'Success'], ['error', 'Error']]],
    kind: ['Log type', [['all', 'All types'], ['query', 'Query'], ['access', 'Access']]],
    actor: ['Executed by', [['all', 'Anyone'], ['user', 'User'], ['cli', 'CLI'], ['api', 'API'], ['mcp', 'MCP']]],
    queryType: ['Query type', [
        ['all', 'All statements'], ['select', 'SELECT'], ['insert', 'INSERT'], ['update', 'UPDATE'],
        ['delete', 'DELETE'], ['pragma', 'PRAGMA'], ['create', 'CREATE'], ['alter', 'ALTER'], ['drop', 'DROP'], ['other', 'Other'],
    ]],
};
const EXTRA_FILTERS = ['kind', 'actor', 'queryType'];

function renderFilter(field, filters) {
    const [label, choices] = FILTERS[field];
    const value = filters[field] ?? 'all';
    return `
      <label>
        <span class="${EXTRA_FILTERS.includes(field) ? 'block mb-1 text-xs text-on-surface-variant' : 'sr-only'}">${label}</span>
        <select class="control-select w-full bg-surface-container-lowest text-sm" data-bind="log-filter" data-field="${field}">
          ${choices.map(([key, text]) => `<option value="${key}" ${key === value ? 'selected' : ''}>${text}</option>`).join('')}
        </select>
      </label>
    `;
}

function renderLogFilters(logs, database) {
    const filters = logs.filters ?? {};
    const active = [];
    if (filters.search) active.push(`Search: ${filters.search}`);
    if (!logs.moreFiltersOpen) {
        for (const field of EXTRA_FILTERS) {
            const [label, choices] = FILTERS[field];
            const selected = choices.find(([key]) => key !== 'all' && key === filters[field]);
            if (selected) active.push(`${label}: ${selected[1]}`);
        }
    }
    const visible = formatNumber(logs.items?.length ?? 0);
    const total = formatNumber(logs.total ?? 0);
    return `
      <section class="logs-controls custom-scrollbar" data-logs-controls aria-label="Log filters">
        <header class="logs-heading">
          <h1>Logs</h1>
          <span role="status" class="text-on-surface-variant">
            <span data-logs-meta="visible" title="${visible}">${visible}</span> of
            <span data-logs-meta="matched" title="${total}">${total}</span> ${logs.total === 1 ? 'event' : 'events'}
          </span>
          <span class="logs-scope" data-logs-meta="scope" title="${escapeHtml(database)}">
            <span class="material-symbols-outlined" aria-hidden="true">database</span>
            <span class="truncate">${escapeHtml(database)}</span>
          </span>
        </header>
        <form class="logs-search" data-form="logs-search">
          <label class="sr-only" for="logs-search">Search logs</label>
          ${renderTextInput({
              id: 'logs-search',
              dataAttributes: { bind: 'logs-search' },
              name: 'search',
              type: 'search',
              placeholder: 'Search logs…',
              value: filters.searchInput ?? '',
          })}
          <button class="standard-button" type="submit" id="apply-log-search">
            <span class="material-symbols-outlined" aria-hidden="true">search</span>
            <span class="font-body text-[13px] normal-case tracking-normal">Apply</span>
          </button>
        </form>
        <div class="logs-filter-row">
          ${renderFilter('range', filters)}
          ${renderFilter('status', filters)}
          <button class="standard-button panel-toggle-button" type="button" data-action="toggle-log-filters"
            aria-expanded="${Boolean(logs.moreFiltersOpen)}" aria-controls="extra-log-filters">
            <span class="font-body text-[13px] normal-case tracking-normal">More filters</span>
            <span class="material-symbols-outlined" aria-hidden="true">${logs.moreFiltersOpen ? 'expand_less' : 'expand_more'}</span>
          </button>
          <button class="standard-button" type="button" data-action="reset-log-filters">
            <span class="font-body text-[13px] normal-case tracking-normal">Reset</span>
          </button>
        </div>
        <div id="extra-log-filters" ${logs.moreFiltersOpen ? '' : 'hidden'}>
          ${EXTRA_FILTERS.map(field => renderFilter(field, filters)).join('')}
        </div>
        ${active.length ? `<p data-active-log-filters>${active.map(label => escapeHtml(label)).join(' · ')}</p>` : ''}
        <div class="logs-grouping">
          <label class="standard-checkbox">
            <input type="checkbox" data-bind="group-log-errors" ${logs.groupErrors ? 'checked' : ''}>
            <span>Group repeated errors</span>
          </label>
          ${logs.groupErrors ? '<span role="status">Only loaded events are grouped.</span>' : ''}
        </div>
      </section>
    `;
}

function renderLogPreview(item) {
    if (item.kind === 'query') {
        return `
          <div class="mt-2 truncate font-mono text-[12px] text-on-surface-variant" title="${escapeHtml(
              item.rawSql ?? '',
          )}">
            ${escapeHtml(item.preview || item.rawSql || 'SQL query')}
          </div>
        `;
    }

    const metadata = item.metadata ?? {};
    if (item.source === 'mcp') {
        const details = [
            metadata.method,
            metadata.toolName,
            metadata.transport,
            metadata.requestId !== null && metadata.requestId !== undefined ? `Request ${metadata.requestId}` : null,
            metadata.errorCode,
            !item.databaseKey ? 'Server-wide' : null,
        ].filter(Boolean).join(' · ');

        return `
          <div class="mt-2 font-mono text-[12px] text-on-surface-variant">
            ${escapeHtml(details)}
          </div>
        `;
    }

    const method = metadata.method ? `${metadata.method} ` : '';
    const path = metadata.path ?? '';

    return `
      <div class="mt-2 truncate font-mono text-[12px] text-on-surface-variant" title="${escapeHtml(path)}">
        ${escapeHtml(`${method}${path || item.action || 'access'}`)}
      </div>
    `;
}

function getActorTextClass(actor) {
    return ['api', 'cli', 'mcp'].includes(
        String(actor ?? '')
            .trim()
            .toLowerCase(),
    )
        ? 'text-primary-container'
        : 'text-on-surface-variant/70';
}

function renderLogRow(item) {
    const actor = item.executedBy || item.source || 'n/a';
    const source = item.kind || 'log';
    const status = item.status || 'unknown';
    const target = [item.targetType, item.targetName].filter(Boolean).join(' · ') || 'n/a';
    const detailBadges = [
        item.queryType && renderStatusBadge(item.queryType, 'muted'),
        item.destructive === true && renderStatusBadge('destructive', 'alert'),
        item.kind === 'query' && item.rowCount !== null && item.rowCount !== undefined
            ? renderStatusBadge(`${formatNumber(item.rowCount)} rows`, 'muted')
            : '',
        item.kind === 'query' && item.affectedRows
            ? renderStatusBadge(`${formatNumber(item.affectedRows)} affected`, 'muted')
            : '',
    ]
        .filter(Boolean)
        .join('');

    return `
      <tr class="border-b border-outline-variant/5 bg-surface-container-lowest/60 align-top">
        <td class="font-mono text-on-surface-variant">
          ${escapeHtml(formatCompactDateTime(item.occurredAt))}
        </td>
        <td class="font-mono uppercase text-on-surface-variant">
          ${escapeHtml(source)}
        </td>
        <td class="font-mono font-bold uppercase ${getActorTextClass(actor)}">
          ${escapeHtml(actor)}
        </td>
        <td>
          <div class="font-mono text-sm font-bold text-on-surface">
            ${escapeHtml(truncateMiddle(item.action ?? 'log', 44))}
          </div>
          ${renderLogPreview(item)}
          ${
              detailBadges
                  ? `<div class="query-history-badge-row query-history-badge-row--compact logs-detail-badge-row mt-3">${detailBadges}</div>`
                  : ''
          }
          ${item.errorMessage ? `<div class="mt-2 text-error">${escapeHtml(item.errorMessage)}</div>` : ''}
        </td>
        <td class="font-mono text-on-surface-variant" title="${escapeHtml(target)}">
          ${escapeHtml(truncateMiddle(target, 42))}
        </td>
        <td class="font-mono font-bold uppercase ${
            status === 'error' ? 'text-error' : 'text-on-surface-variant/70'
        }">
          ${escapeHtml(status)}
        </td>
        <td class="font-mono text-on-surface-variant">
          ${escapeHtml(formatDurationMs(item.durationMs))}
        </td>
      </tr>
    `;
}

const groupTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeStyle: 'medium' });

function renderLogGroup(events, expanded) {
    const newest = events[0];
    const start = Date.parse(events.at(-1).occurredAt);
    const end = Date.parse(newest.occurredAt);
    const range = start <= end ? groupTime.formatRange(start, end) : 'Time unavailable';
    const target = newest.targetName || newest.metadata?.method || newest.action;
    const details = [newest.executedBy || newest.source, target].filter(Boolean).join(' · ');
    const id = escapeHtml(newest.id);
    return `
      <tr class="logs-error-group">
        <td colspan="7">
          <div class="logs-group-summary">
            <button type="button" class="standard-button" data-action="toggle-log-group" data-group-id="${id}"
              aria-expanded="${expanded}" aria-describedby="log-error-${id}">
              <span class="material-symbols-outlined" aria-hidden="true">${expanded ? 'expand_more' : 'chevron_right'}</span>
              <span class="font-body text-[13px] normal-case tracking-normal">${formatNumber(events.length)} events</span>
            </button>
            <div>
              <strong class="text-error" id="log-error-${id}">${escapeHtml(newest.errorMessage)}</strong>
              <div class="font-mono text-[12px] text-on-surface-variant">
                ${escapeHtml(details)} <span class="logs-group-time">${escapeHtml(range)}</span>
              </div>
            </div>
          </div>
        </td>
      </tr>
      ${expanded ? events.map(renderLogRow).join('') : ''}
    `;
}

function renderLogRows(logs) {
    if (!logs.groupErrors) return logs.items.map(renderLogRow).join('');

    // Keep the first occurrence in snapshot order. Request IDs, times and durations vary per event.
    const ordered = [];
    const groups = new Map();
    for (const item of logs.items) {
        if (item.status !== 'error' || !item.errorMessage) {
            ordered.push([item]);
            continue;
        }
        const metadata = item.metadata ?? {};
        const key = JSON.stringify([
            item.kind, item.databaseKey, item.source, item.executedBy, item.action, item.targetType, item.targetName,
            item.queryType, item.rawSql, item.errorMessage, metadata.method, metadata.path, metadata.toolName,
            metadata.transport, metadata.errorCode,
        ]);
        if (!groups.has(key)) {
            const events = [];
            groups.set(key, events);
            ordered.push(events);
        }
        groups.get(key).push(item);
    }

    return ordered.map(events => events.length === 1
        ? renderLogRow(events[0])
        : renderLogGroup(events, logs.expandedGroups?.has(events[0].id) ?? false)
    ).join('');
}

export function renderLogTable(logs) {
    if (logs.loading && !(logs.items ?? []).length) {
        return `
          <section class="shell-section flex min-h-0 flex-1 items-center justify-center overflow-hidden" data-logs-table>
            <div class="text-center text-on-surface-variant/45">
              <span class="material-symbols-outlined mb-3 text-4xl">progress_activity</span>
              <div class="font-mono text-[10px] uppercase tracking-[0.2em]">Loading Logs</div>
            </div>
          </section>
        `;
    }

    if (logs.error) {
        return `
          <section class="shell-section custom-scrollbar min-h-0 flex-1 overflow-auto border-error/20 bg-error-container/10 px-6 py-5" data-logs-table>
            <div class="font-body text-xs font-bold uppercase tracking-[0.18em] text-error">
              ${escapeHtml(logs.error.code)}
            </div>
            <div class="mt-2 text-sm text-on-surface">${escapeHtml(logs.error.message)}</div>
          </section>
        `;
    }

    if (!(logs.items ?? []).length) {
        return `
          <section class="shell-section flex min-h-0 flex-1 items-center justify-center overflow-hidden" data-logs-table>
            <div class="text-center text-on-surface-variant/45">
              <span class="material-symbols-outlined mb-3 text-5xl">receipt_long</span>
              <div class="font-body text-xl font-black uppercase text-on-surface">No Logs Found</div>
              <div class="mt-2 font-mono text-[10px] uppercase tracking-[0.18em]">Adjust filters or time window</div>
            </div>
          </section>
        `;
    }

    return `
      <section class="shell-section flex min-h-0 flex-1 flex-col overflow-hidden" data-logs-table>
        <div class="custom-scrollbar min-h-0 flex-1 overflow-auto" data-logs-table-scroll tabindex="0" role="region" aria-label="Log events">
          <table class="w-full text-left">
            <thead class="sticky top-0 z-10 bg-surface-container-highest">
              <tr class="text-on-surface-variant">
                <th scope="col">Time</th>
                <th scope="col">Source</th>
                <th scope="col">Executed by</th>
                <th scope="col">Action</th>
                <th scope="col">Target</th>
                <th scope="col">Status</th>
                <th scope="col">Duration</th>
              </tr>
            </thead>
            <tbody>
              ${renderLogRows(logs)}
            </tbody>
          </table>
        </div>
        ${
            logs.hasMore
                ? `
                  <div class="border-t border-outline-variant/10 px-4 py-3">
                    <button class="standard-button" data-action="load-more-logs" type="button" ${
                        logs.loadingMore ? 'aria-disabled="true"' : ''
                    }>
                      <span class="font-body text-[13px] normal-case tracking-normal">${logs.loadingMore ? 'Loading…' : 'Load more'}</span>
                    </button>
                  </div>
                `
                : ''
        }
      </section>
    `;
}

export function renderLogsView(state) {
    const logs = state.logs ?? {};
    const activeDatabaseId = state.connections?.active?.id ?? logs.metadata?.activeDatabase?.id ?? '';
    const database = logs.metadata?.activeDatabase?.label ?? state.connections?.active?.label ?? 'Active database';

    return {
        main: `
          <main class="view-surface flex h-full min-h-0 flex-col" data-logs-view data-logs-active-database-id="${escapeHtml(activeDatabaseId)}">
            <div class="view-frame flex h-full min-h-0 flex-col gap-4">
              ${renderLogFilters(logs, database)}
              ${renderLogTable(logs)}
            </div>
          </main>
        `,
        panel: '',
    };
}
