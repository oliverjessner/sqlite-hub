import { renderConnectionCard } from '../components/connectionCard.js';
import { databaseActions, renderConnectionsActionButton } from '../components/connectionActions.js';
import { renderPageHeader } from '../components/pageHeader.js';
import { escapeHtml } from '../utils/format.js';
import { filterConnections, getConnectionTagCounts, getOrderedConnections } from '../utils/connectionRegistry.js';

export function positionConnectionMenu(details) {
    const panel = details.querySelector('.dropdown-button__panel');
    // Card menus scroll with the results. The tag filter sits above that scroll area.
    const bounds = details.closest('.connections-results, #app-view').getBoundingClientRect();
    const trigger = details.getBoundingClientRect();
    const below = bounds.bottom - trigger.bottom;
    const above = trigger.top - bounds.top;
    panel.classList.toggle('above', below < panel.scrollHeight + 8 && above > below);
    panel.style.maxHeight = `${Math.max(above, below) - 8}px`;
}

function renderConnectionsToolbar(connections, registry, visibleCount) {
    const searchQuery = connections.searchQuery ?? '';
    const selectedTagIds = new Set((connections.selectedTagIds ?? []).map(tagId => String(tagId)));
    const selectedTags = (connections.tags ?? []).filter(tag => selectedTagIds.has(String(tag.id)));
    const tagCounts = getConnectionTagCounts(registry);
    const filterLabel =
        selectedTags.length === 0
            ? 'TAGS: ALL'
            : selectedTags.length === 1
              ? `TAGS: ${selectedTags[0].name}`
              : `TAGS: ${selectedTags.length}`;
    const tagRows = (connections.tags ?? [])
        .map(tag => {
            const tagId = String(tag.id);
            const isSelected = selectedTagIds.has(tagId);

            return `
              <label class="connection-tag-filter-row">
                <input
                  ${isSelected ? 'checked' : ''}
                  data-bind="connection-tag-filter"
                  data-tag-id="${escapeHtml(tagId)}"
                  type="checkbox"
                />
                <span class="connection-tag-filter-row__name">${escapeHtml(tag.name)}</span>
                <span class="connection-tag-filter-row__count">${escapeHtml(String(tagCounts.get(tagId) ?? tag.connectionCount ?? 0))}</span>
              </label>
            `;
        })
        .join('');

    return `
    <div class="connection-registry-toolbar" data-connection-registry-toolbar>
      <label class="connection-registry-search">
        <span class="sr-only">Search connections</span>
        <span class="material-symbols-outlined connection-registry-search__icon" aria-hidden="true">search</span>
        <input
          autocomplete="off"
          class="connection-registry-search__input"
          data-bind="connections-search"
          data-connections-search-input
          placeholder="SEARCH_CONNECTIONS..."
          spellcheck="false"
          type="search"
          value="${escapeHtml(searchQuery)}"
        />
        <span class="connection-registry-search__shortcut" aria-hidden="true">/</span>
      </label>
      <details class="dropdown-button dropdown-button--align-right connection-tag-filter" data-dropdown-button>
        <summary class="standard-button dropdown-button__toggle connection-tag-filter__toggle" title="${escapeHtml(filterLabel)}">
          <span class="connection-tag-filter__toggle-label">${escapeHtml(filterLabel)}</span>
          <span class="material-symbols-outlined dropdown-button__chevron" aria-hidden="true">expand_more</span>
        </summary>
        <div class="dropdown-button__panel connection-tag-filter__panel">
          <div class="connection-tag-filter__header">
            <span>FILTER_BY_TAG</span>
            <span>${escapeHtml(String(visibleCount))}</span>
          </div>
          ${
              tagRows
                  ? `<div class="connection-tag-filter__list custom-scrollbar">${tagRows}</div>`
                  : '<div class="connection-tag-filter__empty">NO_TAGS_AVAILABLE</div>'
          }
          <button
            class="standard-button connection-tag-filter__reset"
            data-action="clear-connection-tag-filters"
            type="button"
            ${selectedTagIds.size ? '' : 'disabled'}
          >
            RESET_FILTER
          </button>
        </div>
      </details>
    </div>
  `;
}

