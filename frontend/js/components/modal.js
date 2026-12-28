import { escapeHtml, formatBytes, formatDateTime, formatNumber, highlightSql, truncateMiddle } from '../utils/format.js';
import { getQueryExportState } from '../utils/queryExport.js';
import {
    buildCopyColumnText,
    buildCopyColumnPreviewText,
    getCopyColumnActionLabel,
    getCopyColumnExportMetadata,
    isMarkdownTodoCopyColumnMode,
} from '../utils/copyColumnExport.js';
import { renderConnectionLogo } from './connectionLogo.js';
import { renderBackupAge } from './backupAge.js';
import { renderRestorePreview } from '../views/backups.js';
import { databaseActions } from './connectionActions.js';
import { renderDataValueBadge } from './badges.js';
import { renderTextInput } from './formControls.js';
import { renderTableScope } from './tableScope.js';
import {
    analyzeQueryChartResult,
    getQueryChartTypeLabel,
    isWidePieChartResult,
    QUERY_CHART_TYPES,
} from '../lib/queryCharts.js';
import {
    getMediaMappingTemplateWarning,
    hasDefaultMediaTaggingTagTable,
    hasDefaultMediaTaggingMappingTable,
    MEDIA_TAGGING_DEFAULT_MAPPING_TABLE,
    MEDIA_TAGGING_DEFAULT_MAPPING_TABLE_SQL,
    MEDIA_TAGGING_DEFAULT_TAG_TABLE,
    MEDIA_TAGGING_DEFAULT_TAG_TABLE_SQL,
} from '../lib/mediaTaggingDefaults.js';
import { SYNTHETIC_GENERATOR_TYPES, getSyntheticGeneratorLabel } from '../utils/syntheticData.js';
import {
    MAX_CONNECTION_TAG_NAME_LENGTH,
    normalizeConnectionTagKey,
    normalizeConnectionTagName,
} from '../utils/connectionRegistry.js';

function renderField({ label, name, type = 'text', placeholder = '', value = '' }) {
    return `
    <label class="block space-y-2">
      <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        ${escapeHtml(label)}
      </span>
      ${renderTextInput({ name, placeholder, type, value })}
    </label>
  `;
}

function renderCheckboxField({ label, name, checked = false, text }) {
    return `
    <label class="flex flex-col gap-2">
      <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        ${escapeHtml(label)}
      </span>
      <span class="standard-checkbox">
        <input
          ${checked ? 'checked' : ''}
          name="${escapeHtml(name)}"
          type="checkbox"
        />
        <span>${escapeHtml(text || label)}</span>
      </span>
    </label>
  `;
}

function renderSqlPreviewField(value, minHeightClass = 'sql-highlight-shell--tall') {
    return `
    <div class="sql-highlight-shell ${minHeightClass}">
      <div class="query-editor-layer sql-highlight-layer">
        <div
          aria-hidden="true"
          class="query-editor-highlight sql-highlight-content"
          data-query-editor-highlight
        >${value ? highlightSql(value) : ''}</div>
        <textarea
          class="query-editor-input sql-highlight-input custom-scrollbar"
          data-sql-highlight="true"
          readonly
          spellcheck="false"
          wrap="off"
        >${escapeHtml(value)}</textarea>
      </div>
    </div>
  `;
}

function renderFileField({ label, name, accept = '', helpText = '' }) {
    return `
    <label class="block space-y-2">
      <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        ${escapeHtml(label)}
      </span>
      <input
        accept="${escapeHtml(accept)}"
        class="control-input block w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface file:mr-4 file:border-0 file:bg-primary-container file:px-3 file:py-2 file:text-xs file:font-bold file:text-on-primary"
        name="${escapeHtml(name)}"
        type="file"
      />
      ${helpText ? `<p class="text-[11px] leading-5 text-on-surface-variant/60">${escapeHtml(helpText)}</p>` : ''}
    </label>
  `;
}

function renderSelectField({ label, name, value = '', options = [], bind = '' }) {
    const attributes = [
        bind ? ['data-bind="', escapeHtml(bind), '"'].join('') : '',
        name ? ['name="', escapeHtml(name), '"'].join('') : '',
    ]
        .filter(Boolean)
        .join(' ');
    const optionMarkup = options
        .map(option =>
            [
                '<option value="',
                escapeHtml(option.value),
                '" ',
                String(option.value) === String(value) ? 'selected' : '',
                '>',
                escapeHtml(option.label),
                '</option>',
            ].join(''),
        )
        .join('');

    return [
        '<label class="block space-y-2">',
        '<span class="block text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">',
        escapeHtml(label),
        '</span>',
        '<select class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container" ',
        attributes,
        '>',
        optionMarkup,
        '</select></label>',
    ].join('');
}

function renderError(error) {
    if (!error) {
        return '';
    }

    return `
    <div class="border border-error/20 bg-error-container/20 px-4 py-3 text-sm text-error">
      <div class="font-body text-xs font-bold uppercase tracking-[0.18em]">${escapeHtml(
          error.code || 'Request failed',
      )}</div>
      <div class="mt-1 text-on-surface">${escapeHtml(error.message)}</div>
    </div>
  `;
}

function renderDatabaseDiscoverySettings(modal) {
    return `
      <details class="border border-outline-variant/15 bg-surface-container-low" ${modal.scanStatus === 'idle' ? 'open' : ''}>
        <summary class="cursor-pointer px-4 py-3 font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-primary-container">Scan settings</summary>
        <div class="grid gap-3 border-t border-outline-variant/10 px-4 py-4 md:grid-cols-2 xl:grid-cols-3">
          ${(modal.locations ?? []).map(location => `
            <label class="standard-checkbox">
              <input data-bind="database-discovery-location" data-location-key="${escapeHtml(location.key)}" type="checkbox" ${modal.selectedLocationKeys.includes(location.key) ? 'checked' : ''} />
              <span class="min-w-0"><span class="block text-xs font-bold">${escapeHtml(location.label)}</span><span class="block truncate font-mono text-[9px] text-on-surface-variant/55" title="${escapeHtml(location.path)}">${escapeHtml(location.path)}</span></span>
            </label>
          `).join('')}
          <label class="standard-checkbox">
            <input data-bind="database-discovery-field" data-field="showAlreadyConnected" type="checkbox" ${modal.showAlreadyConnected ? 'checked' : ''} />
            <span class="text-xs font-bold">Show already connected databases</span>
          </label>
        </div>
        <div class="border-t border-outline-variant/10 px-4 py-3">
          <div class="flex flex-wrap items-center gap-2">
            <button class="standard-button" data-action="add-database-discovery-directory" type="button"><span class="material-symbols-outlined text-sm">create_new_folder</span>Add custom directory</button>
            ${(modal.customDirectories ?? []).map(directory => `
              <span class="inline-flex max-w-full items-center gap-2 border border-outline-variant/15 bg-surface-container-lowest px-2 py-1 font-mono text-[10px]">
                <span class="truncate" title="${escapeHtml(directory)}">${escapeHtml(directory)}</span>
                <button data-action="remove-database-discovery-directory" data-directory-path="${escapeHtml(directory)}" type="button" aria-label="Remove directory"><span class="material-symbols-outlined text-sm">close</span></button>
              </span>
            `).join('')}
          </div>
        </div>
      </details>
    `;
}

function renderDatabaseDiscoveryFilters(modal) {
    const sources = [...new Set((modal.results ?? []).map(item => item.sourceDirectory).filter(Boolean))];
    return `
      <div class="grid gap-2 border border-outline-variant/10 bg-surface-container-low p-3 md:grid-cols-2 xl:grid-cols-4">
        <input class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors placeholder:text-on-surface-variant/35 focus:border-primary-container" data-bind="database-discovery-field" data-field="search" placeholder="Search name, app or path" type="search" value="${escapeHtml(modal.search ?? '')}" />
        <select class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container" data-bind="database-discovery-field" data-field="sourceDirectory">
          <option value="all">All locations</option>
          ${sources.map(source => `<option value="${escapeHtml(source)}" ${modal.sourceDirectory === source ? 'selected' : ''}>${escapeHtml(source)}</option>`).join('')}
        </select>
        <select class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container" data-bind="database-discovery-field" data-field="sortBy">
          ${[
              ['modifiedAt', 'Modified'], ['sizeBytes', 'File size'], ['applicationName', 'App'], ['name', 'Database name'], ['path', 'Path'],
          ].map(([value, label]) => `<option value="${value}" ${modal.sortBy === value ? 'selected' : ''}>Sort: ${label}</option>`).join('')}
        </select>
        <select class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container" data-bind="database-discovery-field" data-field="sortDirection"><option value="desc" ${modal.sortDirection === 'desc' ? 'selected' : ''}>Descending</option><option value="asc" ${modal.sortDirection === 'asc' ? 'selected' : ''}>Ascending</option></select>
        <label class="standard-checkbox"><input data-bind="database-discovery-field" data-field="writableOnly" type="checkbox" ${modal.writableOnly ? 'checked' : ''}/><span>Writable only</span></label>
        <label class="standard-checkbox"><input data-bind="database-discovery-field" data-field="walOnly" type="checkbox" ${modal.walOnly ? 'checked' : ''}/><span>WAL only</span></label>
        <label class="standard-checkbox"><input data-bind="database-discovery-field" data-field="recentOnly" type="checkbox" ${modal.recentOnly ? 'checked' : ''}/><span>Modified in 7 days</span></label>
        <span class="grid grid-cols-2 gap-2"><input class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors placeholder:text-on-surface-variant/35 focus:border-primary-container" data-bind="database-discovery-field" data-field="minSizeMb" min="0" placeholder="Min MB" type="number" value="${escapeHtml(modal.minSizeMb ?? '')}"/><input class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors placeholder:text-on-surface-variant/35 focus:border-primary-container" data-bind="database-discovery-field" data-field="maxSizeMb" min="0" placeholder="Max MB" type="number" value="${escapeHtml(modal.maxSizeMb ?? '')}"/></span>
      </div>
    `;
}

function renderDiscoveredDatabaseRow(item, selectedIds, activeId) {
    const selected = selectedIds.has(item.id);
    return `
      <article class="border ${activeId === item.id ? 'border-primary-container/35 bg-surface-container-high' : 'border-outline-variant/10 bg-surface-container-lowest'} px-3 py-3 ${item.isAlreadyConnected ? 'opacity-50' : ''}">
        <div class="flex items-start gap-3">
          <input class="m-0 rounded-none border-outline bg-surface-container-lowest text-primary-container focus:ring-primary-container" aria-label="Select ${escapeHtml(item.name)}" data-bind="discovered-database-selection" data-result-id="${escapeHtml(item.id)}" type="checkbox" ${selected ? 'checked' : ''} ${item.isAlreadyConnected ? 'disabled' : ''}/>
          <button class="min-w-0 flex-1 text-left" data-action="preview-discovered-database" data-result-id="${escapeHtml(item.id)}" type="button">
            <span class="block truncate text-sm font-black text-on-surface">${escapeHtml(item.name)}</span>
            <span class="mt-1 block text-xs text-primary-container">${escapeHtml(item.applicationName ?? 'Unknown application')}</span>
          </button>
          <span class="font-mono text-[9px] font-bold uppercase ${item.isAlreadyConnected ? 'text-on-surface-variant' : 'text-primary-container'}">${item.isAlreadyConnected ? 'Already connected' : 'Importable'}</span>
        </div>
        <p class="mt-2 break-all font-mono text-[10px] leading-5 text-on-surface-variant/70" title="${escapeHtml(item.path)}">${escapeHtml(item.path)}</p>
        <div class="mt-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[9px] uppercase text-on-surface-variant/55">
          <span>${escapeHtml(formatBytes(item.sizeBytes))}</span><span>${escapeHtml(formatDateTime(item.modifiedAt))}</span><span>${item.isWritable ? 'Writable' : 'Read only'}</span>${item.hasWal ? '<span class="text-primary-container">WAL active</span>' : ''}
        </div>
        <div class="mt-2 flex gap-2"><button class="standard-button min-h-7 px-2" data-action="reveal-discovered-database" data-result-id="${escapeHtml(item.id)}" type="button">Reveal in Finder</button><button class="standard-button min-h-7 px-2" data-action="copy-discovered-database-path" data-result-id="${escapeHtml(item.id)}" type="button">Copy path</button></div>
      </article>
    `;
}

function renderDiscoveredDatabasePreview(modal) {
    const item = (modal.results ?? []).find(result => result.id === modal.selectedResultId);
    if (!item) {
        return '<div class="flex h-full items-center justify-center px-6 text-center text-sm text-on-surface-variant/50">Select a database to inspect its schema read-only.</div>';
    }
    const permissions = `${item.isReadable ? 'Readable' : 'Not readable'} · ${item.isWritable ? 'Writable' : 'Read only'}`;
    return `
      <div class="custom-scrollbar h-full overflow-auto p-4">
        <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-primary-container">Read-only preview</div>
        <h3 class="mt-2 text-xl font-black text-on-surface">${escapeHtml(item.name)}</h3>
        <p class="mt-2 break-all font-mono text-[10px] leading-5 text-on-surface-variant/70">${escapeHtml(item.path)}</p>
        <dl class="mt-4 grid grid-cols-2 gap-3 text-xs">
          <div><dt class="text-on-surface-variant/50">Application</dt><dd class="mt-1 font-bold">${escapeHtml(item.applicationName ?? 'Unknown')}</dd></div>
          <div><dt class="text-on-surface-variant/50">Bundle ID</dt><dd class="mt-1 break-all font-bold">${escapeHtml(item.bundleIdentifier ?? 'Unknown')}</dd></div>
          <div><dt class="text-on-surface-variant/50">Database size</dt><dd class="mt-1 font-bold">${escapeHtml(formatBytes(item.sizeBytes))}</dd></div>
          <div><dt class="text-on-surface-variant/50">Modified</dt><dd class="mt-1 font-bold">${escapeHtml(formatDateTime(item.modifiedAt))}</dd></div>
          <div><dt class="text-on-surface-variant/50">Permissions</dt><dd class="mt-1 font-bold">${escapeHtml(permissions)}</dd></div>
          <div><dt class="text-on-surface-variant/50">Sidecars</dt><dd class="mt-1 font-bold">WAL ${item.hasWal ? 'yes' : 'no'} · SHM ${item.hasShm ? 'yes' : 'no'}</dd></div>
          <div><dt class="text-on-surface-variant/50">Likely in use</dt><dd class="mt-1 font-bold">${item.likelyInUse ? 'Yes' : 'No'}</dd></div>
          <div><dt class="text-on-surface-variant/50">SQLite version</dt><dd class="mt-1 font-bold">${escapeHtml(item.sqliteVersion ?? 'Not inspected')}</dd></div>
        </dl>
        ${modal.previewLoading ? '<div class="mt-5 text-sm text-primary-container">Loading schema preview...</div>' : ''}
        ${item.previewStatus === 'failed' ? `<div class="mt-5 border border-error/20 bg-error-container/10 px-3 py-3 text-xs text-error">${escapeHtml(item.previewError)}</div>` : ''}
        ${item.previewStatus === 'loaded' ? `<div class="mt-5"><div class="font-mono text-[10px] uppercase text-on-surface-variant/50">Tables (${escapeHtml(String(item.tableCount ?? 0))})</div><div class="mt-2 flex flex-wrap gap-2">${(item.tableNames ?? []).map(name => `<span class="border border-outline-variant/15 px-2 py-1 font-mono text-[10px]">${escapeHtml(name)}</span>`).join('') || '<span class="text-xs text-on-surface-variant/55">No user tables</span>'}</div></div>` : ''}
      </div>
    `;
}

