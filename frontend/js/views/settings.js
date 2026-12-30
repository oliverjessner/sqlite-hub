import { renderPageHeader } from '../components/pageHeader.js';
import { renderTextInput } from '../components/formControls.js';
import { escapeHtml, formatCompactDateTime, formatNumber, formatVersionCheck } from '../utils/format.js';

function renderSettingsNavigation(activeSection) {
    const items = [
        { id: 'information', icon: 'info', label: 'Information' },
        { id: 'api-tokens', icon: 'key', label: 'API Tokens' },
        { id: 'mcp', icon: 'hub', label: 'MCP' },
    ];

    return `
      <nav class="flex flex-wrap gap-2 border-b border-outline-variant/10 pb-4" aria-label="Settings sections">
        ${items
            .map(
                item => `
              <button
                class="query-history-tab ${activeSection === item.id ? 'is-active' : ''}"
                aria-current="${activeSection === item.id ? 'page' : 'false'}"
                data-action="set-settings-section"
                data-section="${item.id}"
                type="button"
              >
                <span class="material-symbols-outlined text-sm mr-[5px]">${item.icon}</span>
                ${item.label}
              </button>
            `,
            )
            .join('')}
      </nav>
    `;
}

function renderInformationLink(url, label) {
    return `
      <a class="group inline-flex items-center gap-1" href="${escapeHtml(url)}" rel="noreferrer" target="_blank">
        <span class="group-hover:text-primary-container group-hover:underline">${escapeHtml(label)}</span>
        <span class="material-symbols-outlined text-sm" aria-hidden="true">open_in_new</span>
      </a>
    `;
}

function renderVersionCheckStatus(settings) {
    const { versionCheck, versionCheckLoading, versionCheckError } = settings;
    if (versionCheckLoading) return 'Checking npm…';
    const message = formatVersionCheck(versionCheck);
    if (versionCheckError || (versionCheck && !message)) {
        return '<span class="text-error">Could not check for updates. Check your connection and try again.</span>';
    }
    if (!versionCheck) return 'No version check has been run yet.';

    const { latestVersion, updateAvailable, releaseUrl } = versionCheck;
    return `
      <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span><span class="text-on-surface-variant">Latest release</span> <strong>${escapeHtml(latestVersion)}</strong></span>
        <span>${message}</span>
        ${updateAvailable && releaseUrl ? renderInformationLink(releaseUrl, 'Open release') : ''}
      </div>
    `;
}

function renderInformation(settings) {
    const { appVersion, sqliteVersion, versionCheckLoading } = settings;
    return `
      <div class="settings-information max-w-3xl space-y-6 text-sm">
        <section class="space-y-4" aria-labelledby="installed-version">
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="min-w-0">
              <p class="text-on-surface-variant">Installed version</p>
              <h2 id="installed-version" class="my-1 text-3xl font-bold tracking-tight">
                SQLite Hub ${escapeHtml(appVersion ?? 'unknown')}
              </h2>
              <p class="text-on-surface-variant">SQLite runtime ${escapeHtml(sqliteVersion ?? 'unknown')}</p>
            </div>
            <button type="button" class="standard-button" data-action="check-app-version"
                aria-disabled="${Boolean(versionCheckLoading)}">
              <span class="material-symbols-outlined" aria-hidden="true">${versionCheckLoading ? 'progress_activity' : 'sync'}</span>
              <span class="font-body text-[13px] normal-case tracking-normal">Check for updates</span>
            </button>
          </div>
          <div role="status">${renderVersionCheckStatus(settings)}</div>
        </section>

        <section class="space-y-3 border-t border-outline-variant/50 pt-6" aria-labelledby="custom-port">
          <h2 id="custom-port" class="font-semibold">Run SQLite Hub on a different port</h2>
          <div class="flex flex-wrap items-center justify-between gap-2 bg-surface-container-lowest px-2 py-3 sm:px-4">
            <code class="select-all font-mono text-[13px] text-primary-container sm:text-sm" data-cli-command>sqlite-hub serve --port 4181</code>
            <button class="standard-button" type="button" data-action="copy-cli-command">
              <span class="hidden sm:inline-flex" aria-hidden="true"><span class="material-symbols-outlined">content_copy</span></span>
              <span class="font-body text-[13px] normal-case tracking-normal">Copy</span>
            </button>
          </div>
        </section>

        <footer class="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-outline-variant/50 pt-4 text-on-surface-variant">
          <span>© Oliver Jessner</span>
          <div class="flex items-center gap-5">
            ${renderInformationLink('https://oliverjessner.at', 'Website')}
            ${renderInformationLink('https://github.com/oliverjessner/sqlite-hub', 'GitHub')}
          </div>
        </footer>
      </div>
    `;
}