function renderConnectionError(error) {
    return `
    <div role="alert" class="mb-6 border border-error/20 bg-error-container/10 px-6 py-5 text-sm text-on-surface [overflow-wrap:anywhere]">
      <div class="font-body text-xs font-bold uppercase tracking-[0.18em] text-error">
        ${escapeHtml(error.code)}
      </div>
      <div class="mt-2">${escapeHtml(error.message)}</div>
    </div>
  `;
}

function renderEmptyRegistry(loading, actions) {
    if (loading) {
        return `
      <div role="status" class="flex min-h-[280px] items-center justify-center border border-outline-variant/10 bg-surface-container-low">
        <div class="text-center text-on-surface-variant/40">
          <span class="material-symbols-outlined mb-3 text-4xl" aria-hidden="true">progress_activity</span>
          <p class="font-mono text-[10px] uppercase tracking-[0.22em]">LOADING_CONNECTIONS</p>
        </div>
      </div>
    `;
    }

    return `
    <div class="connections-empty border border-dashed border-outline-variant/20 bg-surface-container-low px-4 py-10 text-center">
      <span class="material-symbols-outlined mb-3 text-5xl text-on-surface-variant/25" aria-hidden="true">database_off</span>
      <h2 class="font-body text-xl font-black uppercase tracking-tight text-primary-container">
        No Recorded SQLite Connections
      </h2>
      <p class="mx-auto mt-3 max-w-xl text-sm leading-7 text-on-surface-variant/65">
        Open an existing SQLite database, create a new one or find databases on this device.
      </p>
      ${actions}
    </div>
  `;
}

function renderConnectionCards(connections, visibleConnections) {
    if (!visibleConnections.length) {
        return `
      <div class="connection-filter-empty">
        <span class="material-symbols-outlined connection-filter-empty__icon">search_off</span>
        <p class="connection-filter-empty__title">NO_CONNECTIONS_FOUND</p>
        <p class="connection-filter-empty__hint">TRY_ANOTHER_SEARCH_OR_FILTER</p>
      </div>
    `;
    }

    return `
    <div class="connections-grid grid">
      ${visibleConnections.map(connection => renderConnectionCard({
          ...connection,
          isActive: connection.id === connections.active?.id,
          isNewlyImported: connections.highlightedConnectionIds?.includes(connection.id),
      })).join('')}
    </div>
  `;
}

function renderConnectionActions({ active, backupLoading }) {
    return `
    <div class="connections-actions flex flex-wrap gap-3">
      ${renderConnectionsActionButton(databaseActions.open)}
      ${renderConnectionsActionButton(databaseActions.create)}
      ${renderConnectionsActionButton(databaseActions.discover)}
      ${active ? renderConnectionsActionButton({
          label: backupLoading ? 'Creating Backup…' : 'Create Backup',
          icon: 'inventory_2',
          action: 'create-backup',
          disabled: backupLoading,
      }) : ''}
    </div>
  `;
}

export function renderConnectionsView(state) {
    const { connections } = state;
    const registry = getOrderedConnections(connections.recent, connections.active, state.databaseStatus?.file);
    const actions = renderConnectionActions(connections);
    const showEmptyState = !registry.length && !connections.loading && !connections.error;
    let toolbar = '';
    let body = connections.error ? renderConnectionError(connections.error) : '';
    if (registry.length) {
        const visible = filterConnections(registry, connections);
        toolbar = renderConnectionsToolbar(connections, registry, visible.length);
        body += renderConnectionCards(connections, visible);
    } else if (!connections.error) {
        body = renderEmptyRegistry(connections.loading, actions);
    }

    return {
        main: `
      <section class="connections-view view-surface relative min-h-full">
        <div class="data-grid-texture pointer-events-none absolute inset-0"></div>
        <div class="view-frame relative z-10">
          <header class="connections-header">
            ${renderPageHeader({
                title: 'Connections',
                subtitle: `Registry // Recent_Targets: ${String(registry.length).padStart(2, '0')}`,
                actions: showEmptyState ? '' : actions,
            })}
          </header>
          ${toolbar}
          <div class="connections-results custom-scrollbar" role="region" aria-label="Saved connections" tabindex="0">
            ${body}
          </div>
        </div>
      </section>
    `,
        panel: '',
    };
}
