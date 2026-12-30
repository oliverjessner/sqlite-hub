import { escapeHtml, formatBytes, formatDateTime, formatNumber } from '../utils/format.js';
import { PAGE_SIZE } from '../lib/discovery.js';

function checkbox(field, label) {
    return `<label class="standard-checkbox"><input type="checkbox" data-filter="${field}"><span>${label}</span></label>`;
}

export function renderLocations(locations) {
    return locations.map(({ key, label, path, optional }) => `
        <label class="standard-checkbox" title="${escapeHtml(path)}">
            <input data-location-key="${escapeHtml(key)}" type="checkbox" ${optional ? '' : 'checked'}>
            <span>${escapeHtml(label)}</span>
        </label>`).join('');
}

export function renderDiscoveryView() {
    return {
        panel: '',
        main: `
        <section class="discovery" aria-label="Find Installed Databases">
            <div class="discovery-layout">
                <div class="discovery-switch" role="group" aria-label="Discovery view">
                    ${['results', 'wrapped', 'details'].map(name => `
                        <button class="standard-button panel-toggle-button" type="button" data-pane="${name}"
                            aria-pressed="${name === 'results'}" ${name === 'details' ? 'disabled' : ''}>${name[0].toUpperCase() + name.slice(1)}</button>`).join('')}
                </div>
                <div class="discovery-results">
                    <div class="discovery-controls custom-scrollbar">
                        <header class="discovery-header">
                            <div>
                                <p class="discovery-kicker">Workspace // Discover</p>
                                <h1 tabindex="-1">Find Installed Databases</h1>
                            </div>
                            <div class="discovery-actions">
                                <button type="button" class="standard-button" data-discover="scope" aria-expanded="true" aria-controls="scan-scope" hidden>Locations</button>
                                <button type="button" class="signature-button" data-discover="start" disabled>Start scan</button>
                            </div>
                        </header>
                        <div class="discovery-scope" id="scan-scope">
                            <p>Scan selected folders locally for SQLite files, including those without an extension. Nothing is imported until you confirm.</p>
                            <fieldset>
                                <legend>App folders</legend>
                                <div class="discovery-folders" data-defaults>Loading locations…</div>
                                <details>
                                    <summary>More locations</summary>
                                    <div class="discovery-folders" data-optional></div>
                                    <div data-custom></div>
                                    <button class="standard-button" type="button" data-discover="add">Add custom directory</button>
                                </details>
                            </fieldset>
                            <button type="button" class="standard-button" data-discover="retry" hidden>Retry locations</button>
                        </div>
                        <div data-scan hidden>
                            <div class="discovery-progress">
                                <strong role="status" data-scan-status></strong>
                                <span data-counts></span>
                                <button class="standard-button" type="button" data-discover="resume" hidden>Resume updates</button>
                            </div>
                            <p data-mobile-summary></p>
                            <p data-coverage hidden></p>
                        </div>
                        <p class="discovery-notice" role="status" data-notice></p>
                        <div data-matches hidden>
                            <div class="discovery-tools">
                                <input class="control-input bg-surface-container-lowest" data-filter="search" placeholder="Search name, app or path" aria-label="Search name, app or path" type="search" autocomplete="off">
                                <select class="control-select bg-surface-container-lowest" aria-label="Sort by" data-filter="sortBy">
                                    <option value="modifiedAt">Modified</option><option value="sizeBytes">File size</option>
                                    <option value="applicationName">App</option><option value="name">Database name</option><option value="path">Path</option>
                                </select>
                                <select class="control-select bg-surface-container-lowest" data-filter="sortDirection" aria-label="Sort direction">
                                    <option value="desc">Descending</option><option value="asc">Ascending</option>
                                </select>
                                <button type="button" class="standard-button panel-toggle-button" data-discover="filters" aria-expanded="false" aria-controls="scan-filters"><span class="discovery-sort-label">Sort &amp; </span>Filters</button>
                            </div>
                            <div class="discovery-filters" id="scan-filters" hidden>
                                <select class="control-select bg-surface-container-lowest" data-filter="sourceDirectory" aria-label="Source folder"><option value="">All locations</option></select>
                                ${['min', 'max'].map(key => `<input class="control-input bg-surface-container-lowest" data-filter="${key}SizeMb" min="0" placeholder="${key} MB" aria-label="${key} MB" type="number">`).join('')}
                                ${checkbox('writableOnly', 'Writable only')}${checkbox('walOnly', 'WAL only')}${checkbox('recentOnly', 'Modified in 7 days')}
                            </div>
                            <div class="discovery-selection">
                                <span data-visible></span>
                                ${checkbox('showAlreadyConnected', 'Show already connected')}
                            </div>
                            <div class="discovery-actions discovery-import">
                                <button type="button" class="standard-button" data-discover="select">Select all</button>
                                <button type="button" class="standard-button" data-discover="clear">Clear selection</button>
                                <button type="button" class="signature-button" data-discover="import" disabled>Import selected</button>
                            </div>
                            <div class="discovery-confirm" hidden>
                                <p data-confirm-count></p>
                                <p>The original files stay in place. Nothing is copied or opened.</p>
                                <div class="discovery-actions">
                                    <button type="button" class="standard-button" data-discover="back">Back</button>
                                    <button type="button" class="signature-button" data-discover="confirm">Import read-only</button>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div class="custom-scrollbar" data-rows role="region" aria-label="Discovered databases" tabindex="0" hidden></div>
                    <div class="discovery-actions discovery-pagination" hidden>
                        <button type="button" class="standard-button" data-discover="prev">Previous</button>
                        <span data-range></span>
                        <button type="button" class="standard-button" data-discover="next">Next</button>
                    </div>
                </div>
                <aside class="discovery-side" aria-label="Scan summary and selected file">
                    <div class="custom-scrollbar" data-wrapped></div>
                    <div class="custom-scrollbar" data-details hidden></div>
                </aside>
            </div>
        </section>`,
    };
}

