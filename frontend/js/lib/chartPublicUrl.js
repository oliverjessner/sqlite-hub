import { resolveLinkedChartUrl } from './linkedChartUrl.mjs';

export { resolveLinkedChartUrl };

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