function renderMcpTimestamp(value) {
    return value ? formatCompactDateTime(value) : 'Never';
}

function renderMcpStatusSummary(status) {
    if (status?.error) {
        return {
            label: 'Server Error',
            icon: 'error',
            badgeClass: 'status-badge border-error/30 bg-error-container/20 text-error',
            message: status.error,
        };
    }

    if (status?.connected) {
        return {
            label: 'Agent Connected',
            icon: 'check_circle',
            badgeClass: 'status-badge status-badge--success',
            message: `Last tool call: ${status.lastToolName || 'none'} at ${renderMcpTimestamp(status.lastToolCallAt)}`,
        };
    }

    if (status?.enabled) {
        return {
            label: 'Waiting For Agent',
            icon: 'radio_button_unchecked',
            badgeClass: 'status-badge',
            message: status.lastConnectedAt
                ? `Last agent connection: ${renderMcpTimestamp(status.lastConnectedAt)}`
                : 'No MCP agent connected yet.',
        };
    }

    return {
        label: 'Stopped',
        icon: 'block',
        badgeClass: 'status-badge',
        message: 'No MCP agent connected yet.',
    };
}

function renderMcpMetric(label, value) {
    return `
      <div class="border border-outline-variant/10 bg-surface-container-high px-4 py-3">
        <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/55">
          ${escapeHtml(label)}
        </div>
        <div class="mt-2 break-words font-mono text-sm text-on-surface">
          ${escapeHtml(value)}
        </div>
      </div>
    `;
}

