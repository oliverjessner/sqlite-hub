import { escapeHtml, formatCompactDateTime, truncateMiddle } from '../utils/format.js';
import { renderConnectionLogo } from './connectionLogo.js';

const SIDEBAR_LAST_CHILD_STORAGE_PREFIX = 'sqlite_hub_sidebar_last_child';
const lastVisited = new Map();

const sidebarItems = [
    { label: 'Connections', href: '#/connections', key: 'connections', icon: 'database' },
    { label: 'SQL_Editor', href: '#/editor', key: 'editor', icon: 'terminal' },
    {
        label: 'Tables',
        key: 'data',
        icon: 'table_rows',
        children: [
            { label: 'Browse', href: '#/browse', key: 'data', mode: 'browse' },
            { label: 'Sheets', href: '#/sheets', key: 'data', mode: 'sheets' },
        ],
    },
    {
        label: 'SCHEMA',
        key: 'schema',
        icon: 'account_tree',
        children: [
            { label: 'STRUCTURE', href: '#/structure', key: 'structure' },
            { label: 'ADVISOR', href: '#/table-advisor', key: 'tableAdvisor' },
            { label: 'DESIGNER', href: '#/table-designer', key: 'tableDesigner' },
        ],
    },
    {
        label: 'Insights',
        key: 'insights',
        icon: 'monitoring',
        children: [
            { label: 'CHARTS', href: '#/charts', key: 'charts' },
            { label: 'OVERVIEW', href: '#/overview', key: 'overview' },
        ],
    },
    {
        label: 'Workspace',
        key: 'workspace',
        icon: 'folder_open',
        children: [
            { label: 'DOCUMENTS', href: '#/documents', key: 'documents' },
            { label: 'BACKUPS', href: '#/backups', key: 'backups' },
            { label: 'TEXT2STRUCT', href: '#/text-to-struct', key: 'textToStruct' },
            { label: 'DISCOVER', href: '#/discovery', key: 'discovery' },
        ],
    },
    {
        label: 'MEDIA_TAGGING',
        key: 'mediaTagging',
        icon: 'sell',
        children: [
            { label: 'SETUP', href: '#/media-tagging', key: 'mediaTaggingSetup' },
            { label: 'TAGGING_QUEUE', href: '#/media-tagging/queue', key: 'mediaTaggingQueue' },
        ],
    },
    { label: 'Settings', href: '#/settings', key: 'settings', icon: 'settings' },
];

function getActiveSidebarKey(routeName) {
    if (routeName === 'landing') {
        return 'connections';
    }

    if (routeName === 'editorResults') {
        return 'editor';
    }

    if (routeName === 'mediaTaggingSetup' || routeName === 'mediaTaggingQueue') {
        return 'mediaTagging';
    }

    if (routeName === 'structure' || routeName === 'tableAdvisor' || routeName === 'tableDesigner') {
        return 'schema';
    }

    if (routeName === 'charts' || routeName === 'overview') {
        return 'insights';
    }

    if (routeName === 'documents' || routeName === 'backups' || routeName === 'textToStruct' || routeName === 'discovery') {
        return 'workspace';
    }

    return routeName;
}

function getActiveSidebarChild(item, state) {
    return item.children.find(
        child =>
            state.route.name === child.key &&
            (!child.mode || (state.dataBrowser?.mode ?? 'browse') === child.mode),
    );
}

function getLastSidebarChildHref(item, activeChild) {
    const storageKey = `${SIDEBAR_LAST_CHILD_STORAGE_PREFIX}:${item.key}`;

    if (activeChild) lastVisited.set(item.key, activeChild.href);
    try {
        if (activeChild) {
            globalThis.localStorage?.setItem(storageKey, activeChild.href);
            return activeChild.href;
        }

        const storedHref = globalThis.localStorage?.getItem(storageKey);
        if (item.children.some(child => child.href === storedHref)) {
            return storedHref;
        }
    } catch {
        // Keep the last destination available in this tab if storage is blocked.
    }

    return lastVisited.get(item.key) ?? item.children[0].href;
}

function getConnectionTimeValue(connection) {
    const value = connection?.lastOpenedAt ?? connection?.lastModifiedAt ?? 0;
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? time : 0;
}

function getQuickPickConnections(state) {
    const byId = new Map();

    [state.connections.active, ...(state.connections.recent ?? [])].forEach(connection => {
        if (!connection?.id || byId.has(connection.id)) {
            return;
        }

        byId.set(connection.id, connection);
    });

    return [...byId.values()]
        .sort((left, right) => getConnectionTimeValue(right) - getConnectionTimeValue(left))
        .slice(0, 5);
}

function renderQuickPickCard(connection, activeConnectionId) {
    const isActive = connection.id === activeConnectionId;
    const label = connection.label || 'Untitled database';
    const path = connection.path || '';

    return `
      <button
        class="sidebar-db-picker-card ${isActive ? 'is-active' : ''}"
        data-action="select-connection"
        data-connection-id="${escapeHtml(connection.id)}"
        type="button"
      >
        ${renderConnectionLogo(connection, {
            containerClass: 'sidebar-db-picker-card__mark overflow-hidden',
            imageClassName: 'h-full w-full object-cover',
            iconClassName: 'text-[15px]',
            icon: 'database',
        })}
        <span class="sidebar-db-picker-card__body">
          <span class="sidebar-db-picker-card__label" title="${escapeHtml(label)}">
            ${escapeHtml(label)}
          </span>
          <span class="sidebar-db-picker-card__path" title="${escapeHtml(path)}">
            ${escapeHtml(path ? truncateMiddle(path, 34) : 'path:n/a')}
          </span>
          <span class="sidebar-db-picker-card__meta">
            ${isActive ? 'ACTIVE' : escapeHtml(formatCompactDateTime(connection.lastOpenedAt))}
            ${connection.readOnly ? ' // READ_ONLY' : ''}
          </span>
        </span>
      </button>
    `;
}

