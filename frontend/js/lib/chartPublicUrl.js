export function buildChartPublicPath(chart, databaseId) {
    const normalizedDatabaseId = String(databaseId ?? '').trim();
    const chartId = Number(chart?.id);

    if (!normalizedDatabaseId || !Number.isSafeInteger(chartId) || chartId <= 0) {
        return '';
    }

    return `/${encodeURIComponent(normalizedDatabaseId)}/chart/${chartId}.png`;
}

export function buildChartPublicUrl(chart, databaseId, origin = null) {
    const pathname = buildChartPublicPath(chart, databaseId);

    if (!pathname) {
        return '';
    }

    const resolvedOrigin =
        origin === null
            ? typeof window !== 'undefined'
                ? String(window.location?.origin ?? '')
                : ''
            : String(origin ?? '').replace(/\/$/, '');

    return `${resolvedOrigin}${pathname}`;
}

// Only recognize SQLite Hub's PNG route, including the loopback origins
// written by earlier versions. Never substitute a different database ID.
const LINKED_CHART_URL = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?)?(\/([A-Za-z0-9_-]{1,128})\/chart\/([1-9]\d{0,15})\.png)$/;

export function resolveLinkedChartUrl(url) {
    const match = LINKED_CHART_URL.exec(url);
    if (!match || (match[1] && (Number(match[1]) < 1 || Number(match[1]) > 65535))) return null;
    const [, , path, databaseId, id] = match;
    if (!Number.isSafeInteger(Number(id))) return null;
    return { path, databaseId, id: Number(id) };
}

export function buildChartMarkdownImage(chart, databaseId) {
    const path = buildChartPublicPath(chart, databaseId);

    if (!resolveLinkedChartUrl(path)) return '';

    const altText = String(chart?.name || `Chart ${Number(chart.id)}`)
        .replace(/[\r\n]+/g, ' ')
        .replace(/\\/g, '\\\\')
        .replace(/\[/g, '\\[')
        .replace(/\]/g, '\\]');

    return `![${altText}](${path})`;
}