function renderMcpSection(settings) {
    if (settings.mcpStatusLoading && !settings.mcpStatus) {
        return `
          <div class="flex min-h-[240px] items-center justify-center border border-outline-variant/10 bg-surface-container-low">
            <div class="text-center text-on-surface-variant/40">
              <span class="material-symbols-outlined mb-3 text-4xl">progress_activity</span>
              <p class="font-mono text-[10px] uppercase tracking-[0.22em]">LOADING_MCP_STATUS</p>
            </div>
          </div>
        `;
    }

    if (settings.mcpStatusError) {
        return `
          <div class="border border-error/20 bg-error-container/10 px-6 py-5 text-sm text-on-surface">
            <div class="font-body text-xs font-bold uppercase tracking-[0.18em] text-error">
              ${escapeHtml(settings.mcpStatusError.code ?? 'MCP_STATUS_FAILED')}
            </div>
            <div class="mt-2">${escapeHtml(settings.mcpStatusError.message ?? 'MCP status could not be loaded.')}</div>
          </div>
        `;
    }

    const status = settings.mcpStatus ?? {};
    const summary = renderMcpStatusSummary(status);
    const tools = status.toolDetails?.length
        ? status.toolDetails
        : (status.exposedTools ?? []).map(name => ({ name, description: '' }));
    const codexConfig = status.codexConfig ?? '';
    const command = status.command ?? 'sqlite-hub mcp';

    return `
      <div class="space-y-6">
        <section class="shell-section overflow-hidden">
          <div class="flex items-center justify-between border-b border-outline-variant/10 bg-surface-container-highest px-4 py-2">
            <span class="text-[10px] font-bold uppercase tracking-[0.25em]">MCP Status</span>
            <span class="material-symbols-outlined text-xs text-primary-container">hub</span>
          </div>
          <div class="space-y-5 p-6">
            <div class="flex flex-col gap-3 border border-outline-variant/10 bg-surface-container-high px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div class="min-w-0">
                <div class="flex items-center gap-3">
                  <span class="material-symbols-outlined text-base text-primary-container">${summary.icon}</span>
                  <span class="${summary.badgeClass}">${escapeHtml(summary.label)}</span>
                </div>
                <div class="mt-2 text-sm leading-6 text-on-surface-variant">
                  ${escapeHtml(summary.message)}
                </div>
              </div>
              <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/60">
                ${escapeHtml(status.transport ?? 'unknown')}
              </div>
            </div>
            <div class="grid grid-cols-1 gap-3 md:grid-cols-3">
              ${renderMcpMetric('MCP Server', status.serverRunning ? 'Running' : 'Stopped')}
              ${renderMcpMetric('Agent connected', status.connected ? 'Yes' : 'No')}
              ${renderMcpMetric('Active clients', String(status.activeClientCount ?? 0))}
              ${renderMcpMetric('Last connected', renderMcpTimestamp(status.lastConnectedAt))}
              ${renderMcpMetric('Last disconnected', renderMcpTimestamp(status.lastDisconnectedAt))}
              ${renderMcpMetric('Last tool call', status.lastToolCallAt ? renderMcpTimestamp(status.lastToolCallAt) : 'Never')}
              ${renderMcpMetric('Last tool name', status.lastToolName ?? 'None')}
              ${renderMcpMetric('Transport', status.transport ?? 'unknown')}
              ${renderMcpMetric('Exposed tools', String(status.exposedTools?.length ?? tools.length))}
            </div>
          </div>
        </section>

        <section class="shell-section overflow-hidden">
          <div class="flex items-center justify-between border-b border-outline-variant/10 bg-surface-container-highest px-4 py-2">
            <span class="text-[10px] font-bold uppercase tracking-[0.25em]">Tools</span>
            <span class="material-symbols-outlined text-xs text-primary-container">construction</span>
          </div>
          <div class="grid grid-cols-1 gap-3 p-6 md:grid-cols-2">
            ${tools
                .map(
                    tool => `
                  <div class="border border-outline-variant/10 bg-surface-container-high px-4 py-3">
                    <div class="font-mono text-xs font-bold text-primary-container">${escapeHtml(tool.name)}</div>
                    <div class="mt-2 text-sm leading-6 text-on-surface-variant">${escapeHtml(tool.description || 'SQLite Hub MCP tool.')}</div>
                  </div>
                `,
                )
                .join('')}
          </div>
        </section>

        <section class="shell-section overflow-hidden">
          <div class="flex items-center justify-between border-b border-outline-variant/10 bg-surface-container-highest px-4 py-2">
            <span class="text-[10px] font-bold uppercase tracking-[0.25em]">Codex Setup</span>
            <span class="material-symbols-outlined text-xs text-primary-container">terminal</span>
          </div>
          <div class="space-y-4 p-6">
            <div>
              <div class="text-[10px] font-mono uppercase tracking-[0.2em] text-on-surface-variant/60">
                MCP_COMMAND
              </div>
              <div class="mt-3 border border-outline-variant/10 bg-surface-container-high px-4 py-3 font-mono text-sm text-primary-container">
                ${escapeHtml(command)}
              </div>
            </div>
            <div class="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
              <textarea class="settings-mcp-config-input custom-scrollbar control-input font-mono text-xs leading-6" readonly data-mcp-config>${escapeHtml(codexConfig)}</textarea>
              <button class="standard-button self-start" data-action="copy-mcp-config" type="button">
                <span class="material-symbols-outlined text-sm">content_copy</span>
                Copy Config
              </button>
            </div>
          </div>
        </section>

        <section class="shell-section overflow-hidden">
          <div class="flex items-center justify-between border-b border-outline-variant/10 bg-surface-container-highest px-4 py-2">
            <span class="text-[10px] font-bold uppercase tracking-[0.25em]">Security</span>
            <span class="material-symbols-outlined text-xs text-primary-container">shield</span>
          </div>
          <div class="space-y-2 p-6 text-sm leading-6 text-on-surface-variant">
            <div>Read-only queries are limited to SELECT, PRAGMA, and EXPLAIN.</div>
            <div>Mutating SQL statements are blocked server-side before execution.</div>
            <div>Destructive actions must use existing SQLite Hub safety mechanisms such as verified backups.</div>
            <div>The MCP client starts SQLite Hub over STDIO. No HTTP server, port, or tunnel is required.</div>
          </div>
        </section>
      </div>
    `;
}