function renderConnectionQuickPicker(state) {
    const activeConnection = state.connections.active;
    const quickPicks = getQuickPickConnections(state);
    const hasQuickPicks = quickPicks.length > 0;

    return `
      <details class="sidebar-db-picker">
        <summary class="sidebar-footer-card" title="Switch active database">
          ${renderConnectionLogo(activeConnection, {
              containerClass: 'sidebar-footer-mark overflow-hidden bg-primary-container text-on-primary',
              imageClassName: 'h-full w-full object-cover',
              iconClassName: 'text-[15px]',
              icon: 'memory',
          })}
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[10px] font-bold text-on-surface">
              ${escapeHtml(activeConnection?.label ?? 'NO_ACTIVE_DATABASE')}
            </span>
            <span class="block text-[8px] text-on-surface-variant/60">
              ${activeConnection?.readOnly ? 'READ_ONLY' : activeConnection ? 'READ_WRITE' : 'SELECT_DATABASE'}
            </span>
          </span>
          <span class="material-symbols-outlined sidebar-db-picker__chevron" aria-hidden="true">expand_less</span>
        </summary>
        <div class="sidebar-db-picker__panel">
          <div class="sidebar-db-picker__header">
            <span>Quick Picks</span>
            <span>${escapeHtml(String(quickPicks.length))}/5</span>
          </div>
          ${
              hasQuickPicks
                  ? `<div class="sidebar-db-picker__list">
                      ${quickPicks
                          .map(connection => renderQuickPickCard(connection, activeConnection?.id))
                          .join('')}
                    </div>`
                  : `<div class="sidebar-db-picker__empty">No recent databases</div>`
          }
        </div>
      </details>
    `;
}

function renderDatabaseShortcuts(state) {
    if (!state.connections.active) return '';

    function link(route, label) {
        const active = state.route.name === route;
        return `<a class="standard-button${active ? ' is-active' : ''}" href="#/${route}"
                   ${active ? 'aria-current="page"' : ''}>${label}</a>`;
    }

    return `
      <div class="sidebar-database-shortcuts" role="group" aria-label="Active database shortcuts">
        ${link('overview', 'Overview')}
        ${link('backups', 'Backups')}
      </div>
    `;
}

function renderSidebarGroup(item, state, active) {
    const activeChild = getActiveSidebarChild(item, state);
    const groupHref = getLastSidebarChildHref(item, activeChild);
    const panelId = `sidebar-sublinks-${item.key}`;
    const name = item.label.replaceAll('_', ' ');

    return `
      <div class="sidebar-group">
        <div class="sidebar-group-row">
          <a class="sidebar-link ${active ? 'is-active' : ''}" href="${groupHref}" data-group="${item.key}">
            <span class="material-symbols-outlined" aria-hidden="true">${item.icon}</span>
            <span>${item.label}</span>
          </a>
          <button class="control-icon-button sidebar-group-toggle" type="button"
                  data-action="toggle-sidebar-group" data-group="${item.key}"
                  aria-label="Toggle ${name} submenu" aria-controls="${panelId}" aria-expanded="${active}">
            <span class="material-symbols-outlined" aria-hidden="true">expand_more</span>
          </button>
        </div>
        <div class="sidebar-sublinks" id="${panelId}" ${active ? '' : 'hidden'}>
          ${item.children.map(child => `
            <a class="sidebar-sublink ${child === activeChild ? 'is-active' : ''}"
               href="${child.href}" ${child.mode ? `data-mode="${child.mode}"` : ''}
               ${child === activeChild ? 'aria-current="page"' : ''}>
              ${child.label}
            </a>
          `).join('')}
        </div>
      </div>
    `;
}

export function renderSidebar(state) {
    const activeKey = getActiveSidebarKey(state.route.name);

    return `
    <nav class="sidebar-links custom-scrollbar" aria-label="Main navigation">
      ${sidebarItems.map(item => {
          const active = item.key === activeKey;
          if (item.children) return renderSidebarGroup(item, state, active);
          return `
            <a class="sidebar-link ${active ? 'is-active' : ''}" href="${item.href}"
               ${item.key === state.route.name ? 'aria-current="page"' : ''}>
              <span class="material-symbols-outlined" aria-hidden="true">${item.icon}</span>
              <span>${item.label}</span>
            </a>
          `;
      }).join('')}
    </nav>
    <div class="sidebar-footer">
      ${renderConnectionQuickPicker(state)}
      ${renderDatabaseShortcuts(state)}
    </div>
  `;
}

// Disclosure is local to the navigation. Keep the current view and its drafts mounted.
export function toggleSidebarGroup(button, expanded = button.getAttribute('aria-expanded') !== 'true') {
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    if (!panel) return;
    button.setAttribute('aria-expanded', String(expanded));
    panel.hidden = !expanded;
}

export function handleSidebarGroupKeydown(event) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const group = event.target.closest('.sidebar-group');
    if (!group) return;
    const button = group.querySelector('.sidebar-group-toggle');
    const expanded = button.getAttribute('aria-expanded') === 'true';
    if (event.key === 'Escape' || event.key === 'ArrowLeft') {
        if (!expanded) return;
        event.preventDefault();
        toggleSidebarGroup(button, false);
        button.focus();
    } else if (event.key === 'ArrowRight' && !event.target.closest('.sidebar-sublink')) {
        event.preventDefault();
        toggleSidebarGroup(button, true);
        group.querySelector('.sidebar-sublink').focus();
    }
}