export function renderDatabaseDiscoveryForm(modal, state) {
    modal = {
        customDirectories: [],
        locations: [],
        progress: {
            alreadyConnectedCount: 0,
            currentPath: '',
            scannedFiles: 0,
        },
        results: [],
        selectedIds: [],
        selectedLocationKeys: [],
        sortBy: 'modifiedAt',
        sortDirection: 'desc',
        sourceDirectory: 'all',
        ...modal,
    };
    const search = String(modal.search ?? '').trim().toLocaleLowerCase('en-US');
    const minBytes = Number(modal.minSizeMb) > 0 ? Number(modal.minSizeMb) * 1024 * 1024 : 0;
    const maxBytes = Number(modal.maxSizeMb) > 0 ? Number(modal.maxSizeMb) * 1024 * 1024 : Infinity;
    const recentCutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const direction = modal.sortDirection === 'asc' ? 1 : -1;
    const filtered = [...(modal.results ?? [])]
        .filter(item => {
            const haystack = `${item.name} ${item.applicationName ?? ''} ${item.path}`.toLocaleLowerCase('en-US');
            return (!search || haystack.includes(search))
                && (modal.sourceDirectory === 'all' || item.sourceDirectory === modal.sourceDirectory)
                && (!modal.writableOnly || item.isWritable)
                && (!modal.walOnly || item.hasWal)
                && (!modal.recentOnly || new Date(item.modifiedAt).getTime() >= recentCutoff)
                && item.sizeBytes >= minBytes && item.sizeBytes <= maxBytes;
        })
        .sort((left, right) => String(left[modal.sortBy] ?? '').localeCompare(String(right[modal.sortBy] ?? ''), undefined, { numeric: true, sensitivity: 'base' }) * direction);
    const selectedIds = new Set(modal.selectedIds ?? []);
    const selectedCount = selectedIds.size;
    if (modal.confirmingImport) {
        return `<div class="space-y-5"><div class="border border-primary-container/25 bg-primary-container/10 px-5 py-5"><p class="text-lg font-black">${escapeHtml(String(selectedCount))} databases will be added to Connections.</p><p class="mt-2 text-sm text-on-surface-variant/70">The original database files will not be copied or modified. Discovered application databases are added read-only.</p></div>${renderError(modal.error)}<div class="flex justify-between gap-3"><button class="standard-button" data-action="cancel-discovered-database-import" type="button">Back</button><button class="signature-button" data-action="execute-discovered-database-import" type="button" ${modal.submitting ? 'disabled' : ''}>${modal.submitting ? 'Importing...' : `Import ${selectedCount} databases`}</button></div></div>`;
    }

    const onlyConnected = !modal.results.length && modal.progress.alreadyConnectedCount > 0 && modal.scanStatus !== 'running';
    return `
      <div class="flex h-[min(72vh,52rem)] min-h-0 flex-col gap-3">
        <div class="border border-primary-container/20 bg-primary-container/10 px-4 py-3 text-xs text-on-surface"><strong>Local only.</strong> Scanning happens locally on this computer. No file information is uploaded.</div>
        ${renderDatabaseDiscoverySettings(modal)}
        ${modal.results.length ? renderDatabaseDiscoveryFilters(modal) : ''}
        <div class="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase text-on-surface-variant/60">
          <span>${modal.scanStatus === 'running' ? `Scanning · ${modal.progress.scannedFiles} files · ${modal.results.length} found` : modal.scanStatus === 'cancelled' ? 'Scan cancelled' : modal.scanStatus === 'completed' ? `Scan complete · ${modal.results.length} shown` : 'Scan not started'}${modal.progress.inaccessibleCount ? ` · ${modal.progress.inaccessibleCount} inaccessible skipped` : ''}</span>
          <span class="max-w-xl truncate" title="${escapeHtml(modal.progress.currentPath ?? '')}">${escapeHtml(modal.progress.currentPath ?? '')}</span>
        </div>
        ${renderError(modal.error)}
        <div class="grid min-h-0 flex-1 overflow-hidden border border-outline-variant/10 xl:grid-cols-[minmax(0,1.35fr)_minmax(20rem,0.65fr)]">
          <div class="custom-scrollbar min-h-0 overflow-auto bg-surface-container-low p-3">
            ${filtered.length ? `<div class="space-y-2">${filtered.map(item => renderDiscoveredDatabaseRow(item, selectedIds, modal.selectedResultId)).join('')}</div>` : `<div class="flex min-h-52 items-center justify-center px-5 text-center text-sm text-on-surface-variant/60">${onlyConnected ? `No new databases found.<br>${modal.progress.alreadyConnectedCount} SQLite databases were detected, but all are already connected.` : modal.scanStatus === 'running' ? 'Scanning for SQLite databases...' : 'No databases found for the current scan or filters.'}</div>`}
          </div>
          <aside class="min-h-0 border-l border-outline-variant/10 bg-surface-container-lowest">${renderDiscoveredDatabasePreview(modal)}</aside>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex gap-2"><button class="standard-button" data-action="select-all-discovered-databases" type="button" ${filtered.some(item => !item.isAlreadyConnected) ? '' : 'disabled'}>Select all</button><button class="standard-button" data-action="clear-discovered-database-selection" type="button" ${selectedCount ? '' : 'disabled'}>Clear selection</button></div>
          <div class="flex gap-2"><button class="standard-button" data-action="close-modal" type="button">Cancel</button>${modal.scanStatus === 'running' ? '<button class="standard-button" data-action="cancel-database-discovery-scan" type="button">Stop scan</button>' : ''}<button class="standard-button" data-action="start-database-discovery-scan" type="button" ${modal.submitting || !(modal.selectedLocationKeys.length || modal.customDirectories.length) ? 'disabled' : ''}>${modal.scanStatus === 'idle' ? 'Start scan' : 'Rescan'}</button><button class="signature-button" data-action="confirm-discovered-database-import" type="button" ${selectedCount ? '' : 'disabled'}>Import ${selectedCount} ${selectedCount === 1 ? 'database' : 'databases'}</button></div>
        </div>
      </div>
    `;
}

function openDatabasePathError(error) {
    switch (error?.code) {
        case 'NOT_FOUND':
        case 'FILE_NOT_FOUND':
            return 'File not found. Check the file name and folder or use Browse.';
        case 'VALIDATION_ERROR':
        case 'FILE_ACCESS_DENIED':
        case 'SQLITE_CANTOPEN':
        case 'SQLITE_INVALID_DATABASE':
            return error.message;
        default:
            return '';
    }
}

export function renderOpenConnectionForm(modal) {
    const draft = modal.draft ?? {};
    const pathError = openDatabasePathError(modal.error);
    return `
    <form class="space-y-5" data-form="open-connection">
      <fieldset class="min-w-0 space-y-5" ${modal.submitting ? 'disabled' : ''}>
        <div class="space-y-2">
          <label for="open-database-path" class="block text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
            SQLite File Path
          </label>
          <div class="flex items-stretch gap-2">
            ${renderTextInput({
                className: 'min-w-0 flex-1',
                dataAttributes: { openDatabasePath: true },
                id: 'open-database-path',
                name: 'path',
                placeholder: '/absolute/path/to/database.sqlite',
                value: draft.path,
                autofocus: Boolean(pathError),
                errorId: pathError ? 'open-database-path-error' : '',
            })}
            <button class="standard-button flex-none" data-action="choose-open-database-path" type="button">
              <span class="material-symbols-outlined text-sm">folder_open</span>
              <span data-open-database-path-button-label>Browse...</span>
            </button>
          </div>
          ${pathError ? `<p id="open-database-path-error" role="alert" class="break-words text-sm text-error">${escapeHtml(pathError)}</p>` : ''}
          <span class="block text-[11px] leading-5 text-on-surface-variant/60">
            Choose an existing SQLite file, or enter an absolute path manually.
          </span>
        </div>
        ${renderField({
            label: 'Label',
            name: 'label',
            placeholder: 'Optional display name',
            value: draft.label,
        })}
        ${renderCheckboxField({
            label: 'Open read-only',
            name: 'readOnly',
            checked: draft.readOnly,
            text: 'Open read-only',
        })}
      </fieldset>
      ${pathError ? '' : renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Cancel
        </button>
        <button
          class="standard-button"
          type="submit"
          ${modal.submitting ? 'disabled' : ''}
        >
          ${modal.submitting ? 'Opening...' : databaseActions.open.label}
        </button>
      </div>
    </form>
  `;
}

function renderEditConnectionTagEditor(modal, state) {
    const assignedTags = Array.isArray(modal.assignedTags) ? modal.assignedTags : [];
    const assignedKeys = new Set(assignedTags.map(tag => normalizeConnectionTagKey(tag.name)));
    const tagQuery = String(modal.tagQuery ?? '');
    const normalizedQuery = normalizeConnectionTagName(tagQuery);
    const queryKey = normalizeConnectionTagKey(normalizedQuery);
    const matchingTags = (state.connections.tags ?? [])
        .filter(tag => !assignedKeys.has(normalizeConnectionTagKey(tag.name)))
        .filter(tag => {
            if (!queryKey) {
                return true;
            }

            return normalizeConnectionTagKey(tag.name).includes(queryKey);
        })
        .slice(0, 6);
    const exactMatch = (state.connections.tags ?? []).some(tag => normalizeConnectionTagKey(tag.name) === queryKey);
    const canCreate = Boolean(normalizedQuery && !exactMatch);
    const assignedMarkup = assignedTags.length
        ? assignedTags
              .map(
                  tag => `
                    <span class="connection-edit-tag-chip">
                      <span class="connection-edit-tag-chip__label">${escapeHtml(tag.name)}</span>
                      <button
                        aria-label="Remove ${escapeHtml(tag.name)} tag"
                        class="connection-edit-tag-chip__remove"
                        data-action="remove-edit-connection-tag"
                        data-tag-name="${escapeHtml(tag.name)}"
                        type="button"
                        title="Remove tag"
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                      <input name="tags" type="hidden" value="${escapeHtml(tag.name)}" />
                    </span>
                  `,
              )
              .join('')
        : '<div class="connection-edit-tags__empty">NO_TAGS_ASSIGNED</div>';
    const matchMarkup = matchingTags
        .map(
            tag => `
              <button
                class="connection-edit-tag-option"
                data-action="add-edit-connection-tag"
                data-tag-name="${escapeHtml(tag.name)}"
                type="button"
              >
                <span>${escapeHtml(tag.name)}</span>
                <span>${escapeHtml(String(tag.connectionCount ?? 0))}</span>
              </button>
            `,
        )
        .join('');

    return `
      <div class="connection-edit-tags">
        <div class="connection-edit-tags__label">Tags</div>
        <div class="connection-edit-tags__assigned">
          ${assignedMarkup}
        </div>
        <label class="connection-edit-tags__input-shell">
          <span class="sr-only">Add or create tag</span>
          <input
            autocomplete="off"
            class="control-input connection-edit-tags__input"
            data-bind="edit-connection-tag-query"
            maxlength="${MAX_CONNECTION_TAG_NAME_LENGTH}"
            placeholder="ADD_OR_CREATE_TAG..."
            spellcheck="false"
            type="text"
            value="${escapeHtml(tagQuery)}"
          />
        </label>
        ${
            modal.tagError
                ? `<div class="connection-edit-tags__error">${escapeHtml(modal.tagError)}</div>`
                : ''
        }
        <div class="connection-edit-tag-options">
          ${
              matchMarkup
                  ? `<div class="connection-edit-tag-options__section">MATCHING_TAGS</div>${matchMarkup}`
                  : ''
          }
          ${
              canCreate
                  ? `
                    <div class="connection-edit-tag-options__section">CREATE_NEW</div>
                    <button
                      class="connection-edit-tag-option connection-edit-tag-option--create"
                      data-action="create-edit-connection-tag"
                      data-edit-connection-tag-primary
                      data-tag-name="${escapeHtml(normalizedQuery)}"
                      type="button"
                    >
                      <span>CREATE "${escapeHtml(normalizedQuery)}"</span>
                    </button>
                  `
                  : ''
          }
        </div>
      </div>
    `;
}

function renderEditConnectionForm(modal, state) {
    const connection = modal.connection ?? {};

    return `
    <form class="space-y-5" data-form="edit-connection">
      <input name="connectionId" type="hidden" value="${escapeHtml(connection.id ?? '')}" />
      ${renderField({
          label: 'SQLite File Path',
          name: 'path',
          placeholder: '/absolute/path/to/database.sqlite',
          value: connection.path ?? '',
      })}
      ${renderField({
          label: 'Label',
          name: 'label',
          placeholder: 'Optional display name',
          value: connection.label ?? '',
      })}
      <div class="space-y-3">
        <span class="block text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Database Icon
        </span>
        <div class="flex flex-wrap items-center gap-4 border border-outline-variant/10 bg-surface-container-lowest px-4 py-4">
          ${renderConnectionLogo(connection, {
              containerClass:
                  'flex h-16 w-16 items-center justify-center overflow-hidden border border-outline-variant/20 bg-surface-container-highest',
              imageClassName: 'h-full w-full object-cover',
              iconClassName: 'text-2xl text-primary-container',
          })}
          <div class="min-w-0 flex-1">
            ${renderFileField({
                label: 'Upload image',
                name: 'logoFile',
                accept: '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp',
                helpText: 'Allowed formats: PNG, JPG, WEBP.',
            })}
            ${
                connection.logoUrl
                    ? renderCheckboxField({
                          label: 'Reset icon',
                          name: 'clearLogo',
                          text: 'Use the default icon again',
                      })
                    : ''
            }
          </div>
        </div>
      </div>
      ${renderCheckboxField({
          label: 'Open read-only',
          name: 'readOnly',
          checked: Boolean(connection.readOnly),
          text: 'Open read-only',
      })}
      ${renderEditConnectionTagEditor(modal, state)}
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Cancel
        </button>
        <button
          class="standard-button"
          type="submit"
        >
          ${modal.submitting ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </form>
  `;
}