function renderApiTokenRow(token, tokenSaving) {
    const callCount = Number(token.callCount ?? 0);
    const createdAt = token.createdAt ? formatCompactDateTime(token.createdAt) : 'Unknown';
    const lastCallAt = token.lastCallAt ? formatCompactDateTime(token.lastCallAt) : 'Never';

    return `
      <div class="grid grid-cols-1 gap-4 border-t border-outline-variant/10 bg-surface-container-high px-4 py-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(8rem,0.75fr)_7rem_minmax(8rem,0.85fr)_8rem] xl:items-center">
        <div class="min-w-0">
          <div class="truncate text-sm font-semibold text-on-surface" title="${escapeHtml(token.name)}">
            ${escapeHtml(token.name)}
          </div>
          <div
            class="mt-2 inline-flex max-w-full border border-outline-variant/10 bg-surface-container-lowest px-3 py-1 font-mono text-[11px] text-primary-container"
            title="${escapeHtml(token.tokenPrefix ?? '')}"
          >
            <span class="truncate">${escapeHtml(token.tokenPrefix)}...</span>
          </div>
        </div>
        <div>
          <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/45 xl:hidden">Created</div>
          <div class="mt-1 font-mono text-[11px] text-on-surface-variant/75 xl:mt-0" title="${escapeHtml(token.createdAt ?? 'unknown')}">
            ${escapeHtml(createdAt)}
          </div>
        </div>
        <div>
          <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/45 xl:hidden">Calls</div>
          <div class="mt-1 font-mono text-lg font-bold text-on-surface xl:mt-0">
            ${escapeHtml(formatNumber(callCount))}
          </div>
        </div>
        <div>
          <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/45 xl:hidden">Last Call</div>
          <div class="mt-1 font-mono text-[11px] text-on-surface-variant/75 xl:mt-0" title="${escapeHtml(token.lastCallAt ?? 'never')}">
            ${escapeHtml(lastCallAt)}
          </div>
        </div>
        <div class="flex xl:justify-end">
          <button
            class="delete-button"
            data-action="open-delete-api-token-modal"
            data-token-id="${escapeHtml(token.id)}"
            type="button"
            ${tokenSaving ? 'disabled' : ''}
          >
            <span class="material-symbols-outlined text-sm">delete</span>
            Delete
          </button>
        </div>
      </div>
    `;
}

function renderApiTokenRows(apiTokens, tokenSaving) {
    if (!apiTokens.length) {
        return `
          <div class="border border-outline-variant/10 bg-surface-container-high px-4 py-5 text-sm text-on-surface-variant">
            No API tokens exist for this database.
          </div>
        `;
    }

    return `
      <div class="overflow-hidden border border-outline-variant/10">
        <div class="hidden bg-surface-container-highest px-4 py-3 font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/55 xl:grid xl:grid-cols-[minmax(0,1.35fr)_minmax(8rem,0.75fr)_7rem_minmax(8rem,0.85fr)_8rem]">
          <div>Token</div>
          <div>Created</div>
          <div>Calls</div>
          <div>Last Call</div>
          <div class="text-right">Actions</div>
        </div>
        ${apiTokens.map(token => renderApiTokenRow(token, tokenSaving)).join('')}
      </div>
    `;
}

