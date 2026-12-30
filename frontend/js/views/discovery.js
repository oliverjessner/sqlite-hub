import * as api from '../api.js';
import { refreshDiscoveredConnections } from '../store.js';
import { createWrappedPanel } from '../components/sqliteWrapped.js';
import { renderLocations, renderRows, renderDetails } from '../components/discoveryResults.js';
import { createScanSession, filterResults, selectResults, PAGE_SIZE } from '../lib/discovery.js';
import { escapeHtml, formatBytes, formatNumber } from '../utils/format.js';
import { findControl, replaceChildrenFromRenderedMarkup as render } from '../utils/dom.js';

export { renderDiscoveryView } from '../components/discoveryResults.js';

const labels = {
    starting: 'Starting scan…', running: 'Scanning', completed: 'Scan complete',
    cancelled: 'Cancelled · partial results', failed: 'Scan failed · try again', expired: 'Scan expired · scan again',
};

function elapsed(scan) {
    const end = scan.completedAt ? Date.parse(scan.completedAt) : Date.now();
    const seconds = Math.max(0, Math.floor((end - Date.parse(scan.startedAt)) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// Retain only this tab's view. Neither results nor local folder choices enter
// navigation, browser storage or the global state snapshots.
let workspace;

export function mountDiscovery(view) {
    workspace ??= createWorkspace(view.querySelector('.discovery'));
    return workspace.attach(view);
}

function createWorkspace(root) {
    const session = createScanSession();
    const $ = selector => root.querySelector(selector);
    const button = name => $(`[data-discover="${name}"]`);
    const locations = () => [...root.querySelectorAll('[data-location-key]:checked')].map(input => input.dataset.locationKey);
    const folders = [];
    const locationPaths = new Map();
    const panel = createWrappedPanel($('[data-wrapped]'));
    const switcher = $('.discovery-switch');
    const rows = $('[data-rows]');
    const details = $('[data-details]');
    const scope = $('#scan-scope');
    const start = button('start');
    const confirm = $('.discovery-confirm');
    let active, lastScan, importing = false, choosing = false, lastRows, savedScroll = 0;

    function syncSwitch() {
        const singleColumn = $('[data-pane="results"]').getClientRects().length > 0;
        const name = !singleColumn && root.dataset.pane === 'results' ? 'wrapped' : root.dataset.pane;
        for (const toggle of root.querySelectorAll('button[data-pane]')) {
            toggle.setAttribute('aria-pressed', String(toggle.dataset.pane === name));
        }
    }

    const layout = new ResizeObserver(syncSwitch);

    function pane(name) {
        root.dataset.pane = name;
        syncSwitch();
        details.hidden = name !== 'details';
        $('[data-wrapped]').hidden = !details.hidden;
    }

    function chooseFile(item, show = false) {
        active = item;
        $('[data-pane="details"]').disabled = !item;
        render(details, item ? renderDetails(item, session.snapshot.wrapped?.platform) : '');
        details.scrollTop = 0;
        if (show) {
            pane('details');
            details.querySelector('h2')?.focus({ preventScroll: true });
        }
    }

    function updateControls() {
        const { status, busy } = session.snapshot;
        const running = status === 'running';
        // A custom directory can also be one of the checked app folders.
        const count = new Set([...locations().map(key => locationPaths.get(key)), ...folders]).size;
        const label = count ? `Scan ${count} ${count === 1 ? 'folder' : 'folders'}` : 'Scan folders';
        start.textContent = !scope.hidden ? label
            : running ? 'Cancel' : status === 'starting' ? 'Starting…' : 'Scan again';
        start.disabled = busy || choosing || importing || !confirm.hidden || (!running && !count);
        start.className = running ? 'standard-button' : 'signature-button';
        button('scope').hidden = status === 'idle' || running || busy;
        $('fieldset').disabled = running || busy || choosing;
        button('add').disabled = folders.length >= 8;
    }

    function setScope(show) {
        scope.hidden = !show;
        button('scope').setAttribute('aria-expanded', String(show));
        // Keep a single action in tab order, next to the choices or above the results.
        const parent = $(show ? '.discovery-scope-actions' : '.discovery-header .discovery-actions');
        if (start.parentElement !== parent) parent.append(start);
    }

    function updateFolders() {
        render($('[data-custom]'), folders.map((path, i) => `<div>
            <code>${escapeHtml(path)}</code>
            <button type="button" class="standard-button" data-discover="remove" data-index="${i}">Remove</button>
        </div>`).join(''));
        updateControls();
    }

    async function loadLocations() {
        const presets = $('.discovery-folders');
        button('retry').hidden = true;
        try {
            const { data } = await api.getDatabaseDiscoveryLocations();
            for (const { key, path } of data) locationPaths.set(key, path);
            render(presets, renderLocations(data));
        } catch {
            presets.textContent = 'Could not load the app folders.';
            button('retry').hidden = false;
        }
        updateControls();
    }

    function updateSelection() {
        const { list } = session.snapshot;
        for (const input of root.querySelectorAll('[data-select]')) {
            input.checked = list.selected.has(input.closest('[data-row]').dataset.row);
        }
        const count = list.selected.size;
        button('select').disabled = !list.visible.some(item => !item.isAlreadyConnected);
        button('clear').disabled = !count;
        button('import').disabled = !count;
        button('import').textContent = count ? `Import ${formatNumber(count)} ${count === 1 ? 'database' : 'databases'}` : 'Import selected';
    }

    function updateRows() {
        const { list, wrapped } = session.snapshot;
        const source = $('[data-filter="sourceDirectory"]');
        if (list.sources.size !== source.options.length - 1) {
            source.options.length = 1;
            for (const label of list.sources) source.add(new Option(label, label));
            source.value = list.filters.sourceDirectory;
        }
        $('[data-visible]').textContent = `${formatNumber(list.visible.length)} visible of ${formatNumber(wrapped?.databaseCount)} found`;
        const html = renderRows(list);
        if (lastRows !== html) {
            const focused = rows.contains(document.activeElement) && document.activeElement !== rows ? document.activeElement : null;
            const id = focused?.closest('[data-row]')?.dataset.row;
            lastRows = html;
            render(rows, html);
            if (focused) {
                const replacement = rows.querySelector(`[data-row="${CSS.escape(id)}"]`);
                (replacement && findControl(replacement, focused) || $('[data-filter="search"]')).focus({ preventScroll: true });
            }
        }
        updateSelection();
        const pages = Math.ceil(list.visible.length / PAGE_SIZE);
        $('.discovery-pagination').hidden = pages <= 1;
        $('[data-range]').textContent = `Page ${list.page + 1} of ${pages}`;
        button('prev').disabled = !list.page;
        button('next').disabled = list.page + 1 >= pages;
    }

    function resetView(scan) {
        confirm.hidden = true;
        $('.discovery-import').hidden = false;
        rows.inert = false;
        $('[data-notice]').textContent = '';
        for (const input of root.querySelectorAll('[data-filter]')) {
            const value = scan.list.filters[input.dataset.filter];
            if (input.type === 'checkbox') input.checked = value;
            else input.value = value;
        }
        chooseFile(null);
        pane('results');
        setScope(['idle', 'expired'].includes(scan.status));
        rows.scrollTop = 0;
    }

    function update(change) {
        const scan = session.snapshot;
        const { status, wrapped, list, progress, interrupted } = scan;
        const reset = scan !== lastScan;
        if (reset) resetView(scan);
        lastScan = scan;
        updateControls();
        $('[data-scan]').hidden = status === 'idle';
        const title = interrupted ? 'Updates interrupted' : labels[status] || '';
        if ($('[data-scan-status]').textContent !== title) $('[data-scan-status]').textContent = title;
        button('resume').hidden = !interrupted;
        $('[data-counts]').textContent = progress
            ? `${formatNumber(wrapped.databaseCount)} found · ${formatNumber(wrapped.scannedFileCount)} files checked · ${formatNumber(progress.scannedDirectories)} folders · ${elapsed(scan)}`
            : '';
        const hasResults = wrapped?.databaseCount > 0;
        if (switcher.hidden === hasResults) {
            switcher.hidden = $('.discovery-side').hidden = !hasResults;
            syncSwitch();
        }
        $('[data-mobile-summary]').textContent = hasResults && ['completed', 'running'].includes(status)
            ? `${formatBytes(wrapped.totalSizeBytes)} total · ${formatNumber(wrapped.extensionlessCount)} without extension`
            : '';
        const coverage = $('[data-coverage]');
        const warnings = [];
        if (wrapped?.inaccessibleCount) warnings.push(`Limited coverage. Could not read ${formatNumber(wrapped.inaccessibleCount)} files or folders.`);
        if (status === 'completed' && !wrapped.databaseCount) warnings.push('No SQLite files found in these locations.');
        if (scan.more) warnings.push('Loading remaining matches…');
        coverage.hidden = !warnings.length;
        coverage.textContent = warnings.join(' ');
        $('[data-matches]').hidden = rows.hidden = !list.items.size;
        if (reset || change !== 'progress') updateRows();
        panel.update(hasResults ? wrapped : null);
    }

    function confirmation(open) {
        const count = session.snapshot.list.selected.size;
        confirm.hidden = !open;
        $('.discovery-import').hidden = open;
        rows.inert = open;
        $('[data-confirm-count]').textContent = `Add ${formatNumber(count)} selected ${count === 1 ? 'file' : 'files'} to Connections as read-only?`;
        updateControls();
        (open ? button('back') : button('import')).focus();
    }

    async function importFiles(scan) {
        if (confirm.hidden || !scan.list.selected.size || importing) return;
        importing = true;
        button('back').disabled = button('confirm').disabled = true;
        try {
            const ids = [...scan.list.selected];
            const { data } = await api.importDiscoveredDatabases(scan.id, ids);
            const failed = new Set(data.failed.map(row => row.id));
            for (const id of ids) {
                if (failed.has(id)) continue;
                scan.list.items.get(id).isAlreadyConnected = true;
                scan.list.selected.delete(id);
            }
            if (session.snapshot === scan) {
                filterResults(scan.list);
                updateRows();
                $('[data-notice]').textContent = `Added ${data.added.length} to Connections read-only.` +
                    (failed.size ? ` ${failed.size} failed and remain selected.` : '');
                confirmation(false);
                if (!failed.size) $('[data-filter="search"]').focus();
            }
            await refreshDiscoveredConnections(data.added);
        } finally {
            importing = false;
            button('back').disabled = button('confirm').disabled = false;
            updateControls();
        }
    }

    async function fileAction(action, scan, item) {
        if (!item) return;
        const message = $('[data-file-message]');
        if (action === 'copy') {
            try {
                await navigator.clipboard.writeText(item.path);
                message.textContent = 'Path copied.';
            } catch {
                message.textContent = 'Clipboard unavailable. Select the path above to copy it.';
            }
        } else if (action === 'reveal') {
            await api.revealDiscoveredDatabase(scan.id, item.id);
            message.textContent = 'Shown in file manager.';
        } else if (action === 'preview' && item.previewStatus !== 'loading') {
            item.previewStatus = 'loading';
            button('preview').disabled = true;
            message.textContent = 'Loading schema…';
            try {
                const { data } = await api.previewDiscoveredDatabase(scan.id, item.id);
                Object.assign(item, data, { isAlreadyConnected: item.isAlreadyConnected });
            } catch (error) {
                item.previewStatus = 'failed';
                if (error.status === 404) throw error;
            }
            if (active === item) {
                render(details, renderDetails(item, scan.wrapped.platform));
                if (!details.hidden && root.isConnected && document.activeElement === document.body) button('preview').focus({ preventScroll: true });
            }
        }
    }

    async function act(control, scan) {
        const { list } = scan;
        const action = control.dataset.discover;
        switch (action) {
            case 'start':
                if (scan.status === 'running') await session.cancel();
                else await session.start(locations(), folders);
                if (root.isConnected) start.focus({ preventScroll: true });
                break;
            case 'resume': return session.resume();
            case 'scope':
                setScope(scope.hidden);
                return updateControls();
            case 'retry': return loadLocations();
            case 'add': {
                choosing = true;
                updateControls();
                try {
                    const { data } = await api.chooseDiscoveryDirectory();
                    if (data?.path && !folders.includes(data.path)) folders.push(data.path);
                } finally {
                    choosing = false;
                    updateFolders();
                    button('add').focus();
                }
                break;
            }
            case 'remove':
                folders.splice(Number(control.dataset.index), 1);
                updateFolders();
                button('add').focus();
                break;
            case 'filters': {
                const filters = $('#scan-filters');
                filters.hidden = !filters.hidden;
                control.setAttribute('aria-expanded', String(!filters.hidden));
                control.setAttribute('aria-pressed', String(!filters.hidden));
                break;
            }
            case 'select':
                selectResults(list, list.visible, true);
                return updateSelection();
            case 'clear':
                list.selected.clear();
                return updateSelection();
            case 'prev':
            case 'next':
                list.page += action === 'next' ? 1 : -1;
                updateRows();
                rows.scrollTop = 0;
                rows.querySelector('button')?.focus({ preventScroll: true });
                break;
            case 'details': return chooseFile(list.items.get(control.closest('[data-row]').dataset.row), true);
            case 'import': return confirmation(true);
            case 'back': return confirmation(false);
            case 'confirm': return importFiles(scan);
            default: return fileAction(action, scan, active);
        }
    }

    root.addEventListener('click', event => {
        const toggle = event.target.closest('button[data-pane]');
        if (toggle) return pane(toggle.dataset.pane);
        const control = event.target.closest('[data-discover]');
        if (!control) return;
        const scan = session.snapshot;
        $('[data-notice]').textContent = '';
        act(control, scan).catch(error => {
            if (session.snapshot !== scan) return;
            if (error.status === 404 && scan.id) return session.expire();
            const notice = details.contains(control) ? $('[data-file-message]') : $('[data-notice]');
            notice.textContent = 'Could not complete the action. Check access and try again.';
        });
    });

    root.addEventListener('input', ({ target }) => {
        const { list } = session.snapshot;
        if (target.hasAttribute('data-location-key')) return updateControls();
        if (target.hasAttribute('data-select')) {
            const item = list.items.get(target.closest('[data-row]').dataset.row);
            selectResults(list, [item], target.checked);
            if (target.checked) chooseFile(item);
            updateSelection();
        }
        if (target.dataset.filter) {
            list.filters[target.dataset.filter] = target.type === 'checkbox' ? target.checked : target.value;
            filterResults(list);
            rows.scrollTop = 0;
            updateRows();
        }
    });

    root.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.repeat || event.isComposing || event.target.matches('input:not([type="checkbox"])')) return;
        if (!confirm.hidden && !importing) confirmation(false);
        else if (root.dataset.pane !== 'results') {
            pane('results');
            const row = active && $(`[data-row="${CSS.escape(active.id)}"] button`);
            (row || $('h1')).focus({ preventScroll: true });
        } else return;
        event.preventDefault();
        event.stopPropagation();
    });

    void loadLocations();
    return {
        attach(view) {
            if (!view.contains(root)) view.replaceChildren(root);
            const detach = session.mount(update);
            layout.observe(root);
            rows.scrollTop = savedScroll;
            const target = $('h1').getClientRects().length ? $('h1') : $('button[aria-pressed="true"]');
            target?.focus({ preventScroll: true });
            return () => {
                layout.disconnect();
                savedScroll = rows.scrollTop;
                detach();
            };
        },
    };
}