export function renderCreateDatabaseForm(modal) {
    return `
    <form class="space-y-5" data-form="create-connection">
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          New SQLite File Path
        </span>
        <span class="flex items-stretch gap-2">
          ${renderTextInput({
              className: 'min-w-0 flex-1',
              dataAttributes: { createDatabasePath: true },
              name: 'path',
              placeholder: '/absolute/path/to/new-database.sqlite',
          })}
          <button
            class="standard-button flex-none"
            data-action="choose-create-database-path"
            type="button"
          >
            <span class="material-symbols-outlined text-sm">folder_open</span>
            <span data-create-database-path-button-label>Browse...</span>
          </button>
        </span>
        <span class="block text-[11px] leading-5 text-on-surface-variant/60">
          Choose a folder and filename, or enter an absolute path manually.
        </span>
      </label>
      ${renderField({
          label: 'Label',
          name: 'label',
          placeholder: 'Optional display name',
      })}
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Cancel
        </button>
        <button
          class="standard-button"
          type="submit"
        >
          ${modal.submitting ? 'Creating...' : databaseActions.create.label}
        </button>
      </div>
    </form>
  `;
}

function renderImportTargetOptions(state) {
    const recentOptions = state.connections.recent
        .map(connection =>
            [
                '<option value="',
                escapeHtml(connection.id),
                '">',
                escapeHtml(connection.label),
                ' • ',
                escapeHtml(truncateMiddle(connection.path, 42)),
                '</option>',
            ].join(''),
        )
        .join('');
    const activeOption = state.connections.active ? '<option value="active">Use active database</option>' : '';
    const recentModeOption = state.connections.recent.length
        ? '<option value="recent">Use recent connection</option>'
        : '';
    const recentConnectionSelect = state.connections.recent.length
        ? [
              '<label class="block space-y-2">',
              '<span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Recent Connection</span>',
              '<select class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container" name="targetConnectionId">',
              recentOptions,
              '</select></label>',
          ].join('')
        : '';

    return [
        '<label class="block space-y-2">',
        '<span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Import Target</span>',
        '<select class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container" name="targetMode">',
        activeOption,
        recentModeOption,
        '<option value="create">Create new database from dump</option>',
        '<option value="path">Open explicit target path</option>',
        '</select></label>',
        recentConnectionSelect,
        renderField({
            label: 'Target Path',
            name: 'targetPath',
            placeholder: '/absolute/path/to/target.sqlite',
        }),
        renderField({
            label: 'Target Label',
            name: 'label',
            placeholder: 'Optional display name',
        }),
    ].join('');
}

function renderImportSqlForm(modal, state) {
    return `
    <form class="space-y-5" data-form="import-sql">
      ${renderField({
          label: 'SQL Dump Path',
          name: 'sqlFilePath',
          placeholder: '/absolute/path/to/dump.sql',
      })}
      ${renderImportTargetOptions(state)}
      <p class="text-[11px] leading-6 text-on-surface-variant/60">
        Use an absolute filesystem path. Browsers do not expose local file paths, so SQLite Hub imports by
        explicit path instead of file upload.
      </p>
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Cancel
        </button>
        <button
          class="standard-button"
          type="submit"
        >
          ${modal.submitting ? 'Importing...' : 'Import SQL Dump'}
        </button>
      </div>
    </form>
  `;
}

function renderCreateBackupForm(modal) {
    return `
    <form class="space-y-5" data-form="create-backup">
      ${renderField({
          label: 'Name',
          name: 'name',
          placeholder: 'Manual backup',
          value: modal.name ?? '',
      })}
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Notes</span>
        <textarea
          class="control-input min-h-28 w-full resize-y border border-outline-variant/20 bg-surface-container-lowest px-3 py-3 text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
          name="notes"
          placeholder="Optional backup notes"
        >${escapeHtml(modal.notes ?? '')}</textarea>
      </label>
      <input name="type" type="hidden" value="${escapeHtml(modal.backupType ?? 'manual')}" />
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
        <button class="signature-button" type="submit" ${modal.submitting ? 'disabled' : ''}>
          <span class="material-symbols-outlined text-sm">inventory_2</span>
          ${modal.submitting ? 'Creating...' : 'Create backup'}
        </button>
      </div>
    </form>
  `;
}

function renderDeleteBackupForm(modal) {
    return [
        '<form class="space-y-5" data-form="delete-backup-confirm"><div class="space-y-3">',
        '<p class="text-sm leading-6 text-on-surface-variant/70">Delete this managed backup and remove its backup file from disk.</p>',
        '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">',
        escapeHtml(modal.backupName ?? 'Backup'),
        modal.fileName ? ` // ${escapeHtml(modal.fileName)}` : '',
        '</div></div>',
        renderError(modal.error),
        '<div class="flex items-center justify-between gap-3 pt-2">',
        '<button class="standard-button" data-action="close-modal" type="button">Cancel</button>',
        '<button class="delete-button" type="submit">',
        '<span class="material-symbols-outlined text-sm">delete</span>',
        modal.submitting ? 'Deleting...' : 'Delete Backup',
        '</button></div></form>',
    ].join('');
}

function renderEditBackupForm(modal) {
    return `
    <form class="space-y-5" data-form="edit-backup">
      <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3">
        <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/55">Primary Key</div>
        <div class="mt-2 font-mono text-[10px] uppercase tracking-[0.12em] text-on-surface/80">
          ${escapeHtml(modal.backupId ?? 'n/a')}
        </div>
      </div>
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Name</span>
        <input
          class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest px-3 py-3 text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
          name="name"
          placeholder="Backup name"
          required
          value="${escapeHtml(modal.backupName ?? 'Backup')}"
        />
      </label>
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Notes</span>
        <textarea
          class="control-input min-h-36 w-full resize-y border border-outline-variant/20 bg-surface-container-lowest px-3 py-3 text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
          name="notes"
          placeholder="Optional backup notes" style="height: 160px"
        >${escapeHtml(modal.notes ?? '')}</textarea>
      </label>
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
        <button class="signature-button" type="submit" ${modal.submitting ? 'disabled' : ''}>
          <span class="material-symbols-outlined text-sm">save</span>
          ${modal.submitting ? 'Saving...' : 'Save backup'}
        </button>
      </div>
    </form>
  `;
}

function renderTransactionSwitchModal(modal, sqlBusy) {
    const closing = modal.operation === 'remove';
    const action = closing ? 'Close' : 'Switch';
    const destination = closing
        ? 'closing this connection'
        : `switching to <strong>${escapeHtml(modal.targetName || 'another database')}</strong>`;
    const disabled = modal.submitting || sqlBusy ? 'disabled' : '';

    return `
    <div class="space-y-5" data-transaction-switch>
      <p class="break-words text-sm leading-7 text-on-surface">
        Finish the transaction on <strong>${escapeHtml(modal.databaseName || 'the active database')}</strong>
        before ${destination}.
      </p>
      <p class="text-sm leading-7 text-on-surface-variant">
        Commit saves all pending changes. Rollback discards them. Cancel keeps the transaction open.
      </p>
      ${renderError(modal.error)}
      <div class="flex flex-wrap items-center gap-2 pt-2">
        <button class="standard-button" data-action="close-modal" type="button" autofocus ${modal.submitting ? 'disabled' : ''}>
          Cancel
        </button>
        <button class="standard-button" data-action="resolve-transaction-switch" data-resolution="rollback" type="button" ${disabled}>
          Rollback &amp; ${action}
        </button>
        <button class="standard-button" data-action="resolve-transaction-switch" data-resolution="commit" type="button" ${disabled}>
          Commit &amp; ${action}
        </button>
      </div>
    </div>
  `;
}

function renderBackupSafetyForm(modal) {
    if (modal.kind !== 'backup-safety') return '';
    const description =
        modal.description ||
        'This operation may change or remove data or database structures. Creating a backup allows you to restore the current state if something goes wrong.';

    return `
    <div class="space-y-5">
      <p class="text-sm leading-7 text-on-surface-variant/70">
        ${escapeHtml(description)}
      </p>
      ${modal.operation === 'restore' ? `
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="break-words font-bold text-on-surface">${escapeHtml(modal.backupName)}</div>
            ${modal.latestVerifiedBackup?.id === modal.backupId ? '' : `
              <div class="text-xs text-on-surface-variant">Created ${escapeHtml(formatDateTime(modal.backupCreatedAt))}</div>
            `}
          </div>
          <button class="standard-button" data-action="preview-restore-backup" type="button"
                  ${modal.fromPreview ? 'autofocus' : ''} ${modal.submitting ? 'disabled' : ''}>Preview changes</button>
        </div>
        ${modal.backupSourcePath && modal.backupSourcePath !== modal.restoreTargetPath ? `
          <p role="alert" class="break-words text-sm text-error">
            This backup was created from a different file.
            Restoring it will replace <strong>${escapeHtml(modal.restoreTargetPath)}</strong>
            with data from <strong>${escapeHtml(modal.backupSourcePath)}</strong>.
          </p>
        ` : ''}
      ` : ''}
      ${renderBackupAge(modal)}
      <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3">
        <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/55">Safety Backup</div>
        <div class="mt-2 font-body text-sm font-black uppercase text-on-surface">${escapeHtml(
            modal.backupNameBeforeOperation ?? modal.backupName ?? 'Before operation',
        )}</div>
      </div>
      ${renderError(modal.error)}
      <div class="backup-safety-actions pt-2">
        <button class="standard-button" data-action="backup-safety-cancel" type="button" ${modal.fromPreview ? '' : 'autofocus'} ${modal.submitting ? 'disabled' : ''}>
          Cancel
        </button>
        <button class="delete-button" data-action="backup-safety-continue" type="button" ${modal.submitting ? 'disabled' : ''}>
          <span class="material-symbols-outlined text-sm">warning</span>
          Continue without backup
        </button>
        <button class="signature-button" data-action="backup-safety-create" type="button" ${modal.submitting ? 'disabled' : ''}>
          <span class="material-symbols-outlined text-sm">inventory_2</span>
          ${modal.submitting ? 'Working...' : 'Create backup and continue'}
        </button>
      </div>
    </div>
  `;
}

function renderTypeGenerationSelect({ label, field, value, options = [] }) {
    return renderSelectField({
        label,
        name: field,
        value,
        bind: 'type-generation-field',
        options,
    }).replace('<select ', `<select data-type-generation-field="${escapeHtml(field)}" `);
}

function renderTypeGenerationCheckbox({ label, field, checked }) {
    return `
      <label class="standard-checkbox">
        <input
          ${checked ? 'checked' : ''}
          data-bind="type-generation-field"
          data-type-generation-field="${escapeHtml(field)}"
          type="checkbox"
        />
        <span>${escapeHtml(label)}</span>
      </label>
    `;
}

function renderTypeGenerationCodePreview(code) {
    const text = String(code ?? '');
    const normalized =
        text.includes('\n') || text.includes('\\n')
            ? text.replace(/\\n/g, '\n')
            : text
                  .replace(/\{\s*/g, '{\n  ')
                  .replace(/;\s*/g, ';\n  ')
                  .replace(/\s*\}\s*$/g, '\n}');

    return normalized
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map(line => `<span class="block whitespace-pre">${line ? escapeHtml(line) : '&nbsp;'}</span>`)
        .join('');
}

