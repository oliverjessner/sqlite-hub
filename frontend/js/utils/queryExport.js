import { renderTextExport } from '../lib/rowExport.mjs';
import { formatBlobPreview, isBlobPreview } from './format.js';

const textTypes = {
    csv: 'text/csv',
    tsv: 'text/tab-separated-values',
    md: 'text/markdown',
    json: 'application/json',
};

// An empty SELECT still has column headers. A mutation without RETURNING has none.
export function hasDisplayedRows(editor) {
    return Boolean(editor.result?.columns?.length && Array.isArray(editor.result.rows));
}

export function isQueryModified(editor) {
    return hasDisplayedRows(editor) && editor.sqlText !== (editor.result.sql ?? editor.lastExecutedSql);
}

export function getQueryExportState(editor) {
    const hasResult = hasDisplayedRows(editor);
    const result = editor.result;
    return {
        hasResult,
        modified: isQueryModified(editor),
        canRun: Boolean(editor.sqlText?.trim()),
        count: hasResult ? result.rows.length : 0,
        truncated: Boolean(hasResult && result.truncated),
        rowLimit: result?.rowLimit ?? null,
        sorted: Boolean(hasResult && editor.resultSortColumn),
        hasBlobPreviews: hasResult && result.rows.some(row => result.columns.some(column => isBlobPreview(row[column]))),
    };
}

function displayedValue(value) {
    return isBlobPreview(value) ? formatBlobPreview(value) : value;
}

// Only project result columns. Editable rows also carry private identity metadata.
export function displayedParquetPayload({ columns, rows }) {
    return { columns, rows: rows.map(row => columns.map(column => displayedValue(row[column]))) };
}

export function displayedTextExport({ columns, rows }, format, csvDelimiter) {
    return {
        text: renderTextExport({ columns, rows, format, csvDelimiter, mapValue: displayedValue }),
        mimeType: `${textTypes[format]};charset=utf-8`,
    };
}