export function renderRows(list) {
    const start = list.page * PAGE_SIZE;
    return list.visible.slice(start, start + PAGE_SIZE).map(item => `
        <article class="discovery-result" data-row="${escapeHtml(item.id)}">
            <label class="standard-checkbox">
                <input type="checkbox" data-select aria-label="Select ${escapeHtml(item.name)}"
                    ${list.selected.has(item.id) ? 'checked' : ''} ${item.isAlreadyConnected ? 'disabled' : ''}>
                <span>${escapeHtml(item.name)}</span>
            </label>
            <span class="discovery-size">${formatBytes(item.sizeBytes)}</span>
            <button type="button" class="standard-button" data-discover="details" aria-label="Details for ${escapeHtml(item.name)}">Details</button>
            <p>${escapeHtml([item.applicationName || item.sourceDirectory, item.extension || 'No extension',
                item.hasWal ? 'WAL' : '', item.isAlreadyConnected ? 'Already connected' : '', formatDateTime(item.modifiedAt)].filter(Boolean).join(' · '))}</p>
            <code title="${escapeHtml(item.path)}">${escapeHtml(item.path)}</code>
        </article>`).join('') || '<p class="discovery-empty">No files match these filters. Check whether connected files are hidden.</p>';
}

export function renderDetails(item, platform) {
    const fields = [
        ['Application', item.applicationName || 'Unknown'], ['Bundle ID', item.bundleIdentifier || 'Unknown'],
        ['Database size', formatBytes(item.sizeBytes)], ['Modified', formatDateTime(item.modifiedAt)],
        ['Permissions', item.isWritable ? 'Readable · Writable' : 'Read only'],
        ['Sidecars', `WAL ${item.hasWal ? 'yes' : 'no'} · SHM ${item.hasShm ? 'yes' : 'no'}`],
        ['Likely in use', item.likelyInUse ? 'Yes' : 'No'], ['SQLite version', item.sqliteVersion || 'Not inspected'],
    ];
    return `
        <p class="discovery-kicker">Private // File details</p>
        <h2 tabindex="-1">${escapeHtml(item.name)}</h2>
        <code>${escapeHtml(item.path)}</code>
        <div class="discovery-actions">
            <button class="standard-button" type="button" data-discover="copy">Copy path</button>
            <button class="standard-button" type="button" data-discover="reveal">${platform === 'darwin' ? 'Reveal in Finder' : 'Show in folder'}</button>
        </div>
        <p role="status" data-file-message></p>
        <dl>${fields.map(([name, value]) => `<div><dt>${name}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>
        <button type="button" class="standard-button" data-discover="preview" ${item.previewStatus === 'loading' ? 'disabled' : ''}>
            ${item.previewStatus === 'loading' ? 'Loading…' : 'Preview schema read-only'}
        </button>
        ${item.previewStatus === 'failed' ? '<p role="alert">This schema could not be inspected.</p>' : ''}
        ${item.previewStatus === 'loaded' ? `<p role="status">Tables (${formatNumber(item.tableCount)})</p>
            <ul>${item.tableNames.map(name => `<li>${escapeHtml(name)}</li>`).join('')}</ul>` : ''}`;
}