function renderSettingsContent(state) {
    if (state.settings.loading && !state.settings.appVersion) {
        return `
      <div class="flex min-h-[280px] items-center justify-center border border-outline-variant/10 bg-surface-container-low">
        <div class="text-center text-on-surface-variant/40">
          <span class="material-symbols-outlined mb-3 text-4xl">progress_activity</span>
          <p class="font-mono text-[10px] uppercase tracking-[0.22em]">LOADING_SETTINGS</p>
        </div>
      </div>
    `;
    }

    if (state.settings.error) {
        return `
      <div class="border border-error/20 bg-error-container/10 px-6 py-5 text-sm text-on-surface">
        <div class="font-body text-xs font-bold uppercase tracking-[0.18em] text-error">
          ${escapeHtml(state.settings.error.code)}
        </div>
        <div class="mt-2">${escapeHtml(state.settings.error.message)}</div>
      </div>
    `;
    }

    const activeSection =
        state.settings.section === 'api-tokens' ? 'api-tokens' : state.settings.section === 'mcp' ? 'mcp' : 'information';
    const tokenDatabase = state.settings.tokenDatabase;
    const apiTokens = state.settings.apiTokens ?? [];
    const createdApiToken = state.settings.createdApiToken;
    const tokenSaving = Boolean(state.settings.tokenSaving);
    const tokenItems = renderApiTokenRows(apiTokens, tokenSaving);
    const tokenSection = tokenDatabase
        ? `
          <div class="space-y-5">
            <div class="space-y-3">
              <div class="text-sm font-semibold text-on-surface">${escapeHtml(tokenDatabase.label)}</div>
              <div>
                <div class="text-[10px] font-mono uppercase tracking-[0.2em] text-on-surface-variant/60">
                  Database ID
                </div>
                <div class="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
                  <div
                    class="min-w-0 flex-1 break-all border border-outline-variant/20 bg-surface-container-lowest px-4 py-3 font-mono text-sm text-primary-container"
                    data-database-id
                  >${escapeHtml(tokenDatabase.id)}</div>
                  <button class="standard-button w-full self-center justify-center" data-action="copy-database-id" type="button">
                    <span class="material-symbols-outlined text-sm">content_copy</span>
                    Copy ID
                  </button>
                </div>
              </div>
            </div>
            <form class="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]" data-form="create-api-token">
              ${renderTextInput({
                  className: 'min-w-0 flex-1',
                  dataAttributes: { apiTokenName: true },
                  maxlength: 80,
                  name: 'name',
                  placeholder: 'Token name',
              })}
              <button class="standard-button w-full self-center justify-center" type="submit" ${tokenSaving ? 'disabled' : ''}>
                Create Token
              </button>
            </form>
            ${
                createdApiToken?.token
                    ? `
                <div class="border border-primary-container/20 bg-primary-container/5 p-4">
                  <div class="text-[10px] font-bold uppercase tracking-[0.2em] text-primary-container">Shown once</div>
                  <div class="mt-2 text-sm text-on-surface-variant">Store this token now. SQLite Hub only keeps its hash.</div>
                  <div class="mt-3 flex flex-col gap-2 sm:flex-row">
                    ${renderTextInput({
                        className: 'min-w-0 flex-1 font-mono',
                        dataAttributes: { createdApiToken: true },
                        readonly: true,
                        value: createdApiToken.token,
                    })}
                    <button class="standard-button" data-action="copy-created-api-token" type="button">Copy</button>
                  </div>
                </div>
              `
                    : ''
            }
            <div class="space-y-2">${tokenItems}</div>
          </div>
        `
        : '<div class="text-sm leading-6 text-on-surface-variant">Select a database before creating database-specific API tokens.</div>';

    const apiTokensSection = `
      <section class="shell-section overflow-hidden">
        <div class="flex items-center justify-between border-b border-outline-variant/10 bg-surface-container-highest px-4 py-2">
          <span class="text-[10px] font-bold uppercase tracking-[0.25em] mr-px">API Tokens</span>
          <span class="material-symbols-outlined text-xs text-primary-container">key</span>
        </div>
        <div class="p-6">
          ${tokenSection}
        </div>
      </section>
    `;
    const mcpSection = renderMcpSection(state.settings);

    return `
      <div class="space-y-6">
        ${renderSettingsNavigation(activeSection)}
        ${activeSection === 'api-tokens' ? apiTokensSection : activeSection === 'mcp' ? mcpSection : renderInformation(state.settings)}
      </div>
    `;
}

export function renderSettingsView(state) {
    return {
        main: `
      <section class="view-surface min-h-full bg-surface-container">
        <div class="view-frame mx-auto max-w-6xl space-y-8">
          ${renderPageHeader({
              title: 'Settings',
              subtitle:
                  state.settings.section === 'api-tokens'
                      ? 'Security // Database API access'
                      : state.settings.section === 'mcp'
                        ? 'Agents // Local MCP access'
                        : '',
          })}
          ${renderSettingsContent(state)}
        </div>
      </section>
    `,
        panel: '',
    };
}
