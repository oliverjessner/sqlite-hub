import { escapeHtml, formatDateTime, truncateMiddle } from '../utils/format.js';
import { renderStatusBadge } from './badges.js';
import { databaseActions, renderConnectionsActionButton } from './connectionActions.js';
import { renderConnectionLogo } from './connectionLogo.js';
import { formatStorageSize } from './databaseStorage.js';

function renderRecentConnectionButton(connection) {
    return [
        '<button class="control-button flex items-center gap-2 border border-outline-variant/15 bg-surface-container-low px-4 text-left text-on-surface transition-colors hover:border-primary-container/30 hover:bg-surface-container-high" data-action="select-connection" data-connection-id="',
        escapeHtml(connection.id),
        '" type="button" title="',
        escapeHtml(connection.path),
        '">',
        renderConnectionLogo(connection, {
            containerClass: 'flex h-8 w-8 items-center justify-center overflow-hidden bg-surface-container-highest',
            imageClassName: 'h-full w-full object-cover',
            iconClassName: 'text-sm text-primary-container',
        }),
        '<span class="min-w-0"><span class="block truncate font-mono text-xs">',
        escapeHtml(connection.label),
        '</span><span class="block truncate text-[10px] text-on-surface-variant/45">',
        escapeHtml(truncateMiddle(connection.path, 34)),
        '</span></span></button>',
    ].join('');
}

function renderRecentConnections(connections) {
    if (!connections.length) return '';

    return `
    <div class="mt-8 flex flex-col items-center gap-4">
      <p class="font-mono text-[10px] uppercase tracking-widest text-on-surface-variant">Saved databases</p>
      <div class="flex flex-wrap justify-center gap-4">
        ${connections.slice(0, 4).map(renderRecentConnectionButton).join('')}
      </div>
    </div>
  `;
}

function renderFeaturedDatabase(connection, active, status, loading) {
    if (!connection) {
        return `
          <p class="text-sm text-on-surface-variant">
            ${loading ? 'Loading databases…' : 'Open a local SQLite file or create one. Choose “Open read-only” to prevent changes.'}
          </p>
        `;
    }

    const modified = status?.file?.lastModifiedAt;
    return `
    <div data-landing-database="${active ? 'active' : 'last-opened'}"
         class="mx-auto max-w-2xl border border-outline-variant/15 bg-surface-container-low px-6 py-5 text-left">
      <div class="flex items-start gap-4">
        ${renderConnectionLogo(connection, {
            containerClass: 'flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden border border-outline-variant/15 bg-surface-container-highest',
            imageClassName: 'h-full w-full object-cover',
            iconClassName: 'text-2xl text-primary-container',
        })}
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-[10px] font-mono uppercase tracking-[0.24em] text-primary-container/70">
              ${active ? 'Active database' : 'Last opened'}
            </p>
            ${renderStatusBadge(connection.readOnly ? 'Read-only' : 'Read / Write', connection.readOnly ? 'primary' : 'muted')}
          </div>
          <h2 class="mt-2 font-body text-2xl font-black uppercase tracking-tight text-primary-container">
            ${escapeHtml(connection.label)}
          </h2>
          <p class="mt-2 font-mono text-xs text-on-surface-variant">${escapeHtml(connection.path)}</p>
          ${active ? `
            <p class="mt-2 text-xs text-on-surface-variant/65">
              Main file ${status ? formatStorageSize(status.file?.sizeBytes) : 'Loading…'}
              ${modified ? ` · Modified ${escapeHtml(formatDateTime(modified))}` : ''}
            </p>
          ` : ''}
        </div>
      </div>
      <div class="mt-4 flex flex-wrap justify-center gap-2">
        ${active ? `
          <button class="standard-button" data-action="navigate" data-to="/overview" type="button">Overview</button>
          <button class="standard-button" data-action="navigate" data-to="/structure" type="button">Structure</button>
          <button class="standard-button" data-action="navigate" data-to="/editor" type="button">SQL Editor</button>
        ` : `
          <button class="standard-button" data-action="select-connection" data-connection-id="${escapeHtml(connection.id)}"
                  type="button" ${loading ? 'disabled' : ''}>Reopen</button>
        `}
      </div>
    </div>
  `;
}

export function renderEmptyState({ activeConnection, recentConnections = [], databaseStatus, loading, error }) {
    const hasActive = Boolean(activeConnection);
    // Discovery also adds files to the registry, even if they have never been opened.
    const featured = activeConnection ?? recentConnections.find(connection => connection.isLastOpened);
    const others = recentConnections.filter(connection => connection.id !== featured?.id);

    return `
    <section class="landing-view machined-grid px-6">
      <div class="landing-accent landing-accent--a"></div>
      <div class="landing-accent landing-accent--b"></div>
      <div class="landing-accent--c absolute"></div>
      <div class="empty-state-shell z-10 text-center">
        <div class="mb-2">
          <span class="font-mono text-[10px] tracking-[0.3em] text-primary-container/40">
            SYSTEM_READY // ${hasActive ? 'ACTIVE_CONTEXT' : 'IDLE_STATE'}
          </span>
        </div>
        <h1 class="mb-4 font-body font-black tracking-tighter text-primary-container opacity-90">
          SQLite Hub
        </h1>
        <p class="font-mono text-primary-container/40">The only fucking SQLite Manager you'll ever need.</p>
        <div class="mx-auto mt-6 mb-6 max-w-3xl space-y-4">
          ${renderFeaturedDatabase(featured, hasActive, databaseStatus, loading)}
          ${error ? `<p class="text-sm text-error" role="alert">${escapeHtml(error.message)}</p>` : ''}
          <div class="h-[2px] w-12 bg-primary-container mx-auto"></div>
        </div>
        <div class="landing-file-actions mx-auto grid w-full max-w-3xl gap-4">
          <button
            class="landing-primary-action clipped-btn group flex items-center justify-between bg-primary-container px-8 py-6 font-body text-lg font-bold transition-all duration-300 hover:shadow-[0_0_20px_rgba(252,227,0,0.3)]"
            data-action="open-modal"
            data-modal="${databaseActions.open.modal}"
            style="--clip-path: polygon(0 0, 90% 0, 100% 25%, 100% 100%, 0 100%);"
            type="button"
          >
            <span class="uppercase">${databaseActions.open.label}</span>
            <span aria-hidden="true" class="material-symbols-outlined transition-transform group-hover:translate-x-1">${databaseActions.open.icon}</span>
          </button>
          <button
            class="flex items-center justify-between border-l-2 border-primary-container bg-surface-container-highest px-8 py-6 font-body text-lg font-bold text-primary-container transition-colors duration-150 hover:bg-surface-bright"
            data-action="open-modal"
            data-modal="${databaseActions.create.modal}"
            type="button"
          >
            <span class="uppercase">${databaseActions.create.label}</span>
            <span aria-hidden="true" class="material-symbols-outlined">${databaseActions.create.icon}</span>
          </button>
        </div>
        <div class="mt-4">${renderConnectionsActionButton(databaseActions.discover)}</div>
        ${renderRecentConnections(others)}
      </div>
      <div class="pointer-events-none absolute bottom-0 left-0 h-1/3 w-full bg-gradient-to-t from-surface-container-lowest to-transparent"></div>
    </section>
  `;
}