export function renderGenerateTypesForm(modal) {
    const options = modal.options ?? {};
    const result = modal.result ?? {};
    const target = modal.target ?? 'typescript';
    const isAllTables = modal.scope === 'all';
    const fileCount = result.files?.length ?? modal.tableNames?.length ?? 0;
    const subjectLabel = isAllTables
        ? `all ${fileCount || ''} tables`.replace(/\s+/g, ' ').trim()
        : `the schema of "${modal.tableName ?? ''}"`;
    const downloadLabel = result.files?.length ? 'Download Files' : 'Download';

    return `
    <div class="space-y-5">
      <p class="text-sm leading-6 text-on-surface-variant/70">
        Generate application types from ${escapeHtml(subjectLabel)}.
      </p>
      <div class="grid gap-5 xl:grid-cols-[24rem_minmax(0,1fr)]">
        <div class="min-w-0 space-y-4">
          <div class="space-y-4">
            ${renderTypeGenerationSelect({
                label: 'Target',
                field: 'target',
                value: target,
                options: [
                    { value: 'typescript', label: 'TypeScript' },
                    { value: 'rust', label: 'Rust' },
                    { value: 'kotlin', label: 'Kotlin' },
                    { value: 'swift', label: 'Swift' },
                    { value: 'go', label: 'Go' },
                ],
            })}
            ${renderTypeGenerationSelect({
                label: 'Property naming',
                field: 'propertyNaming',
                value: options.propertyNaming ?? 'camel',
                options: [
                    { value: 'preserve', label: 'Preserve' },
                    { value: 'camel', label: 'camelCase' },
                    { value: 'pascal', label: 'PascalCase' },
                    { value: 'snake', label: 'snake_case' },
                ],
            })}
            ${renderTypeGenerationSelect({
                label: 'Nullable handling',
                field: 'nullableMode',
                value: options.nullableMode ?? 'native',
                options: [
                    { value: 'native', label: 'Native' },
                    { value: 'optional', label: 'Optional (TypeScript)' },
                ],
            })}
            ${
                target === 'typescript'
                    ? renderTypeGenerationSelect({
                          label: 'JSON type',
                          field: 'jsonType',
                          value: options.jsonType ?? 'unknown',
                          options: [
                              { value: 'unknown', label: 'unknown' },
                              { value: 'record', label: 'Record<string, unknown>' },
                              { value: 'json-value', label: 'JsonValue' },
                          ],
                      })
                    : ''
            }
          </div>
          <div class="grid gap-2">
            ${renderTypeGenerationCheckbox({
                label: 'Export declaration',
                field: 'exportDeclaration',
                checked: options.exportDeclaration !== false,
            })}
            ${renderTypeGenerationCheckbox({
                label: 'Include default values as comments',
                field: 'includeDefaultsAsComments',
                checked: Boolean(options.includeDefaultsAsComments),
            })}
            ${renderTypeGenerationCheckbox({
                label: 'Include generated columns',
                field: 'includeGeneratedColumns',
                checked: options.includeGeneratedColumns !== false,
            })}
            ${renderTypeGenerationCheckbox({
                label: 'Include hidden columns',
                field: 'includeHiddenColumns',
                checked: Boolean(options.includeHiddenColumns),
            })}
          </div>
        </div>
        <div class="min-w-0 space-y-3">
          <div class="flex items-center justify-between gap-3">
            <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-primary-container">Code Preview</div>
            <div class="truncate font-mono text-[10px] uppercase tracking-[0.16em] text-on-surface-variant/45">
              ${escapeHtml(result.fileName ?? '')}
            </div>
          </div>
          ${
              result.files?.length
                  ? `<div class="flex flex-wrap gap-2">${result.files
                        .map(
                            file =>
                                `<span class="border border-outline-variant/20 bg-surface-highest px-2 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-on-surface-variant/70">${escapeHtml(
                                    file.fileName ?? file.tableName ?? 'types',
                                )}</span>`,
                        )
                        .join('')}</div>`
                  : ''
          }
          <pre class="type-generation-code-preview custom-scrollbar border border-outline-variant/10 bg-surface-container-lowest px-4 py-4 font-mono text-xs leading-6 text-on-surface"><code>${renderTypeGenerationCodePreview(
              modal.loading ? 'Generating...' : (result.code ?? ''),
          )}</code></pre>
          ${renderError(modal.error)}
        </div>
      </div>
      <div class="flex items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
        <div class="flex items-center gap-2">
          <button class="standard-button" data-action="copy-generated-types" type="button" ${
              result.code ? '' : 'disabled'
          }>
            <span class="material-symbols-outlined text-sm">content_copy</span>
            Copy Code
          </button>
          <button class="signature-button" data-action="download-generated-types" type="button" ${
              result.code ? '' : 'disabled'
          }>
            <span class="material-symbols-outlined text-sm">download</span>
            ${escapeHtml(downloadLabel)}
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderSyntheticGeneratorOptions(value) {
    return SYNTHETIC_GENERATOR_TYPES.map(
        type =>
            `<option value="${escapeHtml(type.value)}" ${String(type.value) === String(value) ? 'selected' : ''}>${escapeHtml(
                type.label,
            )}</option>`,
    ).join('');
}

function renderSyntheticOptionInput({
    columnName,
    option,
    type = 'text',
    value = '',
    min = null,
    max = null,
    step = null,
    placeholder = '',
}) {
    const attributes = [
        `class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"`,
        placeholder ? `aria-label="${escapeHtml(placeholder)}"` : '',
        `data-bind="generate-data-mapping"`,
        `data-column-name="${escapeHtml(columnName)}"`,
        `data-field="${escapeHtml(option)}"`,
        placeholder ? `placeholder="${escapeHtml(placeholder)}"` : '',
        `type="${escapeHtml(type)}"`,
        `value="${escapeHtml(value)}"`,
        min !== null ? `min="${escapeHtml(min)}"` : '',
        max !== null ? `max="${escapeHtml(max)}"` : '',
        step !== null ? `step="${escapeHtml(step)}"` : '',
    ].filter(Boolean);

    return `<input ${attributes.join(' ')} />`;
}

function renderSyntheticOptionSelect({ columnName, option, value = '', options = [] }) {
    return `
      <select
        class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
        data-bind="generate-data-mapping"
        data-column-name="${escapeHtml(columnName)}"
        data-field="${escapeHtml(option)}"
      >
        ${options
            .map(
                item =>
                    `<option value="${escapeHtml(item.value)}" ${String(item.value) === String(value) ? 'selected' : ''}>${escapeHtml(
                        item.label,
                    )}</option>`,
            )
            .join('')}
      </select>
    `;
}

function renderSyntheticMappingOptions(mapping) {
    const options = mapping.options ?? {};
    const columnName = mapping.columnName;

    switch (mapping.generator) {
        case 'static':
            return renderSyntheticOptionInput({
                columnName,
                option: 'value',
                value: options.value ?? '',
                placeholder: 'Value',
            });
        case 'randomInteger':
            return `
              <div class="synthetic-generator-options-grid synthetic-generator-options-grid--two">
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'min',
                    type: 'number',
                    value: options.min ?? 1,
                    step: 1,
                    placeholder: 'Min',
                })}
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'max',
                    type: 'number',
                    value: options.max ?? 1000,
                    step: 1,
                    placeholder: 'Max',
                })}
              </div>
            `;
        case 'randomDecimal':
            return `
              <div class="synthetic-generator-options-grid synthetic-generator-options-grid--three">
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'min',
                    type: 'number',
                    value: options.min ?? 0,
                    step: '0.01',
                    placeholder: 'Min',
                })}
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'max',
                    type: 'number',
                    value: options.max ?? 1000,
                    step: '0.01',
                    placeholder: 'Max',
                })}
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'decimals',
                    type: 'number',
                    value: options.decimals ?? 2,
                    min: 0,
                    max: 8,
                    step: 1,
                    placeholder: 'Decimals',
                })}
              </div>
            `;
        case 'boolean':
            return renderSyntheticOptionInput({
                columnName,
                option: 'trueProbability',
                type: 'number',
                value: options.trueProbability ?? 50,
                min: 0,
                max: 100,
                step: 1,
                placeholder: 'True %',
            });
        case 'timestamp':
            return `
              <div class="synthetic-generator-options-grid synthetic-generator-options-grid--timestamp">
                ${renderSyntheticOptionSelect({
                    columnName,
                    option: 'range',
                    value: options.range ?? 'last30',
                    options: [
                        { value: 'last30', label: 'Last 30 days' },
                        { value: 'last365', label: 'Last 365 days' },
                        { value: 'custom', label: 'Custom' },
                    ],
                })}
                ${
                    options.range === 'custom'
                        ? `${renderSyntheticOptionInput({
                              columnName,
                              option: 'from',
                              type: 'datetime-local',
                              value: options.from ?? '',
                              placeholder: 'From',
                          })}
                          ${renderSyntheticOptionInput({
                              columnName,
                              option: 'to',
                              type: 'datetime-local',
                              value: options.to ?? '',
                              placeholder: 'To',
                          })}`
                        : ''
                }
              </div>
            `;
        case 'oneOf':
            return renderSyntheticOptionInput({
                columnName,
                option: 'values',
                value: options.values ?? '',
                placeholder: 'Comma values',
            });
        case 'skip':
        default:
            return `<span class="font-mono text-[10px] uppercase tracking-[0.16em] text-on-surface-variant/45">No options</span>`;
    }
}

function formatSyntheticPreviewValue(value) {
    if (value === null || value === undefined) {
        return 'NULL';
    }

    if (typeof value === 'object') {
        return JSON.stringify(value);
    }

    return String(value);
}

