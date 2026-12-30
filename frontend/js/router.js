function decodeRouteValue(value) {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

export function dataTablePath(mode, tableName, connectionId) {
    const root = mode === 'sheets' ? '/sheets' : '/browse';
    if (!tableName) return root;
    const query = connectionId == null ? '' : `?connection=${encodeURIComponent(connectionId)}`;
    return `${root}/${encodeURIComponent(tableName)}${query}`;
}

export function dataConnectionMismatch(route, active) {
    const id = route?.params?.connectionId;
    return route?.name === 'data' && id != null && id !== active?.id;
}

export function parseHash(hash = window.location.hash) {
    const normalized = hash.startsWith('#') ? hash.slice(1) : hash;
    const queryIndex = normalized.indexOf('?');
    const pathWithFragment = queryIndex >= 0 ? normalized.slice(0, queryIndex) : normalized;
    const queryWithFragment = queryIndex >= 0 ? normalized.slice(queryIndex + 1) : '';
    const pathFragmentIndex = pathWithFragment.indexOf('#');
    const queryFragmentIndex = queryWithFragment.indexOf('#');
    const pathname =
        pathFragmentIndex >= 0 ? pathWithFragment.slice(0, pathFragmentIndex) : pathWithFragment || '/';
    const routeFragment =
        pathFragmentIndex >= 0
            ? pathWithFragment.slice(pathFragmentIndex + 1)
            : queryFragmentIndex >= 0
              ? queryWithFragment.slice(queryFragmentIndex + 1)
              : null;
    const cleanPath = pathname || '/';
    const segments = cleanPath.split('/').filter(Boolean);
    const decodedRouteFragment = routeFragment ? decodeRouteValue(routeFragment) : null;

    if (segments.length === 0) {
        return { name: 'landing', path: '/', params: {} };
    }

    switch (segments[0]) {
        case 'discovery':
            return { name: 'discovery', path: '/discovery', params: {} };
        case 'connections':
            return { name: 'connections', path: '/connections', params: {} };
        case 'backups':
            return { name: 'backups', path: '/backups', params: {} };
        case 'overview':
            return { name: 'overview', path: '/overview', params: {} };
        case 'charts':
            return {
                name: 'charts',
                path: cleanPath,
                params: {
                    historyId: segments[1] ? decodeRouteValue(segments[1]) : null,
                },
            };
        case 'documents':
            return {
                name: 'documents',
                path: cleanPath,
                params: {
                    documentId: segments[1] ? decodeRouteValue(segments[1]) : null,
                },
            };
        case 'text-to-struct':
            return { name: 'textToStruct', path: '/text-to-struct', params: {} };
        case 'editor':
            if (segments[1] === 'results') {
                return { name: 'editorResults', path: '/editor/results', params: {} };
            }

            return { name: 'editor', path: '/editor', params: {} };
        case 'browse':
        case 'sheets':
        case 'data': {
            const mode = segments[0] === 'sheets' ? 'sheets' : 'browse';
            const tableName = segments[1] ? decodeRouteValue(segments[1]) : null;
            const query = new URLSearchParams(queryWithFragment.split('#')[0]);
            const connectionId = tableName ? query.get('connection') : null;
            return {
                name: 'data',
                path: dataTablePath(mode, tableName, connectionId),
                params: {
                    tableName,
                    mode,
                    connectionId,
                    // Legacy row bookmarks open the drawer once. Never copy a key into a new link.
                    rowPrimaryKey: segments[0] === 'data' ? decodedRouteFragment : null,
                },
            };
        }
        case 'structure':
            return {
                name: 'structure',
                path: cleanPath,
                params: {
                    tableName: segments[1] ? decodeRouteValue(segments[1]) : null,
                },
            };
        case 'table-designer':
            return {
                name: 'tableDesigner',
                path: cleanPath,
                params: {
                    isNew: segments[1] === 'new',
                    tableName: segments[1] && segments[1] !== 'new' ? decodeRouteValue(segments[1]) : null,
                },
            };
        case 'table-advisor':
            return {
                name: 'tableAdvisor',
                path: cleanPath,
                params: {
                    tableName: segments[1] ? decodeRouteValue(segments[1]) : null,
                },
            };
        case 'media-tagging':
            if (segments[1] === 'queue') {
                return { name: 'mediaTaggingQueue', path: '/media-tagging/queue', params: {} };
            }
            return { name: 'mediaTaggingSetup', path: '/media-tagging', params: {} };
        case 'settings':
            return { name: 'settings', path: '/settings', params: {} };
        case 'logs':
            return { name: 'logs', path: '/logs', params: {} };
        default:
            return { name: 'notFound', path: cleanPath, params: {} };
    }
}

export function createRouter(onRouteChange, beforeRouteChange) {
    let lastMenuHash = '#/';
    let navigationVersion = 0;

    function resolveRoute(hash) {
        const route = parseHash(hash);
        if (route.name !== 'logs') {
            lastMenuHash = route.name === 'data' ? `#${route.path}` : hash;
            if (hash !== lastMenuHash) window.history.replaceState(null, '', lastMenuHash);
        }
        return route;
    }

    const handleRouteChange = async () => {
        const version = ++navigationVersion;
        const hash = window.location.hash || '#/';
        const pending = beforeRouteChange?.();
        if (pending) {
            // hashchange also fires for native links and Back/Forward. Keep the
            // draft's URL while waiting, without triggering another route load.
            window.history.replaceState(null, '', lastMenuHash);
            if (!await pending || version !== navigationVersion) return;
            window.history.replaceState(null, '', hash);
        }
        return onRouteChange(resolveRoute(hash));
    };

    return {
        start(onStart = onRouteChange) {
            window.addEventListener('hashchange', handleRouteChange);
            // Fill the default URL without a second history entry or hashchange.
            if (!window.location.hash) window.history.replaceState(null, '', '#/');
            return onStart(resolveRoute(window.location.hash));
        },
        syncDataRoute(route) {
            // A selection changes the current entry without another route load.
            // A pending hashchange (including Back/Forward) owns the next entry.
            if (route.name !== 'data' || !route.params?.tableName || !route.params.connectionId) return;
            const hash = `#${route.path}`;
            if (hash === lastMenuHash || window.location.hash !== lastMenuHash) return;
            lastMenuHash = hash;
            window.history.replaceState(null, '', hash);
        },
        navigate(path) {
            const nextHash = path.startsWith('#') ? path : `#${path}`;

            if (window.location.hash === nextHash) {
                handleRouteChange();
                return;
            }

            window.location.hash = nextHash;
        },
        toggleLogs() {
            if (parseHash(window.location.hash).name === 'logs') {
                this.navigate(lastMenuHash);
                return;
            }

            lastMenuHash = window.location.hash || '#/';
            this.navigate('/logs');
        },
    };
}