function renderSyntheticPreview(modal) {
    const rows = (modal.previewRows ?? []).slice(0, 3);
    const columns = modal.previewColumns?.length
        ? modal.previewColumns
        : (modal.columns ?? []).map(column => column.name);

    if (!rows.length) {
        return `
          <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-4 text-sm text-on-surface-variant/55">
            Preview creates up to 3 rows without writing to the database.
          </div>
        `;
    }

    return `
      <div class="synthetic-generator-preview">
        <table>
          <thead>
            <tr>
              ${columns.map(column => `<th>${escapeHtml(column)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${rows
                .map(
                    row => `
                  <tr>
                    ${columns
                        .map(
                            column =>
                                `<td title="${escapeHtml(formatSyntheticPreviewValue(row[column]))}">${escapeHtml(
                                    truncateMiddle(formatSyntheticPreviewValue(row[column]), 56),
                                )}</td>`,
                        )
                        .join('')}
                  </tr>
                `,
                )
                .join('')}
          </tbody>
        </table>
      </div>
    `;
}

export function renderGenerateDataForm(modal, connection) {
    const columns = modal.columns ?? [];
    const mappings = modal.mappings ?? [];
    const previewDisabled = modal.submitting || modal.previewLoading;
    const insertHint = !connection
        ? 'Open a database to insert rows.'
        : connection.readOnly
          ? 'This database is read-only. You can preview rows but cannot insert them.'
          : '';

    return `
    <form class="generate-data-modal-form" data-form="generate-data">
      <div class="synthetic-generator-count-row">
        <label class="block space-y-2">
          <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Rows</span>
          <input
            class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
            data-bind="generate-data-field"
            data-field="rowCount"
            max="10000"
            min="1"
            name="rowCount"
            step="1"
            type="number"
            value="${escapeHtml(modal.rowCount ?? 100)}"
          />
        </label>
        <div class="flex items-end text-sm leading-6 text-on-surface-variant/60">
          Create test rows for "${escapeHtml(modal.tableName ?? '')}".
        </div>
      </div>
      <div class="synthetic-generator-grid custom-scrollbar">
        <div class="synthetic-generator-grid__header">
          <div>Column</div>
          <div>SQLite Type</div>
          <div>Generator</div>
          <div>Options</div>
        </div>
        ${
            columns.length
                ? mappings
                      .map(mapping => {
                          const column = columns.find(item => item.name === mapping.columnName) ?? {};
                          const sqliteType = column.declaredType || column.affinity || 'ANY';

                          return `
                            <div class="synthetic-generator-grid__row">
                              <div class="min-w-0">
                                <div class="synthetic-generator-column-name">${escapeHtml(mapping.columnName)}</div>
                                ${
                                    mapping.note
                                        ? `<div class="synthetic-generator-column-note">${escapeHtml(mapping.note)}</div>`
                                        : ''
                                }
                              </div>
                              <div class="synthetic-generator-sqlite-type">
                                ${escapeHtml(sqliteType)}
                                ${column.notNull ? '<span>NOT NULL</span>' : ''}
                              </div>
                              <div>
                                <select
                                  class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
                                  data-bind="generate-data-mapping"
                                  data-column-name="${escapeHtml(mapping.columnName)}"
                                  data-field="generator"
                                  title="${escapeHtml(getSyntheticGeneratorLabel(mapping.generator))}"
                                >
                                  ${renderSyntheticGeneratorOptions(mapping.generator)}
                                </select>
                              </div>
                              <div class="min-w-0">
                                ${renderSyntheticMappingOptions(mapping)}
                              </div>
                            </div>
                          `;
                      })
                      .join('')
                : `<div class="px-4 py-6 text-sm text-on-surface-variant/55">No writable columns available.</div>`
        }
      </div>
      <div class="space-y-3">
        <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-primary-container">Preview</div>
        ${renderSyntheticPreview(modal)}
      </div>
      ${renderError(modal.error)}
      <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
        ${insertHint ? `<p id="generate-data-insert-hint" class="text-sm text-on-surface-variant">${insertHint}</p>` : ''}
        <div class="flex flex-wrap items-center justify-end gap-2">
          <button class="standard-button" data-action="preview-generate-data" type="button" ${previewDisabled ? 'disabled aria-disabled="true"' : ''}>
            <span class="material-symbols-outlined text-sm">visibility</span>
            ${modal.previewLoading ? 'Previewing...' : 'Preview'}
          </button>
          <button
            class="signature-button"
            type="submit"
            ${modal.submitting || insertHint ? 'disabled aria-disabled="true"' : ''}
            ${insertHint ? 'aria-describedby="generate-data-insert-hint"' : ''}
          >
            <span class="material-symbols-outlined text-sm">auto_awesome</span>
            ${modal.submitting ? 'Inserting...' : 'Insert Rows'}
          </button>
        </div>
      </div>
    </form>
  `;
}

function renderDeleteRowConfirmForm(modal) {
    const rowPreview = modal.rowPreview ?? [];
    const rowLabelMarkup = modal.rowLabel
        ? [
              '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">',
              escapeHtml(modal.rowLabel),
              '</div>',
          ].join('')
        : '';
    const rowPreviewMarkup = rowPreview.length
        ? [
              '<div class="grid grid-cols-1 gap-3 md:grid-cols-2">',
              rowPreview
                  .map(field =>
                      [
                          '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3">',
                          '<div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">',
                          escapeHtml(field.label),
                          '</div>',
                          '<div class="mt-2 text-sm text-on-surface" title="',
                          escapeHtml(field.fullValue ?? field.value ?? ''),
                          '">',
                          escapeHtml(field.value ?? ''),
                          '</div></div>',
                      ].join(''),
                  )
                  .join(''),
              '</div>',
          ].join('')
        : '';

    return [
        '<form class="space-y-5" data-form="delete-row-confirm"><div class="space-y-3">',
        '<p class="text-sm leading-7 text-on-surface">Delete this row from <span class="font-bold text-primary-container">',
        escapeHtml(modal.tableName ?? 'the current table'),
        '</span>?</p>',
        '<p class="text-sm leading-7 text-on-surface-variant/65">This action cannot be undone.</p>',
        rowLabelMarkup,
        rowPreviewMarkup,
        '</div>',
        renderError(modal.error),
        '<div class="flex items-center justify-between gap-3 pt-2">',
        '<button class="standard-button" data-action="close-modal" type="button">Cancel</button>',
        '<button class="delete-button" type="submit">',
        modal.submitting ? 'Deleting...' : 'Delete Row',
        '</button></div></form>',
    ].join('');
}

function renderRenameDataSheetColumnForm(modal) {
    return `
      <form class="space-y-5" data-form="rename-data-sheet-column">
        <label class="block space-y-2">
          <span class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">Column name</span>
          <input
            class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest px-3 text-sm text-on-surface outline-none"
            name="columnName"
            value="${escapeHtml(modal.newColumnName ?? modal.columnName ?? '')}"
            autocomplete="off"
            required
            autofocus
          />
        </label>
        ${renderError(modal.error)}
        <div class="flex items-center justify-between gap-3 pt-2">
          <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
          <button class="signature-button" type="submit" ${modal.submitting ? 'disabled aria-disabled="true"' : ''}>
            ${modal.submitting ? 'Renaming...' : 'Rename Column'}
          </button>
        </div>
      </form>
    `;
}

function renderDeleteDataSheetColumnForm(modal) {
    return `
      <form class="space-y-5" data-form="delete-data-sheet-column">
        <div class="space-y-3">
          <p class="text-sm leading-7 text-on-surface">Delete column <span class="font-bold text-primary-container">${escapeHtml(modal.columnName ?? '')}</span> from <span class="font-bold text-primary-container">${escapeHtml(modal.tableName ?? '')}</span>?</p>
          <p class="text-sm leading-7 text-on-surface-variant/65">The column and all of its values will be permanently deleted.</p>
        </div>
        ${renderError(modal.error)}
        <div class="flex items-center justify-between gap-3 pt-2">
          <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
          <button class="delete-button" type="submit" ${modal.submitting ? 'disabled aria-disabled="true"' : ''}>
            ${modal.submitting ? 'Deleting...' : 'Delete Column'}
          </button>
        </div>
      </form>
    `;
}

function renderRowUpdatePreviewDetails(preview) {
    const changes = preview.changes ?? [];
    const params = preview.params ?? [];
    const warnings = preview.warnings ?? [];
    const renderValue = value => renderDataValueBadge(value) || escapeHtml(value);
    const changesMarkup = changes.length
        ? [
              '<div class="overflow-hidden border border-outline-variant/10">',
              '<table class="w-full text-left text-sm">',
              '<thead class="bg-surface-container-highest text-[10px] font-mono uppercase tracking-[0.16em] text-on-surface-variant/55">',
              '<tr><th class="px-3 py-2">Column</th><th class="px-3 py-2">Old</th><th class="px-3 py-2">New</th></tr>',
              '</thead><tbody class="divide-y divide-outline-variant/10">',
              changes
                  .map(
                      change => `
              <tr>
                <td class="px-3 py-2 font-mono text-xs text-primary-container">${escapeHtml(change.column)}</td>
                <td class="px-3 py-2 text-on-surface-variant/70">${renderValue(change.oldValue)}</td>
                <td class="px-3 py-2 text-on-surface">${renderValue(change.newValue)}</td>
              </tr>
            `,
                  )
                  .join(''),
              '</tbody></table></div>',
          ].join('')
        : '<div class="border border-outline-variant/10 bg-surface-container-low px-4 py-3 text-sm text-on-surface-variant/65">No changed values were detected.</div>';
    const paramsMarkup = params.length
        ? `
        <div class="space-y-2">
          <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">Parameters</div>
          <div class="space-y-2">
            ${params
                .map(
                    param => `
                  <div class="flex gap-3 border border-outline-variant/10 bg-surface-container-low px-3 py-2 text-xs">
                    <span class="font-mono text-primary-container">$${escapeHtml(param.index)}</span>
                    <span class="min-w-0 break-words text-on-surface">${renderValue(param.value)}</span>
                  </div>
                `,
                )
                .join('')}
          </div>
        </div>
      `
        : '';
    const warningsMarkup = warnings.length
        ? `
        <div class="space-y-2">
          ${warnings
              .map(
                  warning => `
                <div class="border border-primary-container/20 bg-primary-container/10 px-4 py-3 text-sm text-on-surface">
                  ${escapeHtml(warning)}
                </div>
              `,
              )
              .join('')}
        </div>
      `
        : '';

    return `
      ${warningsMarkup}
      <div class="space-y-2">
        <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">SQL Preview</div>
        ${renderSqlPreviewField(preview.sql ?? '', 'sql-highlight-shell--compact')}
      </div>
      <div class="space-y-2">
        <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">Changed Values</div>
        ${changesMarkup}
      </div>
      ${paramsMarkup}
  `;
}

function renderRowUpdatePreviewForm(modal) {
    if (modal.kind !== 'row-update-preview') return '';

    const preview = modal.loading ? null : modal.preview;
    const disabled = modal.submitting ? 'disabled' : '';

    return `
    <form class="space-y-5" data-form="apply-row-update-preview">
      <div class="space-y-2">
        <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">
          ${escapeHtml(modal.tableName ?? 'Table Row')}
        </div>
        ${modal.loading ? '<p class="text-sm text-on-surface-variant" role="status" data-row-update-preview-loading>Loading preview...</p>' : ''}
        ${preview ? `
          <p class="text-sm leading-7 text-on-surface-variant/70">
            Review the SQL and changed values before applying this row update.
          </p>
        ` : ''}
      </div>
      ${modal.error ? `<div role="alert">${renderError(modal.error)}</div>` : ''}
      ${preview ? renderRowUpdatePreviewDetails(preview) : ''}
      <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button" autofocus ${disabled}>
          Back to Edit
        </button>
        ${preview ? `
          <button class="signature-button" type="submit" ${disabled}>
            ${modal.submitting ? 'Applying...' : 'Apply Changes'}
          </button>
        ` : ''}
      </div>
    </form>
  `;
}

function renderChartColumnOptions(analysis, { allowEmpty = false, includeNumericHint = false } = {}) {
    const options = allowEmpty ? [{ value: '', label: 'None' }] : [];

    return options.concat(
        (analysis?.columns ?? []).map(column => ({
            value: column.name,
            label: `${column.name} (${column.type}${includeNumericHint && column.type === 'number' ? ' numeric' : ''})`,
        })),
    );
}

function renderChartEditorForm(modal, state) {
    const draft = modal.draft ?? {};
    const analysis = state.charts.result ? analyzeQueryChartResult(state.charts.result) : null;
    const chartTypeOptions = QUERY_CHART_TYPES.map(chartType => ({
        value: chartType,
        label: getQueryChartTypeLabel(chartType),
    }));
    const columnOptions = renderChartColumnOptions(analysis);
    const optionalColumnOptions = renderChartColumnOptions(analysis, { allowEmpty: true });
    let chartSpecificFields = '';

    if (draft.chartType === 'bar') {
        chartSpecificFields = `
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        ${renderSelectField({
            label: 'X Column',
            value: draft.config?.x_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:x_column',
        })}
        ${renderSelectField({
            label: 'Y Column',
            value: draft.config?.y_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:y_column',
        })}
      </div>
      <div class="grid grid-cols-1 gap-4 md:grid-cols-4">
        ${renderSelectField({
            label: 'Sort By',
            value: draft.config?.sort_by ?? 'y',
            options: [
                { value: 'x', label: 'X column' },
                { value: 'y', label: 'Y value' },
            ],
            bind: 'query-chart-draft-config:sort_by',
        })}
        ${renderSelectField({
            label: 'Sort Direction',
            value: draft.config?.sort_direction ?? 'desc',
            options: [
                { value: 'asc', label: 'Ascending / smallest first' },
                { value: 'desc', label: 'Descending / largest first' },
            ],
            bind: 'query-chart-draft-config:sort_direction',
        })}
        ${renderCheckboxField({
            label: 'Show legend',
            name: '',
            checked: Boolean(draft.config?.show_legend),
            text: 'Show legend',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_legend"')}
        ${renderCheckboxField({
            label: 'Show labels',
            name: '',
            checked: Boolean(draft.config?.show_labels),
            text: 'Show labels',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_labels"')}
      </div>
    `;
    } else if (draft.chartType === 'line') {
        chartSpecificFields = `
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        ${renderSelectField({
            label: 'X Column',
            value: draft.config?.x_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:x_column',
        })}
        ${renderSelectField({
            label: 'Y Column',
            value: draft.config?.y_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:y_column',
        })}
      </div>
      <div class="grid grid-cols-1 gap-4 md:grid-cols-4">
        ${renderSelectField({
            label: 'Sort Direction',
            value: draft.config?.sort_direction ?? 'asc',
            options: [
                { value: 'asc', label: 'Ascending' },
                { value: 'desc', label: 'Descending' },
            ],
            bind: 'query-chart-draft-config:sort_direction',
        })}
        ${renderCheckboxField({
            label: 'Smooth line',
            name: '',
            checked: Boolean(draft.config?.smooth),
            text: 'Smooth line',
        }).replace('<input', '<input data-bind="query-chart-draft-config:smooth"')}
        ${renderCheckboxField({
            label: 'Show legend',
            name: '',
            checked: Boolean(draft.config?.show_legend),
            text: 'Show legend',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_legend"')}
        ${renderCheckboxField({
            label: 'Show labels',
            name: '',
            checked: Boolean(draft.config?.show_labels),
            text: 'Show labels',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_labels"')}
      </div>
    `;
    } else if (draft.chartType === 'pie') {
        const usesWidePieLayout = isWidePieChartResult(analysis);
        const pieColumnMappingFields = usesWidePieLayout
            ? `
      <div class="border border-primary-container/20 bg-primary-container/10 px-4 py-3 text-sm text-on-surface">
        One result row with ${escapeHtml(String(analysis.numberColumns.length))} numeric columns detected. Each numeric column is rendered as its own slice, using the column name as the label.
      </div>
    `
            : `
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        ${renderSelectField({
            label: 'Label Column',
            value: draft.config?.label_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:label_column',
        })}
        ${renderSelectField({
            label: 'Value Column',
            value: draft.config?.value_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:value_column',
        })}
      </div>
    `;
        chartSpecificFields = `
      ${pieColumnMappingFields}
      <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
        ${renderCheckboxField({
            label: 'Donut',
            name: '',
            checked: Boolean(draft.config?.donut),
            text: 'Render as donut',
        }).replace('<input', '<input data-bind="query-chart-draft-config:donut"')}
        ${renderCheckboxField({
            label: 'Show legend',
            name: '',
            checked: Boolean(draft.config?.show_legend),
            text: 'Show legend',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_legend"')}
        ${renderCheckboxField({
            label: 'Show labels',
            name: '',
            checked: Boolean(draft.config?.show_labels),
            text: 'Show labels',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_labels"')}
      </div>
    `;
    } else if (draft.chartType === 'scatter') {
        chartSpecificFields = `
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        ${renderSelectField({
            label: 'X Column',
            value: draft.config?.x_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:x_column',
        })}
        ${renderSelectField({
            label: 'Y Column',
            value: draft.config?.y_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:y_column',
        })}
      </div>
      <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
        ${renderSelectField({
            label: 'Size Column',
            value: draft.config?.size_column ?? '',
            options: optionalColumnOptions,
            bind: 'query-chart-draft-config:size_column',
        })}
        ${renderSelectField({
            label: 'Series Column',
            value: draft.config?.series_column ?? '',
            options: optionalColumnOptions,
            bind: 'query-chart-draft-config:series_column',
        })}
        ${renderCheckboxField({
            label: 'Show legend',
            name: '',
            checked: Boolean(draft.config?.show_legend),
            text: 'Show legend',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_legend"')}
      </div>
    `;
    }

    return `
    <form class="space-y-5" data-form="save-query-chart">
      ${renderField({
          label: 'Chart Name',
          name: 'chartName',
          value: draft.name ?? '',
      }).replace('<input', '<input data-bind="query-chart-draft:name"')}
      ${renderSelectField({
          label: 'Chart Type',
          value: draft.chartType ?? 'bar',
          options: chartTypeOptions,
          bind: 'query-chart-draft:chartType',
      })}
      ${chartSpecificFields}
      ${
          analysis
              ? `
            <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-4">
              <div class="text-[10px] font-mono uppercase tracking-[0.16em] text-on-surface-variant/55">
                Result Columns
              </div>
              <div class="mt-3 flex flex-wrap gap-2">
                ${analysis.columns
                    .map(
                        column => `
                      <span class="border border-outline-variant/15 bg-surface-container px-2 py-1 text-[10px] font-mono uppercase tracking-[0.12em] text-on-surface-variant/70">
                        ${escapeHtml(column.name)} • ${escapeHtml(column.type)}
                      </span>
                    `,
                    )
                    .join('')}
              </div>
            </div>
          `
              : ''
      }
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Cancel
        </button>
        <button
          class="standard-button"
          type="submit"
        >
          ${modal.submitting ? 'Saving...' : draft.mode === 'edit' ? 'Save Chart' : 'Create Chart'}
        </button>
      </div>
    </form>
  `;
}

function renderDeletionImpact({ impact, error }) {
    if (!impact) {
        return error ? '' : '<p class="text-sm text-on-surface-variant" role="status">Checking charts and linked documents...</p>';
    }

    const { chartCount } = impact;
    const documents = [...new Map(impact.documents.map(document => [document.id, document])).values()];
    const chartsLabel = `<strong data-impact-chart-count>${formatNumber(chartCount)} chart${chartCount === 1 ? '' : 's'}</strong>`;
    const documentsLabel = `<strong data-impact-document-count>${formatNumber(documents.length)} document${documents.length === 1 ? '' : 's'}</strong>`;

    if (!chartCount && !documents.length) {
        return `<p class="text-sm text-on-surface-variant" data-deletion-impact role="status">${chartsLabel} and ${documentsLabel} are affected.</p>`;
    }

    return `
      <div class="space-y-3 text-sm leading-6 text-on-surface" data-deletion-impact>
        <p role="status">
          ${chartsLabel} will be deleted along with any published PNG${chartCount === 1 ? '' : 's'}.
          ${documents.length ? '' : `${documentsLabel} are affected.`}
        </p>
        ${documents.length ? `
          <div class="space-y-2 border border-primary-container/25 bg-primary-container/10 px-4 py-3">
            <p class="text-primary-container" role="status">
              Chart links in ${documentsLabel} will break. You can relink the images in Documents.
            </p>
            <ul class="custom-scrollbar max-h-44 overflow-auto" data-impact-documents aria-label="Affected documents" tabindex="0">
              ${documents.map(document => `
                <li data-impact-document><span class="whitespace-pre-wrap break-all font-mono text-xs">${escapeHtml(document.filename)}</span></li>
              `).join('')}
            </ul>
          </div>
        ` : ''}
      </div>
    `;
}

function renderHistoryDeletionForm(modal, { form, question, target, description, submit, pending = 'Deleting...' }) {
    const disabled = !modal.impact?.token || modal.submitting;

    return `
      <form class="space-y-5" data-form="${form}">
        <div class="space-y-3">
          <p class="break-words text-sm leading-7 text-on-surface">
            ${question} <strong class="text-primary-container">${escapeHtml(target)}</strong>?
          </p>
          <p class="text-sm leading-6 text-on-surface-variant">${description}</p>
        </div>
        ${renderDeletionImpact(modal)}
        ${renderError(modal.error)}
        <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
          <button class="standard-button" data-action="close-modal" type="button" autofocus>Cancel</button>
          <button class="delete-button" type="submit" ${disabled ? 'disabled' : ''}>
            <span class="material-symbols-outlined text-sm" aria-hidden="true">delete</span>
            ${modal.submitting ? pending : submit}
          </button>
        </div>
      </form>
    `;
}

function renderDeleteChartForm(modal) {
    if (modal.kind !== 'delete-chart') return '';
    return renderHistoryDeletionForm(modal, {
        form: 'delete-query-chart',
        question: 'Delete chart',
        target: modal.chartName ?? 'Chart',
        description: 'The linked query and its recorded runs are kept.',
        submit: 'Delete Chart',
    });
}

function renderDeleteQueryHistoryForm(modal) {
    if (modal.kind !== 'delete-query-history') return '';
    return renderHistoryDeletionForm(modal, {
        form: 'delete-query-history-confirm',
        question: 'Delete query',
        target: modal.queryTitle ?? 'SQL query',
        description: 'This permanently deletes the query-history entry and all its recorded runs.',
        submit: 'Delete Query',
    });
}

function renderClearQueryHistoryForm(modal) {
    if (modal.kind !== 'clear-query-history') return '';
    return renderHistoryDeletionForm(modal, {
        form: 'clear-query-history-confirm',
        question: 'Clear recent query history for',
        target: modal.databaseLabel ?? 'the active database',
        description: 'This permanently deletes all non-saved query-history entries and their recorded runs. Saved queries and their linked data are kept, including their charts.',
        submit: 'Clear Recent',
        pending: 'Clearing...',
    });
}

function renderDiscardTableDraftModal(modal) {
    if (modal.kind !== 'discard-table-draft') return '';

    const tableName = modal.tableName?.trim() ? modal.tableName : 'Unnamed table';
    const importedRows = modal.importRowCount > 0
        ? `, including ${formatNumber(modal.importRowCount)} imported row${modal.importRowCount === 1 ? '' : 's'}`
        : '';

    return `
      <div class="space-y-5" data-discard-table-draft>
        <div class="space-y-3 break-words text-sm leading-6 text-on-surface">
          <p>You’ll lose only your unsaved changes to <strong>${escapeHtml(tableName)}</strong>${importedRows}.</p>
          ${modal.replacementName ? `<p>Table Designer will open a new draft for <strong>${escapeHtml(modal.replacementName)}</strong>.</p>` : ''}
          <p class="text-on-surface-variant">The database will remain unchanged.</p>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
          <button class="standard-button" data-action="close-modal" type="button" autofocus>Keep Draft</button>
          <button class="delete-button" data-action="confirm-discard-table-draft" type="button">
            <span class="material-symbols-outlined text-sm" aria-hidden="true">delete</span>
            Discard Draft
          </button>
        </div>
      </div>
    `;
}

function renderDocumentSaveErrorModal(modal) {
    if (modal.kind !== 'document-save-error') return '';

    const disabled = modal.submitting ? 'disabled' : '';
    return `
      <div class="space-y-5" data-document-save-error>
        <p class="break-words text-sm leading-7 text-on-surface">
          Your draft of <strong>${escapeHtml(modal.filename || 'this document')}</strong> is still in the editor.
        </p>
        ${modal.submitting
            ? '<p class="text-sm text-on-surface-variant" role="status">Saving your changes...</p>'
            : `
              <div class="break-words" role="alert">${renderError(modal.error)}</div>
              <p class="text-sm leading-6 text-on-surface-variant">
                Retry to save before continuing. If you discard changes, you’ll lose your unsaved edits.
              </p>
            `
        }
        <div class="flex flex-wrap items-center justify-between gap-2 pt-2">
          <button class="standard-button" data-action="close-modal" type="button" autofocus ${disabled}>
            Keep Editing
          </button>
          <button class="delete-button" data-action="discard-document-changes" type="button" ${disabled}>
            <span class="material-symbols-outlined text-sm" aria-hidden="true">delete</span>
            Discard Changes
          </button>
          <button class="signature-button" data-action="retry-document-save" type="button" ${disabled}>
            Retry
          </button>
        </div>
      </div>
    `;
}

function renderDeleteDocumentForm(modal) {
    return [
        '<form class="space-y-5" data-form="delete-document-confirm"><div class="space-y-3">',
        '<p class="text-sm leading-7 text-on-surface">Delete document <span class="font-bold text-primary-container">',
        escapeHtml(modal.filename ?? 'document'),
        '</span>?</p>',
        '<p class="text-sm leading-7 text-on-surface-variant/65">This removes the Markdown document from the active database document folder.</p>',
        '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">',
        formatNumber(modal.contentLength ?? 0),
        ' chars</div>',
        '</div>',
        renderError(modal.error),
        '<div class="flex items-center justify-between gap-3 pt-2">',
        '<button class="standard-button" data-action="close-modal" type="button">Cancel</button>',
        '<button class="delete-button" type="submit">',
        modal.submitting ? 'Deleting...' : 'Delete Document',
        '</button></div></form>',
    ].join('');
}

function renderCreateDocumentFolderForm(modal) {
    return [
        '<form class="space-y-5" data-form="create-document-folder"><label class="block space-y-2">',
        '<span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Folder Name</span>',
        '<input class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors placeholder:text-on-surface-variant/35 focus:border-primary-container" name="name" type="text" autocomplete="off" maxlength="80" value="',
        escapeHtml(modal.name ?? ''),
        '" autofocus />',
        '</label>',
        renderError(modal.error),
        '<div class="flex items-center justify-between gap-3 pt-2">',
        '<button class="standard-button" data-action="close-modal" type="button">Cancel</button>',
        '<button class="signature-button" type="submit">',
        modal.submitting ? 'Creating...' : 'Create Folder',
        '</button></div></form>',
    ].join('');
}

export function renderDeleteApiTokenForm(modal) {
    return [
        '<form class="space-y-5" data-form="delete-api-token-confirm"><div class="space-y-3">',
        '<p class="text-sm leading-7 text-on-surface">Delete API token <span class="font-bold text-primary-container">',
        escapeHtml(modal.tokenName ?? 'API token'),
        '</span>?</p>',
        '<p class="text-sm leading-7 text-on-surface-variant/65">Requests using this token will immediately lose access to <span class="font-semibold text-on-surface">',
        escapeHtml(modal.databaseLabel ?? 'the active database'),
        '.</span></p>',
        '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 font-mono text-[10px] text-on-surface-variant/55">',
        escapeHtml(modal.tokenPrefix ?? ''),
        '...</div>',
        '</div>',
        renderError(modal.error),
        '<div class="flex items-center justify-between gap-3 pt-2">',
        '<button class="standard-button" data-action="close-modal" type="button">Cancel</button>',
        '<button class="delete-button" type="submit">',
        modal.submitting ? 'Deleting...' : 'Delete Token',
        '</button></div></form>',
    ].join('');
}

function getDocumentInsertQueryTitle(query) {
    return query?.displayTitle || query?.title || query?.previewSql || query?.rawSql || 'Saved query';
}

function getSelectedDocumentInsertQuery(modal) {
    const selectedHistoryId = String(modal.selectedHistoryId ?? '');

    return (modal.queries ?? []).find(query => String(query.id) === selectedHistoryId) ?? null;
}

function renderDocumentInsertQuerySelect(modal, emptyText) {
    const queries = modal.queries ?? [];

    if (modal.loading) {
        return '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface-variant/65">Loading saved queries...</div>';
    }

    if (!queries.length) {
        return `<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface-variant/65">${escapeHtml(emptyText)}</div>`;
    }

    return `
    <label class="block space-y-2">
      <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        Saved Query
      </span>
      <select
        class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
        data-bind="document-insert-query-select"
        name="historyId"
      >
        ${queries
            .map(
                query => `
              <option
                value="${escapeHtml(query.id)}"
                ${String(query.id) === String(modal.selectedHistoryId) ? 'selected' : ''}
              >
                ${escapeHtml(getDocumentInsertQueryTitle(query))}
              </option>
            `,
            )
            .join('')}
      </select>
    </label>
  `;
}

function renderDocumentInsertQueryPreview(query) {
    if (!query) {
        return '';
    }

    return `
    <div class="space-y-2">
      <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        Query Preview
      </div>
      <pre class="max-h-44 overflow-auto border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 font-mono text-xs leading-6 text-on-surface-variant/75 custom-scrollbar">${escapeHtml(
          query.rawSql || query.previewSql || '',
      )}</pre>
    </div>
  `;
}

function renderDocumentInsertTableForm(modal) {
    const selectedQuery = getSelectedDocumentInsertQuery(modal);
    const disabledAttribute =
        modal.loading || modal.submitting || !(modal.queries ?? []).length ? 'disabled aria-disabled="true"' : '';

    return `
    <form class="space-y-5" data-form="document-insert-table">
      ${renderDocumentInsertQuerySelect(modal, 'No saved queries are available for this database.')}
      ${renderDocumentInsertQueryPreview(selectedQuery)}
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
        <button class="signature-button" type="submit" ${disabledAttribute}>
          ${modal.submitting ? 'Inserting...' : 'Insert Table'}
        </button>
      </div>
    </form>
  `;
}

function renderDocumentInsertNoteForm(modal) {
    const selectedQuery = getSelectedDocumentInsertQuery(modal);
    const note = String(selectedQuery?.notes ?? '').trim();
    const disabledAttribute =
        modal.loading || modal.submitting || !(modal.queries ?? []).length ? 'disabled aria-disabled="true"' : '';

    return `
    <form class="space-y-5" data-form="document-insert-note">
      ${renderDocumentInsertQuerySelect(modal, 'No saved queries with notes are available for this database.')}
      ${
          note
              ? `
            <div class="space-y-2">
              <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
                Note Preview
              </div>
              <pre class="max-h-64 overflow-auto whitespace-pre-wrap border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-sm leading-6 text-on-surface custom-scrollbar">${escapeHtml(
                  note,
              )}</pre>
            </div>
          `
              : ''
      }
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
        <button class="signature-button" type="submit" ${disabledAttribute}>
          ${modal.submitting ? 'Inserting...' : 'Insert Query Note'}
        </button>
      </div>
    </form>
  `;
}

function getSelectedDocumentInsertChart(modal) {
    const selectedChartId = String(modal.selectedChartId ?? '');

    return (modal.charts ?? []).find(chart => String(chart.id) === selectedChartId) ?? null;
}

function renderDocumentInsertChartSelect(modal) {
    const charts = modal.charts ?? [];

    if (modal.loading) {
        return '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface-variant/65">Loading charts...</div>';
    }

    if (!charts.length) {
        return '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface-variant/65">No charts are available for this database.</div>';
    }

    return `
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          ${modal.relink ? 'Replacement chart' : 'Chart'}
        </span>
        <select
          class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
          data-bind="document-insert-chart-select"
          name="chartId"
          ${modal.submitting ? 'disabled' : 'autofocus'}
        >
          ${charts
              .map(chart => {
                  const chartType = getQueryChartTypeLabel(chart.chartType);
                  const context = chart.queryTitle ? ` — ${chart.queryTitle}` : '';

                  return `
                    <option
                      value="${escapeHtml(chart.id)}"
                      ${String(chart.id) === String(modal.selectedChartId) ? 'selected' : ''}
                    >
                      ${escapeHtml(`${chart.name} (${chartType})${context}`)}
                    </option>
                  `;
              })
              .join('')}
        </select>
      </label>
    `;
}

function renderLinkedChartPreview(chart) {
    if (!chart) return '';

    const publicUrl = String(chart.publicUrl ?? '').trim();
    return `
      <div class="space-y-2">
        <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Published PNG Preview
        </div>
        <div class="border border-outline-variant/10 bg-surface-container-lowest p-4" data-linked-chart>
          ${publicUrl ? `
            <img
              alt="${escapeHtml(chart.name || 'Chart')}"
              class="mx-auto max-h-72 max-w-full object-contain"
              data-linked-chart-image
              loading="lazy"
              src="${escapeHtml(publicUrl)}"
            />
          ` : ''}
          <p class="text-sm text-on-surface-variant" data-linked-chart-missing role="status" ${publicUrl ? 'hidden' : ''}>
            Published PNG unavailable. Open the chart in Charts to publish a new image, or choose another chart.
          </p>
        </div>
      </div>
    `;
}

function getDocumentChartActionLabel(modal) {
    return modal.relink ? 'Relink chart' : 'Insert Chart';
}

function renderDocumentInsertChartForm(modal) {
    const chart = getSelectedDocumentInsertChart(modal);
    const disabledAttribute = modal.loading || modal.submitting || !chart ? 'disabled aria-disabled="true"' : '';
    const progressLabel = modal.relink ? 'Relinking...' : 'Inserting...';

    return `
      <form class="space-y-5" data-form="document-insert-chart">
        <p class="text-sm leading-6 text-on-surface-variant">
          The document shows the latest published PNG, even if SQLite Hub starts on a different port.
          If the source chart is deleted, relink the image to another chart.
        </p>
        ${renderDocumentInsertChartSelect(modal)}
        ${renderLinkedChartPreview(chart)}
        ${renderError(modal.error)}
        <div class="flex items-center justify-between gap-3 pt-2">
          <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
          <button class="signature-button" type="submit" ${disabledAttribute}>
            ${modal.submitting ? progressLabel : getDocumentChartActionLabel(modal)}
          </button>
        </div>
      </form>
    `;
}

function renderDocumentTableDefinitionSelect(modal) {
    const tables = (modal.tables ?? []).filter(table => !table.isShadow && table.tableKind !== 'shadow');

    if (modal.loading) {
        return '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface-variant/65">Loading tables...</div>';
    }

    if (!tables.length) {
        return '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface-variant/65">No regular or virtual tables are available for this database.</div>';
    }

    return `
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Table
        </span>
        <select
          class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
          data-bind="document-table-definition-select"
          name="tableName"
        >
          ${tables
              .map(table => {
                  const label = table.isVirtual || table.tableKind === 'virtual'
                      ? `${table.name} (virtual)`
                      : table.name;

                  return `
                    <option
                      value="${escapeHtml(table.name)}"
                      ${String(table.name) === String(modal.selectedTableName) ? 'selected' : ''}
                    >
                      ${escapeHtml(label)}
                    </option>
                  `;
              })
              .join('')}
        </select>
      </label>
    `;
}

function renderDocumentTableDefinitionCheckbox({ label, option, checked, disabled }) {
    return `
      <label class="standard-checkbox ${disabled ? 'is-disabled' : ''}">
        <input
          data-bind="document-table-definition-option"
          data-option="${escapeHtml(option)}"
          name="${escapeHtml(option)}"
          type="checkbox"
          ${checked ? 'checked' : ''}
          ${disabled ? 'disabled' : ''}
        />
        <span>${escapeHtml(label)}</span>
      </label>
    `;
}

function renderDocumentInsertTableDefinitionForm(modal) {
    const hasTables = Boolean((modal.tables ?? []).length);
    const optionDisabled = modal.loading || modal.submitting || !hasTables;
    const hasSelection = Boolean(modal.markdownTable || modal.sqlDefinition || modal.sampleData);
    const disabledAttribute = optionDisabled || !hasSelection ? 'disabled aria-disabled="true"' : '';

    return `
      <form class="space-y-5" data-form="document-insert-table-definition">
        ${renderDocumentTableDefinitionSelect(modal)}
        <div class="grid gap-2">
          ${renderDocumentTableDefinitionCheckbox({
              label: 'Markdown Table',
              option: 'markdownTable',
              checked: Boolean(modal.markdownTable),
              disabled: optionDisabled,
          })}
          ${renderDocumentTableDefinitionCheckbox({
              label: 'SQL Definition',
              option: 'sqlDefinition',
              checked: Boolean(modal.sqlDefinition),
              disabled: optionDisabled,
          })}
          ${renderDocumentTableDefinitionCheckbox({
              label: 'Sample Data',
              option: 'sampleData',
              checked: Boolean(modal.sampleData),
              disabled: optionDisabled,
          })}
        </div>
        ${
            modal.sampleData
                ? `
                  <label class="block space-y-2">
                    <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
                      Sample Rows
                    </span>
                    <select
                      class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
                      data-bind="document-table-definition-row-count"
                      name="sampleRowCount"
                      ${optionDisabled ? 'disabled' : ''}
                    >
                      ${[3, 5, 10]
                          .map(count => `
                            <option value="${count}" ${Number(modal.sampleRowCount ?? 5) === count ? 'selected' : ''}>
                              ${count}
                            </option>
                          `)
                          .join('')}
                    </select>
                  </label>
                `
                : ''
        }
        ${renderError(modal.error)}
        <div class="flex items-center justify-between gap-3 pt-2">
          <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
          <button class="signature-button" type="submit" ${disabledAttribute}>
            ${modal.submitting ? 'Inserting...' : 'Insert Table Definition'}
          </button>
        </div>
      </form>
    `;
}

function renderQueryExportPreview(lines = []) {
    return lines.map(line => `<span class="block whitespace-pre">${escapeHtml(line)}</span>`).join('');
}

function getExportOptions() {
    return [
        { label: 'CSV', format: 'csv', icon: 'table_rows', meta: '.csv', preview: ['id,name', '1,Acme'] },
        { label: 'TSV', format: 'tsv', icon: 'view_column', meta: '.tsv', preview: ['id\tname', '1\tAcme'] },
        {
            label: 'Markdown',
            format: 'md',
            icon: 'article',
            meta: '.md',
            preview: ['| id | name |', '| --- | --- |'],
        },
        {
            label: 'JSON',
            format: 'json',
            icon: 'data_object',
            meta: '.json',
            preview: ['[', '  {"id":1,"name":"Acme"}', ']'],
        },
        {
            label: 'Parquet',
            format: 'parquet',
            icon: 'dataset',
            meta: '.parquet',
            preview: ['columnar binary', 'typed row groups'],
        },
        {
            label: 'Duplicate',
            format: 'table',
            icon: 'table_chart',
            meta: 'as table',
            preview: ['Typed SQLite values', 'NULLs preserved'],
        },
    ];
}

function renderTextExportModal(modal, action, { transactionOpen, sqlBusy, sourceMarkup = '', sourceUnavailable = false }) {
    const disabledAttribute = modal.submitting || sqlBusy || sourceUnavailable ? 'disabled aria-disabled="true"' : '';

    return `
    <div class="space-y-5" data-export-modal>
      ${transactionOpen ? `
        <p class="border border-primary-container/25 bg-primary-container/10 px-4 py-3 text-sm text-primary-container"
           data-transaction-export-warning role="status">
          Transaction open. This export may include uncommitted changes. A rollback cannot remove them from downloaded files.
        </p>
      ` : ''}
      ${sourceMarkup}
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Filename
        </span>
        <input
          autocomplete="off"
          class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
          name="filename"
          spellcheck="false"
          type="text"
          value="${escapeHtml(modal.filename ?? '')}"
          ${disabledAttribute}
        />
      </label>
      ${sqlBusy ? '<p class="text-sm text-on-surface-variant" role="status">Waiting for the current database operation to finish.</p>' : ''}
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
        ${getExportOptions()
            .map(
                option => `
              <button
                class="group flex min-h-36 flex-col justify-between border border-outline-variant/20 bg-surface-container-low px-5 py-5 text-left text-on-surface transition-colors hover:border-primary-container/45 hover:bg-surface-container-high focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-container disabled:cursor-wait disabled:opacity-60"
                data-action="${escapeHtml(action)}"
                data-export-format="${escapeHtml(option.format)}"
                type="button"
                ${disabledAttribute}
              >
                <span class="flex w-full items-start justify-between gap-4">
                  <span class="flex min-w-0 items-center gap-3">
                    <span class="flex h-10 w-10 shrink-0 items-center justify-center border border-outline-variant/20 bg-surface-container-highest text-primary-container group-hover:border-primary-container/35">
                      <span class="material-symbols-outlined text-xl">${escapeHtml(option.icon)}</span>
                    </span>
                    <span class="min-w-0">
                      <span class="block truncate font-body text-lg font-black uppercase tracking-normal text-primary-container">
                        ${escapeHtml(option.label)}
                      </span>
                      <span class="mt-1 block font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/55">
                        ${escapeHtml(option.meta)}
                      </span>
                    </span>
                  </span>
                  <span class="material-symbols-outlined mt-1 text-base text-on-surface-variant/35 group-hover:text-primary-container">
                    arrow_forward
                  </span>
                </span>
                <span class="mt-5 block w-full overflow-hidden border border-outline-variant/10 bg-surface-container-lowest px-3 py-3 font-mono text-[11px] leading-5 text-on-surface-variant/70">
                  ${renderQueryExportPreview(option.preview)}
                </span>
              </button>
            `,
            )
            .join('')}
      </div>
      ${renderError(modal.error)}
      <div class="flex justify-start">
        <button class="standard-button" data-action="close-modal" type="button">
          Cancel
        </button>
      </div>
    </div>
  `;
}

function renderQueryExportSource(source, label, description, selected, disabled) {
    return `
      <div class="min-w-0 space-y-2">
        <button class="standard-button panel-toggle-button w-full" type="button"
                data-action="set-query-export-source" data-source="${source}"
                aria-pressed="${selected}" aria-describedby="query-export-${source}-details"
                ${disabled ? 'disabled' : selected ? 'autofocus' : ''}>
          <span class="material-symbols-outlined text-sm" aria-hidden="true">${selected ? 'radio_button_checked' : 'radio_button_unchecked'}</span>
          ${escapeHtml(label)}
        </button>
        <p id="query-export-${source}-details" class="break-words text-sm leading-5 text-on-surface-variant">
          ${escapeHtml(description)}
        </p>
      </div>
    `;
}

function renderQueryExportModal(modal, options, state) {
    const { editor, connections } = state;
    const query = getQueryExportState(editor);
    const source = modal.source ?? (query.hasResult ? 'displayed' : 'run');
    const busy = modal.submitting || options.sqlBusy;
    const canRun = query.canRun && Boolean(connections.active);
    const database = connections.active?.label || connections.active?.path || 'the active database';
    const order = query.sorted
        ? `sorted by ${editor.resultSortColumn} (${editor.resultSortDirection === 'desc' ? 'descending' : 'ascending'})`
        : 'in result order';
    const displayedDetails = query.hasResult
        ? [
              `${formatNumber(query.count)} ${query.count === 1 ? 'row' : 'rows'} ${order}. SQL will not run again.`,
              query.truncated && `The preview is limited to ${formatNumber(query.rowLimit ?? query.count)} rows.`,
              query.hasBlobPreviews && 'In downloaded files, BLOB values are exported as previews only.',
          ].filter(Boolean).join(' ')
        : 'No query result is available yet.';
    const runDetails = !connections.active
        ? 'Open a database to run SQL.'
        : !query.canRun
          ? `Enter a read-only query in the editor to export from ${database}.`
          : `Runs the current SQL on ${database} in read-only mode without the preview limit.${query.sorted ? ' The grid sort does not apply.' : ''}`;
    const sourceMarkup = `
      <div class="space-y-2" data-query-export-source role="group" aria-label="Export source">
        ${query.modified ? `
          <p class="text-sm text-primary-container" data-query-export-modified role="status">
            <strong>Query modified.</strong> The displayed rows come from an earlier query.
          </p>
        ` : ''}
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          ${renderQueryExportSource('displayed', 'Export displayed rows', displayedDetails, source === 'displayed', busy || !query.hasResult)}
          ${renderQueryExportSource('run', 'Run and export all', runDetails, source === 'run', busy || !canRun)}
        </div>
      </div>
    `;

    return renderTextExportModal(modal, 'export-query-format', {
        ...options,
        sourceMarkup,
        sourceUnavailable: source === 'displayed' ? !query.hasResult : !canRun,
    });
}

function renderDataExportModal(modal, options, browser) {
    const table = browser?.table;
    const sourceMarkup = table ? `
      <div class="space-y-2 border border-outline-variant/20 bg-surface-container-low px-4 py-3">
        ${renderTableScope(table, { forExport: true })}
        <p class="text-sm text-on-surface-variant">
          Export and Duplicate include ${table.filter ? 'all matching rows across all pages' : 'all rows in the table'}.
        </p>
      </div>` : '';
    return renderTextExportModal(modal, 'export-data-format', {
        ...options,
        sourceMarkup,
        sourceUnavailable: !table || browser.tableLoading || table.name !== browser.selectedTable,
    });
}

function getCopyColumnResult(state, modal) {
    return modal.scope === 'charts' ? state.charts.result : state.editor.result;
}

function renderCopyColumnPreview(modal, state) {
    const result = getCopyColumnResult(state, modal);
    const isMarkdownTodo = isMarkdownTodoCopyColumnMode(modal.copyMode);
    const separator =
        Boolean(modal.lineBreaks) && !isMarkdownTodoCopyColumnMode(modal.copyMode)
            ? '\n'
            : String(modal.separator ?? ',');
    const wrapper = String(modal.wrapper ?? '"');
    const preview = isMarkdownTodo
        ? (modal.editedText ??
          buildCopyColumnText({
              result,
              columnName: modal.columnName,
              copyMode: modal.copyMode,
              separator: '\n',
              wrapper,
          }).text)
        : buildCopyColumnPreviewText({
              result,
              columnName: modal.columnName,
              copyMode: modal.copyMode,
              separator,
              wrapper,
              maxRows: 4,
          });

    if (!preview && !isMarkdownTodo) {
        return '';
    }

    if (isMarkdownTodo) {
        return `
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Editable Preview
        </span>
        <textarea
          class="copy-column-preview copy-column-preview--editable custom-scrollbar"
          name="editedText"
          spellcheck="true"
        >${escapeHtml(preview)}</textarea>
      </label>
    `;
    }

    return `
    <div class="space-y-2">
      <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        Preview
      </div>
      <pre class="copy-column-preview custom-scrollbar">${escapeHtml(preview)}</pre>
    </div>
  `;
}

function renderCopyColumnLineBreaksField({ checked = false, disabled = false } = {}) {
    return `
    <label class="block space-y-2">
      <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        Format
      </span>
      <span class="standard-checkbox ${disabled ? 'is-disabled' : ''}">
        <input
          ${checked ? 'checked' : ''}
          ${disabled ? 'disabled' : ''}
          data-bind="copy-column-format-field"
          data-field="lineBreaks"
          name="lineBreaks"
          type="checkbox"
        />
        <span>Line breaks</span>
      </span>
    </label>
  `;
}

function renderCopyColumnFormatField({ label, name, value = '' }) {
    return `
    <label class="block space-y-2">
      <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        ${escapeHtml(label)}
      </span>
      <input
        class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
        data-bind="copy-column-format-field"
        data-field="${escapeHtml(name)}"
        name="${escapeHtml(name)}"
        type="text"
        value="${escapeHtml(value)}"
      />
    </label>
  `;
}

export function renderCopyColumnModal(modal, state) {
    const result = getCopyColumnResult(state, modal);
    const rows = result?.rows ?? [];
    const valueCount = modal.copyMode === 'first-10' ? Math.min(rows.length, 10) : rows.length;
    const disabledAttribute = modal.submitting ? 'disabled aria-disabled="true"' : '';
    const exportMetadata = getCopyColumnExportMetadata(modal.copyMode);
    const isMarkdownTodo = isMarkdownTodoCopyColumnMode(modal.copyMode);
    const lineBreaks = isMarkdownTodo || Boolean(modal.lineBreaks);
    const formatFieldsMarkup = isMarkdownTodo
        ? renderCopyColumnLineBreaksField({
              checked: true,
              disabled: true,
          })
        : `
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
        ${renderCopyColumnFormatField({
            label: 'Separator',
            name: 'separator',
            value: modal.separator ?? ',',
        })}
        ${renderCopyColumnFormatField({
            label: 'Wrapper',
            name: 'wrapper',
            value: modal.wrapper ?? '"',
        })}
        ${renderCopyColumnLineBreaksField({
            checked: lineBreaks,
        })}
      </div>
    `;

    return `
    <form class="space-y-5" data-form="copy-column">
      <input name="scope" type="hidden" value="${escapeHtml(modal.scope ?? 'editor')}" />
      <input name="columnName" type="hidden" value="${escapeHtml(modal.columnName ?? '')}" />
      <input name="copyMode" type="hidden" value="${escapeHtml(modal.copyMode ?? 'column')}" />
      <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3">
        <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Column
        </div>
        <div class="mt-2 flex min-w-0 items-center justify-between gap-4">
          <code class="min-w-0 truncate font-mono text-sm text-primary-container" title="${escapeHtml(
              modal.columnName ?? '',
          )}">${escapeHtml(modal.columnName ?? '')}</code>
          <span class="shrink-0 font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/50">
            ${escapeHtml(getCopyColumnActionLabel(modal.copyMode))} · ${formatNumber(valueCount)}
          </span>
        </div>
      </div>
      ${formatFieldsMarkup}
      ${renderCopyColumnPreview(modal, state)}
      ${renderError(modal.error)}
      <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
          ${disabledAttribute}
        >
          Cancel
        </button>
        <div class="flex flex-wrap items-center justify-end gap-3">
          <button
            class="standard-button"
            name="intent"
            type="submit"
            value="export"
            ${disabledAttribute}
          >
            ${modal.submitting ? 'Working...' : `Export as ${exportMetadata.extension.toUpperCase()}`}
          </button>
          ${
              isMarkdownTodo
                  ? `
          <button
            class="standard-button"
            name="intent"
            type="submit"
            value="document"
            ${disabledAttribute}
          >
            ${modal.submitting ? 'Working...' : 'Export to document folder'}
          </button>
          `
                  : ''
          }
          <button
            class="signature-button"
            name="intent"
            type="submit"
            value="copy"
            ${disabledAttribute}
          >
            ${modal.submitting ? 'Working...' : 'Copy'}
          </button>
        </div>
      </div>
    </form>
  `;
}

function renderCreateMediaTaggingMappingTableForm(modal, state) {
    const mappingExists = hasDefaultMediaTaggingMappingTable(state.mediaTagging.schemaTables ?? []);
    const readOnly = Boolean(state.mediaTagging.connection?.readOnly);
    const templateWarning = getMediaMappingTemplateWarning(state.mediaTagging);

    return `
    <form class="space-y-5" data-form="create-media-tagging-mapping-table">
      <div class="space-y-3">
        <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Mapping Table
        </div>
        <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 font-mono text-sm text-on-surface">
          ${escapeHtml(MEDIA_TAGGING_DEFAULT_MAPPING_TABLE)}
        </div>
      </div>
      <div class="space-y-3">
        <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Status
        </div>
        <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface">
          ${
              mappingExists
                  ? `${escapeHtml(MEDIA_TAGGING_DEFAULT_MAPPING_TABLE)} already exists in the active database.`
                  : `${escapeHtml(MEDIA_TAGGING_DEFAULT_MAPPING_TABLE)} does not exist yet.`
          }
          ${templateWarning ? `<p class="mt-2" id="media-mapping-warning">${escapeHtml(templateWarning)}</p>` : ''}
          ${
              readOnly && !mappingExists
                  ? `<div class="mt-2 text-on-surface-variant/60">The active connection is read-only, so the table cannot be created here.</div>`
                  : ''
          }
        </div>
      </div>
      <div class="space-y-3">
        <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          SQL
        </div>
        ${renderSqlPreviewField(MEDIA_TAGGING_DEFAULT_MAPPING_TABLE_SQL)}
      </div>
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Close
        </button>
        ${
            !mappingExists
                ? `
                <button
                  class="standard-button"
                  type="submit"
                  ${readOnly || templateWarning ? 'disabled' : ''}
                  ${templateWarning ? 'aria-describedby="media-mapping-warning"' : ''}
                >
                  ${modal.submitting ? 'Creating...' : 'Create Table'}
                </button>
              `
                : ''
        }
      </div>
    </form>
  `;
}

function renderCreateMediaTaggingTagTableForm(modal, state) {
    const tagTableExists = hasDefaultMediaTaggingTagTable(state.mediaTagging.schemaTables ?? []);
    const readOnly = Boolean(state.mediaTagging.connection?.readOnly);

    return `
    <form class="space-y-5" data-form="create-media-tagging-tag-table">
      <div class="space-y-3">
        <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Tag Table
        </div>
        <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 font-mono text-sm text-on-surface">
          ${escapeHtml(MEDIA_TAGGING_DEFAULT_TAG_TABLE)}
        </div>
      </div>
      <div class="space-y-3">
        <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Status
        </div>
        <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface">
          ${
              tagTableExists
                  ? `${escapeHtml(MEDIA_TAGGING_DEFAULT_TAG_TABLE)} already exists in the active database.`
                  : `${escapeHtml(MEDIA_TAGGING_DEFAULT_TAG_TABLE)} does not exist yet.`
          }
          ${
              readOnly && !tagTableExists
                  ? `<div class="mt-2 text-on-surface-variant/60">The active connection is read-only, so the table cannot be created here.</div>`
                  : ''
          }
        </div>
      </div>
      <div class="space-y-3">
        <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          SQL
        </div>
        ${renderSqlPreviewField(MEDIA_TAGGING_DEFAULT_TAG_TABLE_SQL)}
      </div>
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Close
        </button>
        ${
            !tagTableExists
                ? `
                <button
                  class="standard-button"
                  type="submit"
                  ${readOnly ? 'disabled' : ''}
                >
                  ${modal.submitting ? 'Creating...' : 'Create Table'}
                </button>
              `
                : ''
        }
      </div>
    </form>
  `;
}

export function renderModal(state) {
    const modal = state.modal;

    if (!modal) {
        return '';
    }

    const sqlBusy = state.editor?.executing || state.connections?.resolvingTransaction;
    const exportOptions = { transactionOpen: Boolean(state.connections?.transactionId), sqlBusy };
    const contentByKind = {
        'open-connection': {
            eyebrow: 'Filesystem // Open existing SQLite database',
            title: databaseActions.open.label,
            body: renderOpenConnectionForm(modal),
        },
        'database-discovery': {
            eyebrow: 'Connections // Local SQLite discovery',
            title: databaseActions.discover.label,
            body: renderDatabaseDiscoveryForm(modal, state),
        },
        'create-connection': {
            eyebrow: 'Filesystem // Create a new SQLite database',
            title: databaseActions.create.label,
            body: renderCreateDatabaseForm(modal),
        },
        'import-sql': {
            eyebrow: 'Import // Execute SQL dump into SQLite',
            title: 'Import SQL Dump',
            body: renderImportSqlForm(modal, state),
        },
        'create-backup': {
            eyebrow: 'Backups // Managed SQLite snapshot',
            title: 'Create Backup',
            body: renderCreateBackupForm(modal),
        },
        'delete-backup': {
            eyebrow: 'Backups // Confirm deletion',
            title: 'Delete Backup',
            body: renderDeleteBackupForm(modal),
        },
        'edit-backup': {
            eyebrow: 'Backups // Edit',
            title: 'Edit Backup',
            body: renderEditBackupForm(modal),
        },
        'backup-safety': {
            eyebrow: 'Backups // Safety check',
            title: 'Create a safety backup?',
            body: renderBackupSafetyForm(modal),
        },
        'backup-restore-preview': {
            eyebrow: 'Backups // Read only',
            title: 'Restore preview',
            body: modal.kind === 'backup-restore-preview' ? renderRestorePreview(state.backups.diff) : '',
        },
        'transaction-switch': {
            eyebrow: modal.operation === 'remove' ? 'Connections // Close database' : 'Connections // Switch database',
            title: 'Transaction open',
            body: renderTransactionSwitchModal(modal, sqlBusy),
        },
        'generate-types': {
            eyebrow: 'Structure // Type generation',
            title: 'Generate Types',
            body: renderGenerateTypesForm(modal),
        },
        'generate-data': {
            eyebrow: 'Tables // Synthetic rows',
            title: 'Generate Synthetic Data',
            body: renderGenerateDataForm(modal, state.connections?.active),
        },
        'edit-connection': {
            eyebrow: 'Registry // Update saved SQLite target',
            title: 'Edit Connection',
            body: renderEditConnectionForm(modal, state),
        },
        'delete-row': {
            eyebrow: 'Mutation // Confirm row deletion',
            title: 'Delete Row',
            body: renderDeleteRowConfirmForm(modal),
        },
        'rename-data-sheet-column': {
            eyebrow: 'Sheets // Column settings',
            title: 'Rename Column',
            body: renderRenameDataSheetColumnForm(modal),
        },
        'delete-data-sheet-column': {
            eyebrow: 'Sheets // Confirm column deletion',
            title: 'Delete Column',
            body: renderDeleteDataSheetColumnForm(modal),
        },
        'row-update-preview': {
            eyebrow: 'Mutation // Review row update',
            title: 'Review Changes',
            body: renderRowUpdatePreviewForm(modal),
        },
        'chart-editor': {
            eyebrow: 'Charts // Configure query-based ECharts panel',
            title: modal.draft?.mode === 'edit' ? 'Edit Chart' : 'New Chart',
            body: renderChartEditorForm(modal, state),
        },
        'delete-chart': {
            eyebrow: 'Charts // Confirm chart deletion',
            title: 'Delete Chart',
            body: renderDeleteChartForm(modal),
        },
        'delete-query-history': {
            eyebrow: 'History // Confirm query deletion',
            title: 'Delete Query',
            body: renderDeleteQueryHistoryForm(modal),
        },
        'clear-query-history': {
            eyebrow: 'History // Confirm permanent deletion',
            title: 'Clear Recent',
            body: renderClearQueryHistoryForm(modal),
        },
        'discard-table-draft': {
            eyebrow: 'Table Designer // Unsaved changes',
            title: modal.replacementName ? 'Replace Draft?' : 'Discard Draft?',
            body: renderDiscardTableDraftModal(modal),
        },
        'document-save-error': {
            eyebrow: 'Documents // Autosave',
            title: modal.submitting ? 'Saving document' : 'Save failed',
            body: renderDocumentSaveErrorModal(modal),
        },
        'delete-document': {
            eyebrow: 'Documents // Confirm deletion',
            title: 'Delete Document',
            body: renderDeleteDocumentForm(modal),
        },
        'create-document-folder': {
            eyebrow: 'Documents // New folder',
            title: 'New Folder',
            body: renderCreateDocumentFolderForm(modal),
        },
        'delete-api-token': {
            eyebrow: 'Settings // Confirm token deletion',
            title: 'Delete API Token',
            body: renderDeleteApiTokenForm(modal),
        },
        'document-insert-table': {
            eyebrow: 'Documents // Saved query output',
            title: 'Insert Table',
            body: renderDocumentInsertTableForm(modal),
        },
        'document-insert-note': {
            eyebrow: 'Documents // Saved query notes',
            title: 'Insert Query Note',
            body: renderDocumentInsertNoteForm(modal),
        },
        'document-insert-chart': {
            eyebrow: 'Documents // Linked chart',
            title: getDocumentChartActionLabel(modal),
            body: renderDocumentInsertChartForm(modal),
        },
        'document-insert-table-definition': {
            eyebrow: 'Documents // Table definition',
            title: 'Insert Table Definition',
            body: renderDocumentInsertTableDefinitionForm(modal),
        },
        'query-export': {
            eyebrow: 'SQL Editor // Export query result',
            title: 'Export Query',
            body: modal.kind === 'query-export' ? renderQueryExportModal(modal, exportOptions, state) : '',
        },
        'data-export': {
            eyebrow: 'Tables // Export table data',
            title: 'Export Table',
            body: modal.kind === 'data-export' ? renderDataExportModal(modal, exportOptions, state.dataBrowser) : '',
        },
        'copy-column': {
            eyebrow: 'Results // Copy or export column values',
            title: isMarkdownTodoCopyColumnMode(modal.copyMode) ? 'Export Markdown Todo' : 'Copy column',
            body: renderCopyColumnModal(modal, state),
        },
        'create-media-tagging-tag-table': {
            eyebrow: 'Media Tagging // Create default tag table',
            title: 'Create Tag Table',
            body: modal.kind === 'create-media-tagging-tag-table' ? renderCreateMediaTaggingTagTableForm(modal, state) : '',
        },
        'create-media-tagging-mapping-table': {
            eyebrow: 'Media Tagging // Create default join table',
            title: 'Create Mapping Table',
            body: modal.kind === 'create-media-tagging-mapping-table' ? renderCreateMediaTaggingMappingTableForm(modal, state) : '',
        },
    };

    const config = contentByKind[modal.kind];

    if (!config) {
        return '';
    }

    const closeDisabled = modal.submitting && ['transaction-switch', 'row-update-preview', 'document-save-error'].includes(modal.kind);
    const modalBodyClass =
        modal.kind === 'generate-data' || modal.kind === 'database-discovery'
            ? 'app-modal-body app-modal-body--no-scroll px-6 py-6'
            : 'app-modal-body custom-scrollbar space-y-5 px-6 py-6';

    return `
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-background/85 px-4 backdrop-blur-sm">
      <div class="app-modal-shell w-full ${
          modal.kind === 'chart-editor' ||
          modal.kind === 'document-insert-table' ||
          modal.kind === 'document-insert-note' ||
          modal.kind === 'document-insert-chart' ||
          modal.kind === 'row-update-preview'
              ? 'max-w-3xl'
              : modal.kind === 'generate-types' || modal.kind === 'generate-data' || modal.kind === 'database-discovery'
                ? 'max-w-6xl'
                : modal.kind === 'query-export' || modal.kind === 'data-export' || modal.kind === 'backup-safety' || modal.kind === 'backup-restore-preview'
                  ? 'max-w-4xl'
                  : 'max-w-xl'
      } border border-outline-variant/20 bg-surface-container shadow-[0_24px_80px_rgba(0,0,0,0.45)]"
           role="dialog" aria-modal="true" aria-labelledby="app-modal-title"
           tabindex="-1" data-modal-kind="${escapeHtml(modal.kind)}">
        <div class="shrink-0 flex items-start justify-between gap-4 border-b border-outline-variant/10 bg-surface-container-low px-6 py-5">
          <div>
            <div class="text-[10px] font-mono uppercase tracking-[0.26em] text-primary-container/70">
              ${escapeHtml(config.eyebrow)}
            </div>
            <h2 id="app-modal-title" class="mt-2 font-body text-3xl font-black uppercase tracking-tight text-primary-container">
              ${escapeHtml(config.title)}
            </h2>
          </div>
          <button
            class="control-icon-button border border-outline-variant/20 text-on-surface-variant hover:bg-surface-container-highest hover:text-primary-container"
            data-action="close-modal"
            aria-label="Close dialog"
            type="button"
            ${closeDisabled ? 'disabled' : ''}
          >
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </div>
        <div class="${modalBodyClass}">${config.body}</div>
      </div>
    </div>
  `;
}
