import { getDataCellReadonlyReason, getAdjacentDataCell, isNullableDataColumn } from './components/editableDataCell.js';
import { SHEET_BATCH_SIZE, SHEET_CACHE_SIZE, mergeSheetPage, sheetPageStart, sheetRow, sheetRowActions } from './utils/sheetRows.js';
import * as api from './api.js';
import { dataConnectionMismatch, dataTablePath } from './router.js';
import { formatBytes, formatCellValue, formatNumber, inferStatusTone, truncateMiddle } from './utils/format.js';
import {
    addTableDesignerColumn,
    addTableDesignerCheckConstraint,
    createTableDesignerDraftFromDuplicate,
    createTableDesignerDraftFromImport,
    createNewTableDesignerDraft,
    hydrateTableDesignerDraft,
    recalculateTableDesignerDraft,
    removeTableDesignerCheckConstraint,
    removeTableDesignerColumn,
    updateTableDesignerColumnField,
    updateTableDesignerConstraintField,
    updateTableDesignerDraftField,
} from './utils/tableDesigner.js';
import {
    analyzeQueryChartResult,
    buildDefaultQueryChartName,
    buildQueryChartResultColumns,
    buildSuggestedChartConfig,
    resolveUniqueQueryChartName,
    suggestQueryChartType,
    validateQueryChartConfig,
} from './lib/queryCharts.js';
import { buildChartMarkdownImage, buildChartPublicUrl } from './lib/chartPublicUrl.js';
import { MEDIA_TAGGING_DEFAULT_MAPPING_TABLE, MEDIA_TAGGING_DEFAULT_TAG_TABLE } from './lib/mediaTaggingDefaults.js';
import { buildTextExportFilename } from './utils/exportFilenames.js';
import { trackResultNumbers, trackEditedNumbers } from './utils/tableDuplicate.js';
import { downloadTextFile } from './utils/download.js';
import { displayedParquetPayload, displayedTextExport, hasDisplayedRows, isQueryModified } from './utils/queryExport.js';
import { createQueryTabStorage } from './utils/queryTabs.js';
import { getLinkedChartRange, toggleMarkdownTodoLine } from './utils/markdownDocuments.js';
import { buildRiskySqlBackupContext, detectRiskySqlOperations } from './utils/riskySql.js';
import {
    buildSyntheticDataMappings,
    getDefaultSyntheticOptions,
    normalizeSyntheticGeneratorType,
} from './utils/syntheticData.js';
import {
    normalizeConnectionTagKey,
    normalizeConnectionTagName,
} from './utils/connectionRegistry.js';
import { getTextToStructControls, getTextToStructFieldNames, validateTextToStructFields } from './lib/textToStruct.js';

const listeners = new Set();
const DEFAULT_SETTINGS = {
    defaultPageSize: 50,
    maxPageSize: 200,
    csvDelimiter: ',',
};
const DEFAULT_DATA_PAGE_SIZE = 50;
const DATA_PAGE_SIZES = [25, 50, 100, 250];
const DATA_FILTER_OPERATORS = new Set(['=', '!=', '<', '>', '<=', '>=', 'equals']);
const DATA_ROW_SIZE_STORAGE_KEY = 'data_row_size';
const CHARTS_HISTORY_TAB_STORAGE_KEY = 'charts_history_tab';
const QUERY_HISTORY_TAB_STORAGE_KEY = 'query_history_tab';
const COPY_COLUMN_SEPARATOR_STORAGE_KEY = 'sqlitehub.copyColumn.separator';
const COPY_COLUMN_WRAPPER_STORAGE_KEY = 'sqlitehub.copyColumn.wrapper';
const COPY_COLUMN_LINE_BREAKS_STORAGE_KEY = 'sqlitehub.copyColumn.lineBreaks';
const DATA_SHEET_LAYOUT_STORAGE_PREFIX = 'sqlite_hub_data_sheet_layout';
const DATA_SHEET_MIN_COLUMN_WIDTH = 96;
const DATA_SHEET_MAX_COLUMN_WIDTH = 480;
const DATA_SHEET_DEFAULT_COLUMN_WIDTH = 192;
const UI_PREFERENCE_STORAGE_KEYS = {
    sqlEditorHistoryVisible: 'sqlite_hub_sql_editor_history_visible',
    sqlEditorEditorVisible: 'sqlite_hub_sql_editor_editor_visible',
    sqlEditorActiveTab: 'sqlite_hub_sql_editor_active_tab',
    dataTablesVisible: 'sqlite_hub_data_tables_visible',
    dataSheetsTablesVisible: 'sqlite_hub_data_sheets_tables_visible',
    structureTablesVisible: 'sqlite_hub_structure_tables_visible',
    chartsHistoryVisible: 'sqlite_hub_charts_history_visible',
    chartsQueryVisible: 'sqlite_hub_charts_query_visible',
    chartsResultsVisible: 'sqlite_hub_charts_results_visible',
    chartsHeightPreset: 'sqlite_hub_charts_height_preset',
    tableDesignerTablesVisible: 'sqlite_hub_table_designer_tables_visible',
    tableDesignerSqlPreviewVisible: 'sqlite_hub_table_designer_sql_preview_visible',
    documentsVisible: 'sqlite_hub_documents_visible',
    documentsEditorVisible: 'sqlite_hub_documents_editor_visible',
    documentsPreviewVisible: 'sqlite_hub_documents_preview_visible',
    mediaTaggingViewerVisible: 'sqlite_hub_media_tagging_viewer_visible',
};
const QUERY_HISTORY_PAGE_SIZE = 30;
const QUERY_HISTORY_RUN_LIMIT = 8;
const LOG_PAGE_SIZE = 80;
const LOG_KINDS = new Set(['all', 'query', 'access']);
const LOG_RANGES = new Set(['1h', '24h', '7d', '30d', 'all']);
const LOG_ACTORS = new Set(['all', 'user', 'cli', 'api', 'mcp']);
const LOG_STATUSES = new Set(['all', 'success', 'error']);
const LOG_QUERY_TYPES = new Set(['all', 'select', 'insert', 'update', 'delete', 'pragma', 'create', 'alter', 'drop', 'other']);
const LOG_DESTRUCTIVE_FILTERS = new Set(['all', 'yes', 'no']);
const CHART_HEIGHT_PRESETS = new Set(['small', 'medium', 'large']);
const TYPE_GENERATION_TARGETS = new Set(['typescript', 'rust', 'kotlin', 'swift', 'go']);
const TYPE_GENERATION_NAMING = new Set(['preserve', 'camel', 'pascal', 'snake']);
const TYPE_GENERATION_NULLABLE = new Set(['native', 'optional']);
const TYPE_GENERATION_JSON_TYPES = new Set(['unknown', 'record', 'json-value']);
const EDITOR_RESULT_TABS = new Set(['results', 'performance', 'messages']);
const COPY_COLUMN_MODES = new Set(['column', 'column-with-header', 'first-10', 'markdown-todo']);
const TEXT_EXPORT_FORMAT_LABELS = {
    csv: 'CSV',
    tsv: 'TSV',
    md: 'Markdown',
    json: 'JSON',
    parquet: 'Parquet',
};
const MISSING_DATABASE_ERROR = {
    code: 'ACTIVE_DATABASE_REQUIRED',
    message: 'No active SQLite database selected.',
};
const TEXT_TO_STRUCT_PARSERS = new Set(['delimiter', 'lines', 'key-value', 'csv', 'tsv']);
const TEXT_TO_STRUCT_ERROR_MODES = new Set(['collect', 'skip', 'throw']);
const TEXT_TO_STRUCT_OUTPUTS = new Set(['json', 'jsonl', 'csv', 'tsv', 'markdown', 'yaml', 'sqlite']);
const TEXT_TO_STRUCT_FIELD_TYPES = new Set(['string', 'integer', 'float', 'boolean', 'date', 'array']);

function createTextToStructFieldId() {
    return globalThis.crypto?.randomUUID?.() ?? `text-field-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function createTextToStructField(overrides = {}) {
    return {
        id: createTextToStructFieldId(),
        name: '',
        type: 'string',
        required: false,
        trim: true,
        separator: ',',
        primaryKey: false,
        autoIncrement: false,
        unique: false,
        ...overrides,
    };
}

function createEmptyTextToStructResult() {
    return {
        output: '',
        table: '',
        stale: false,
        records: [],
        errors: [],
        metadata: null,
    };
}

function createClosedTableDesignerConstraintsDrawer() {
    return {
        visible: false,
        columnId: '',
        columnName: '',
        editingConstraintId: '',
        editor: null,
    };
}

let routeLoadVersion = 0;
let initializing = false;
let browseController = null;
let sheetRequest = null;
let dataSearchTimer = null;
let advisorController = null;
let backupDiffController = null;
let connectionsLoadVersion = 0;
let databaseStatusVersion = 0;
let databaseStatusTimer = null;
let editorExecutionVersion = 0;
let transactionStatusVersion = 0;
let finishTransactionSwitch = null;
let queryHistoryLoadVersion = 0;
let queryHistoryDetailLoadVersion = 0;
let queryHistorySearchTimer = null;
let desktopHistoryVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.sqlEditorHistoryVisible, true);
let chartsLoadVersion = 0;
let chartsDetailLoadVersion = 0;
let mediaTaggingPreviewVersion = 0;
let documentsLoadVersion = 0;
let lastOpenDocumentId = null;
let documentSave = null;
let documentNavigation = null;
let finishDocumentSaveError = null;
// Keep inactive drafts (including imported rows) out of getState()'s structured clones.
const designerWorkspaces = new Map();
let activeDesignerDraft = null;
let finishDiscardTableDraft = null;
let databaseDiscoveryPollTimer = null;

function readStoredDataPageSize(fallback = DEFAULT_DATA_PAGE_SIZE) {
    try {
        return normalizeDataPageSize(globalThis.localStorage?.getItem(DATA_ROW_SIZE_STORAGE_KEY), fallback);
    } catch {
        return fallback;
    }
}

function storeDataPageSize(pageSize) {
    try {
        globalThis.localStorage?.setItem(DATA_ROW_SIZE_STORAGE_KEY, String(pageSize));
    } catch {
        // Ignore unavailable browser storage; the in-memory setting still applies.
    }
}

function findQueryHistoryItemBySql(sql, snapshot = state) {
    const normalizedSql = String(sql ?? '').trim();

    if (!normalizedSql) {
        return null;
    }

    if (String(snapshot.editor.historyDetail?.rawSql ?? '').trim() === normalizedSql) {
        return snapshot.editor.historyDetail;
    }

    return snapshot.editor.history.find(entry => String(entry.rawSql ?? '').trim() === normalizedSql) ?? null;
}

function defaultQueryExportSource() {
    return hasDisplayedRows(state.editor) ? 'displayed' : 'run';
}

function canUseQueryExportSource(source) {
    if (source === 'displayed') return hasDisplayedRows(state.editor);
    return source === 'run' && Boolean(state.connections.active && state.editor.sqlText.trim());
}

function getCurrentQueryExportFilename(format, filename, source) {
    const queryText = source === 'displayed'
        ? state.editor.result?.sql ?? state.editor.lastExecutedSql
        : state.editor.sqlText;
    const historyItem = findQueryHistoryItemBySql(queryText);
    const fallback = historyItem?.displayTitle || 'query-results';

    return buildTextExportFilename(filename || fallback, { format, fallback });
}

function getCurrentDataTableExportFilename(format = 'csv', filename = '') {
    const fallback = state.dataBrowser.selectedTable || 'table';

    return buildTextExportFilename(filename || fallback, { format, fallback });
}

function readStoredBoolean(key, fallback) {
    try {
        const value = globalThis.localStorage?.getItem(key);

        if (value === 'true') {
            return true;
        }

        if (value === 'false') {
            return false;
        }

        return fallback;
    } catch {
        return fallback;
    }
}

function storeBoolean(key, value) {
    try {
        globalThis.localStorage?.setItem(key, String(Boolean(value)));
    } catch {
        // Ignore unavailable browser storage; the in-memory setting still applies.
    }
}

function readStoredString(key, fallback = '') {
    try {
        const value = globalThis.localStorage?.getItem(key);
        return value === null || value === undefined ? fallback : value;
    } catch {
        return fallback;
    }
}

function storeString(key, value) {
    try {
        globalThis.localStorage?.setItem(key, String(value ?? ''));
    } catch {
        // Ignore unavailable browser storage; the in-memory value still applies.
    }
}

function getDataSheetLayoutStorageKey(tableName) {
    const connectionId = state.connections.active?.id ?? 'active';
    return `${DATA_SHEET_LAYOUT_STORAGE_PREFIX}:${connectionId}:${String(tableName ?? '')}`;
}

function normalizeDataSheetColumnWidth(value) {
    const numericValue = Math.round(Number(value));
    if (!Number.isFinite(numericValue)) return DATA_SHEET_DEFAULT_COLUMN_WIDTH;
    return Math.min(DATA_SHEET_MAX_COLUMN_WIDTH, Math.max(DATA_SHEET_MIN_COLUMN_WIDTH, numericValue));
}

function readDataSheetLayout(tableName, columns = []) {
    let stored = null;
    try {
        stored = JSON.parse(globalThis.localStorage?.getItem(getDataSheetLayoutStorageKey(tableName)) ?? 'null');
    } catch {
        stored = null;
    }
    const available = [...new Set(columns.map(column => String(column)).filter(Boolean))];
    const order = [
        ...(Array.isArray(stored?.order) ? stored.order : []).filter(column => available.includes(column)),
        ...available.filter(column => !stored?.order?.includes?.(column)),
    ];
    const widths = Object.fromEntries(
        available.map(column => [column, normalizeDataSheetColumnWidth(stored?.widths?.[column])]),
    );
    return { order, widths };
}

function storeDataSheetLayout(tableName, layout) {
    try {
        globalThis.localStorage?.setItem(getDataSheetLayoutStorageKey(tableName), JSON.stringify(layout));
    } catch {
        // Ignore unavailable browser storage; the in-memory layout still applies.
    }
}

function applyDataSheetLayout(table) {
    if (!table || state.dataBrowser.mode !== 'sheets') return table;
    const layout = readDataSheetLayout(table.name, table.columns ?? []);
    state.dataBrowser.sheetColumnWidths = layout.widths;
    return { ...table, columns: layout.order };
}

function readCopyColumnPreferences() {
    return {
        separator: readStoredString(COPY_COLUMN_SEPARATOR_STORAGE_KEY, ','),
        wrapper: readStoredString(COPY_COLUMN_WRAPPER_STORAGE_KEY, '"'),
        lineBreaks: readStoredBoolean(COPY_COLUMN_LINE_BREAKS_STORAGE_KEY, false),
    };
}

function normalizeCopyColumnMode(mode) {
    const normalizedMode = String(mode ?? '').trim();
    return COPY_COLUMN_MODES.has(normalizedMode) ? normalizedMode : 'column';
}

function normalizeCopyColumnScope(scope) {
    return scope === 'charts' ? 'charts' : 'editor';
}

function getResultByCopyColumnScope(scope, snapshot = state) {
    return normalizeCopyColumnScope(scope) === 'charts' ? snapshot.charts.result : snapshot.editor.result;
}

function readStoredEditorActiveTab(fallback = 'messages') {
    try {
        const value = globalThis.localStorage?.getItem(UI_PREFERENCE_STORAGE_KEYS.sqlEditorActiveTab);
        return EDITOR_RESULT_TABS.has(value) ? value : fallback;
    } catch {
        return fallback;
    }
}

function storeEditorActiveTab(tab) {
    if (!EDITOR_RESULT_TABS.has(tab)) {
        return;
    }

    try {
        globalThis.localStorage?.setItem(UI_PREFERENCE_STORAGE_KEYS.sqlEditorActiveTab, tab);
    } catch {
        // Ignore unavailable browser storage; the in-memory setting still applies.
    }
}

function readStoredChartsHistoryTab(fallback = 'recent') {
    try {
        return normalizeChartsHistoryTab(globalThis.localStorage?.getItem(CHARTS_HISTORY_TAB_STORAGE_KEY) ?? fallback);
    } catch {
        return normalizeChartsHistoryTab(fallback);
    }
}

function storeChartsHistoryTab(tab) {
    try {
        globalThis.localStorage?.setItem(CHARTS_HISTORY_TAB_STORAGE_KEY, normalizeChartsHistoryTab(tab));
    } catch {
        // Ignore unavailable browser storage; the in-memory setting still applies.
    }
}

function readStoredChartsHeightPreset(fallback = 'medium') {
    return normalizeChartsHeightPreset(readStoredString(UI_PREFERENCE_STORAGE_KEYS.chartsHeightPreset, fallback));
}

function storeChartsHeightPreset(preset) {
    const normalizedPreset = normalizeChartsHeightPreset(preset);
    storeString(UI_PREFERENCE_STORAGE_KEYS.chartsHeightPreset, normalizedPreset);
}

function readStoredQueryHistoryTab(fallback = 'recent') {
    try {
        return normalizeQueryHistoryTab(globalThis.localStorage?.getItem(QUERY_HISTORY_TAB_STORAGE_KEY) ?? fallback);
    } catch {
        return normalizeQueryHistoryTab(fallback);
    }
}

function storeQueryHistoryTab(tab) {
    try {
        globalThis.localStorage?.setItem(QUERY_HISTORY_TAB_STORAGE_KEY, normalizeQueryHistoryTab(tab));
    } catch {
        // Ignore unavailable browser storage; the in-memory setting still applies.
    }
}

function normalizeSetValue(value, allowedValues, fallback) {
    const normalized = String(value ?? fallback).trim().toLowerCase();
    return allowedValues.has(normalized) ? normalized : fallback;
}

function normalizeLogFilters(filters = {}) {
    return {
        kind: normalizeSetValue(filters.kind, LOG_KINDS, 'all'),
        range: normalizeSetValue(filters.range, LOG_RANGES, 'all'),
        actor: normalizeSetValue(filters.actor, LOG_ACTORS, 'all'),
        status: normalizeSetValue(filters.status, LOG_STATUSES, 'all'),
        queryType: normalizeSetValue(filters.queryType, LOG_QUERY_TYPES, 'all'),
        destructive: normalizeSetValue(filters.destructive, LOG_DESTRUCTIVE_FILTERS, 'all'),
        searchInput: String(filters.searchInput ?? filters.search ?? ''),
        search: String(filters.search ?? filters.searchInput ?? '').trim(),
    };
}

function createLogsState(filters = normalizeLogFilters()) {
    return {
        items: [],
        total: 0,
        limit: LOG_PAGE_SIZE,
        offset: 0,
        hasMore: false,
        loading: false,
        loadingMore: false,
        error: null,
        filters,
        metadata: null,
    };
}

const tabStorage = createQueryTabStorage();
let sqlTabSaveTimer = null;

const state = {
    ready: false,
    route: { name: 'landing', path: '/', params: {} },
    modal: null,
    toasts: [],
    connections: {
        recent: [],
        active: null,
        sessionId: null,
        transactionId: null,
        resolvingTransaction: false,
        tags: [],
        searchQuery: '',
        selectedTagIds: [],
        loading: false,
        backupLoading: false,
        highlightedConnectionIds: [],
        error: null,
    },
    backups: {
        items: [],
        loading: false,
        operationLoading: false,
        error: null,
        diff: createEmptyBackupDiffState(),
    },
    settings: {
        data: { ...DEFAULT_SETTINGS },
        section: 'information',
        apiTokens: [],
        tokenDatabase: null,
        createdApiToken: null,
        tokenSaving: false,
        loading: false,
        error: null,
        appVersion: null,
        sqliteVersion: null,
        versionCheck: null,
        versionCheckLoading: false,
        versionCheckError: null,
        mcpStatus: null,
        mcpStatusLoading: false,
        mcpStatusError: null,
    },
    databaseStatus: null,
    overview: {
        data: null,
        loading: false,
        error: null,
        detailsLoading: false,
        detailsError: null,
        checking: false,
        checkError: null,
    },
    logs: createLogsState(),
    dataBrowser: {
        mode: 'browse',
        compact: false,
        filterVisible: false,
        editingCell: null,
        savingCell: null,
        tables: [],
        selectedTable: null,
        tablesVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.dataTablesVisible, true),
        tablesVisibleByMode: {
            browse: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.dataTablesVisible, true),
            sheets: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.dataSheetsTablesVisible, true),
        },
        table: null,
        sheetColumnWidths: {},
        sheetSchemaChanging: false,
        sheetInsertingRow: false,
        sheetOpeningRow: false,
        newSheetRow: null,
        loading: false,
        tableLoading: false,
        sheetsLoadingMore: false,
        sheetsHasMore: false,
        sheetRevision: 0,
        deleting: false,
        page: 1,
        pageSize: readStoredDataPageSize(),
        sortColumn: null,
        sortDirection: null,
        searchQuery: '',
        tableSearchQuery: '',
        searchColumn: '',
        filterOperator: '=',
        selectedRowIndex: null,
        selectedRow: null,
        pendingOpenRow: null,
        exportLoading: false,
        error: null,
        saveError: null,
    },
    tableAdvisor: {
        tables: [],
        selectedTableName: null,
        result: null,
        lastAnalysis: null,
        running: false,
        progress: null,
        cancelled: false,
        sample: false,
        loading: false,
        analysisLoading: false,
        error: null,
        analysisError: null,
    },
    editor: {
        ...tabStorage.load(null),
        lastClosedQueryTab: null,
        editorPanelVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.sqlEditorEditorVisible, true),
        history: [],
        historyCompact: false,
        historyPanelVisible: desktopHistoryVisible,
        historyLoading: false,
        historyLoadingMore: false,
        historyError: null,
        historyTab: readStoredQueryHistoryTab(),
        historySearchInput: '',
        historySearch: '',
        historyPageSize: QUERY_HISTORY_PAGE_SIZE,
        historyTotal: 0,
        historyHasMore: false,
        historyActiveId: null,
        historySelectedId: null,
        historyDetail: null,
        historyRuns: [],
        historyDetailLoading: false,
        historyDetailError: null,
        activeTab: readStoredEditorActiveTab(),
        executing: false,
        result: null,
        resultRevision: 0,
        lastExecutedSql: '',
        resultSortColumn: null,
        resultSortDirection: null,
        error: null,
        exportLoading: false,
        selectedRowIndex: null,
        deleting: false,
        saveError: null,
    },
    charts: {
        loaded: false,
        queries: [],
        loading: false,
        error: null,
        historyTab: readStoredChartsHistoryTab(),
        historySearchInput: '',
        historySearch: '',
        historyPanelVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsHistoryVisible, true),
        detailPanelVisible: false,
        selectedHistoryId: null,
        chartHeightPreset: readStoredChartsHeightPreset(),
        queryVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsQueryVisible, true),
        resultsVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsResultsVisible, true),
        detail: null,
        detailLoading: false,
        detailError: null,
        result: null,
        resultLoading: false,
        resultError: null,
    },
    documents: {
        items: [],
        folders: [],
        selectedId: null,
        selected: null,
        searchQuery: '',
        draftFilename: '',
        draftContent: '',
        dirty: false,
        documentsVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.documentsVisible, true),
        editorVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.documentsEditorVisible, true),
        previewVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.documentsPreviewVisible, true),
        creating: false,
        changing: false,
        loading: false,
        detailLoading: false,
        saving: false,
        deleting: false,
        error: null,
        saveError: null,
    },
    textToStruct: {
        input: '',
        parser: {
            type: 'delimiter',
            delimiter: '|',
            separator: ':',
            header: true,
        },
        fields: [createTextToStructField()],
        deduplicate: false,
        deduplicateFields: [],
        errors: 'collect',
        output: 'json',
        outputOptions: {
            table: 'items',
            createTable: true,
        },
        result: createEmptyTextToStructResult(),
        converting: false,
        error: null,
    },
    tableDesigner: {
        tables: [],
        selectedTableName: null,
        draft: null,
        tablesVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.tableDesignerTablesVisible, true),
        sqlPreviewVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.tableDesignerSqlPreviewVisible, true),
        hasDraft: false,
        hasNewDraft: false,
        otherDraftNames: [],
        constraintsDrawer: createClosedTableDesignerConstraintsDrawer(),
        loading: false,
        detailLoading: false,
        saving: false,
        searchQuery: '',
        supportedTypes: [],
        error: null,
        saveError: null,
    },
    structure: {
        data: null,
        selectedName: null,
        detail: null,
        tablesVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.structureTablesVisible, true),
        tableSearchQuery: '',
        loading: false,
        detailLoading: false,
        error: null,
    },
    mediaTagging: {
        loading: false,
        previewLoading: false,
        saving: false,
        creatingTag: false,
        removingTagKey: null,
        applying: false,
        error: null,
        persistedConfig: null,
        persistedAt: null,
        connection: null,
        draft: null,
        suggestedConfig: null,
        schemaTables: [],
        tagTableColumns: [],
        mediaTableColumns: [],
        pathCandidates: [],
        booleanCandidates: [],
        defaultQueries: {
            untaggedQuery: '',
            taggedQuery: '',
        },
        mappingCandidates: [],
        mappingSelection: {
            selectedTableName: '',
            autoDetected: false,
        },
        tags: [],
        workflow: null,
        issues: [],
        dismissedIssueKeys: [],
        selectedTagKeys: [],
        workflowMediaDetailsVisible: readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.mediaTaggingViewerVisible, true),
        workflowMediaRotationDegrees: 0,
        skippedMediaKeys: [],
        tagFormValues: {},
    },
};

function emitChange(change) {
    // Keep the loading message until the latest route can use the restored connection and tabs.
    if (initializing) return;
    listeners.forEach(listener => listener(getState(), change));
}

function clone(value) {
    return structuredClone(value);
}

function createEmptyMediaTaggingDraft() {
    return {
        tagTable: MEDIA_TAGGING_DEFAULT_TAG_TABLE,
        mediaTable: '',
        pathColumn: '',
        taggedColumn: '',
        untaggedQuery: '',
        taggedQuery: '',
        mappingTable: MEDIA_TAGGING_DEFAULT_MAPPING_TABLE,
    };
}

function normalizeMediaTaggingDraft(draft = {}) {
    return {
        tagTable: MEDIA_TAGGING_DEFAULT_TAG_TABLE,
        mediaTable: String(draft.mediaTable ?? '').trim(),
        pathColumn: String(draft.pathColumn ?? '').trim(),
        taggedColumn: String(draft.taggedColumn ?? '').trim(),
        untaggedQuery: String(draft.untaggedQuery ?? ''),
        taggedQuery: String(draft.taggedQuery ?? ''),
        mappingTable: MEDIA_TAGGING_DEFAULT_MAPPING_TABLE,
    };
}

function areMediaTaggingDraftsEqual(left, right) {
    return JSON.stringify(normalizeMediaTaggingDraft(left)) === JSON.stringify(normalizeMediaTaggingDraft(right));
}

function getMediaTaggingCoreSignature(draft = {}) {
    const normalized = normalizeMediaTaggingDraft(draft);

    return JSON.stringify({
        tagTable: normalized.tagTable,
        mediaTable: normalized.mediaTable,
        pathColumn: normalized.pathColumn,
        taggedColumn: normalized.taggedColumn,
        untaggedQuery: normalized.untaggedQuery,
        taggedQuery: normalized.taggedQuery,
        mappingTable: normalized.mappingTable,
    });
}

function buildMediaTaggingTagFormValues(columns = [], previousValues = {}) {
    return Object.fromEntries(
        columns.map(column => {
            const previousValue = previousValues?.[column.name];

            if (previousValue !== undefined) {
                return [column.name, previousValue];
            }

            if (column.uiRole === 'parent-toggle') {
                return [column.name, false];
            }

            if (column.inputKind === 'checkbox') {
                return [column.name, false];
            }

            return [column.name, ''];
        }),
    );
}

function intersectMediaTaggingKeys(candidateKeys = [], allowedKeys = []) {
    const allowedSet = new Set(allowedKeys);
    return candidateKeys.filter(key => allowedSet.has(key));
}

function normalizeError(error) {
    if (!error) {
        return null;
    }

    return {
        code: error.code ?? 'REQUEST_FAILED',
        message: error.message ?? 'Request failed.',
        status: error.status ?? error.diagnostics?.statusCode ?? null,
        sqliteCode: error.sqliteCode ?? null,
        details: error.details ?? null,
        diagnostics: error.diagnostics ?? null,
        warnings: error.warnings ?? [],
    };
}

function getMediaTaggingIssueKey(issue = {}) {
    return `issue:${String(issue.scope ?? '').trim()}:${String(issue.code ?? '').trim()}:${String(issue.message ?? '').trim()}`;
}

function getMediaTaggingRouteErrorKey(error = {}) {
    return `route:${String(error.code ?? '').trim()}:${String(error.message ?? '').trim()}`;
}

function createEmptyBackupDiffState() {
    return {
        visible: false,
        backupId: null,
        backupName: '',
        backupCreatedAt: null,
        currentLabel: '',
        activeTab: 'schema',
        progress: null,
        loading: false,
        error: null,
        data: null,
    };
}

function resetBackupDiff() {
    if (state.modal?.kind === 'backup-restore-preview') state.modal = null;
    if (backupDiffController) {
        backupDiffController.abort();
        backupDiffController = null;
        state.backups.operationLoading = false;
    }
    state.backups.diff = createEmptyBackupDiffState();
}

function syncDismissedMediaTaggingIssues() {
    const availableKeys = new Set();

    if (state.mediaTagging.error) {
        availableKeys.add(getMediaTaggingRouteErrorKey(state.mediaTagging.error));
    }

    for (const issue of state.mediaTagging.issues ?? []) {
        availableKeys.add(getMediaTaggingIssueKey(issue));
    }

    state.mediaTagging.dismissedIssueKeys = (state.mediaTagging.dismissedIssueKeys ?? []).filter(key =>
        availableKeys.has(key),
    );
}

function setActiveQueryHistoryItem(historyId) {
    const normalizedId = Number(historyId);

    if (!Number.isInteger(normalizedId) || normalizedId < 1) {
        return null;
    }

    state.editor.historyActiveId = normalizedId;
    return normalizedId;
}

function clearQueryHistoryDetailState() {
    queryHistoryDetailLoadVersion += 1;
    state.editor.historySelectedId = null;
    state.editor.historyDetail = null;
    state.editor.historyRuns = [];
    state.editor.historyDetailLoading = false;
    state.editor.historyDetailError = null;
}

function requiresActiveDatabase(routeName) {
    return [
        'overview',
        'backups',
        'logs',
        'data',
        'editor',
        'editorResults',
        'charts',
        'documents',
        'structure',
        'tableDesigner',
        'tableAdvisor',
        'mediaTaggingSetup',
        'mediaTaggingQueue',
    ].includes(routeName);
}

function isMediaTaggingRouteName(routeName) {
    return routeName === 'mediaTaggingSetup' || routeName === 'mediaTaggingQueue';
}

function getConnectionIdentity(connection) {
    return connection?.id ?? connection?.path ?? null;
}

function hasLoadedMediaTaggingForActiveConnection() {
    const activeConnectionId = getConnectionIdentity(state.connections.active);

    return (
        Boolean(activeConnectionId) &&
        getConnectionIdentity(state.mediaTagging.connection) === activeConnectionId &&
        !state.mediaTagging.loading &&
        (state.mediaTagging.draft !== null || state.mediaTagging.suggestedConfig !== null)
    );
}

function normalizeMediaTaggingRotationDegrees(value) {
    const numericValue = Number(value);

    if (!Number.isFinite(numericValue)) {
        return 0;
    }

    return (((Math.round(numericValue / 90) * 90) % 360) + 360) % 360;
}

function normalizeDataPageSize(value, fallback = 50) {
    const numericValue = Number(value);

    if (DATA_PAGE_SIZES.includes(numericValue)) {
        return numericValue;
    }

    return fallback;
}

function normalizeSortDirection(value) {
    return String(value ?? '')
        .trim()
        .toLowerCase() === 'desc'
        ? 'desc'
        : 'asc';
}

function getNextSortDirection(currentColumn, currentDirection, nextColumn) {
    if (currentColumn === nextColumn) {
        return normalizeSortDirection(currentDirection) === 'asc' ? 'desc' : 'asc';
    }

    return 'asc';
}

function canEditQueryResult(snapshot = state) {
    return Boolean(snapshot.editor.result?.editing?.enabled) && !snapshot.connections.active?.readOnly;
}

function resetDataBrowserSearch() {
    state.dataBrowser.searchQuery = '';
    state.dataBrowser.searchColumn = '';
    state.dataBrowser.filterOperator = '=';
}

function isDataBrowserTextColumn(columnName) {
    const column = (state.dataBrowser.table?.columnMeta ?? []).find(item => item.name === columnName);

    return String(column?.affinity ?? '').toUpperCase() === 'TEXT';
}

function normalizeDataFilterOperatorForColumn(operator, columnName) {
    const normalizedOperator = DATA_FILTER_OPERATORS.has(operator) ? operator : '=';

    if (normalizedOperator === 'equals' && !isDataBrowserTextColumn(columnName)) {
        return '=';
    }

    return normalizedOperator;
}

function resetDataBrowserTableSearch() {
    state.dataBrowser.tableSearchQuery = '';
}

function resetDataBrowserSort() {
    state.dataBrowser.sortColumn = null;
    state.dataBrowser.sortDirection = null;
}

function resetEditorResultSort() {
    state.editor.resultSortColumn = null;
    state.editor.resultSortDirection = null;
}

function getSortableEditorValue(value) {
    if (value === null || value === undefined) {
        return { rank: 0, value: '' };
    }

    if (typeof value === 'number') {
        return { rank: 1, value };
    }

    if (typeof value === 'boolean') {
        return { rank: 2, value: value ? 1 : 0 };
    }

    if (typeof value === 'string') {
        return { rank: 3, value };
    }

    if (value && typeof value === 'object' && value.__type === 'blob') {
        return {
            rank: 4,
            value: `${value.sizeBytes ?? 0}:${value.hexPreview ?? ''}`,
        };
    }

    return { rank: 5, value: JSON.stringify(value) };
}

function compareEditorValues(left, right) {
    const leftValue = getSortableEditorValue(left);
    const rightValue = getSortableEditorValue(right);

    if (leftValue.rank !== rightValue.rank) {
        return leftValue.rank - rightValue.rank;
    }

    if (typeof leftValue.value === 'number' && typeof rightValue.value === 'number') {
        return leftValue.value - rightValue.value;
    }

    return String(leftValue.value).localeCompare(String(rightValue.value), undefined, {
        numeric: true,
        sensitivity: 'base',
    });
}

function sortEditorResultRows(rows, sortColumn, sortDirection) {
    if (!sortColumn) {
        return [...(rows ?? [])];
    }

    const directionMultiplier = normalizeSortDirection(sortDirection) === 'desc' ? -1 : 1;

    return [...(rows ?? [])].sort(
        (left, right) => compareEditorValues(left?.[sortColumn], right?.[sortColumn]) * directionMultiplier,
    );
}

function buildUpdatedEditorResultRow(existingRow, updatedSourceRow, editableColumns) {
    const nextRow = {
        ...existingRow,
        __identity: updatedSourceRow?.__identity ?? existingRow?.__identity ?? null,
    };

    editableColumns.forEach(column => {
        if (column.sourceColumn === 'rowid') {
            nextRow[column.resultName] =
                updatedSourceRow?.__identity?.values?.rowid ?? existingRow?.[column.resultName] ?? null;
            return;
        }

        nextRow[column.resultName] = updatedSourceRow?.[column.sourceColumn] ?? null;
    });

    trackEditedNumbers(existingRow, nextRow, editableColumns);
    return nextRow;
}

function getCurrentStructureEntry(snapshot = state) {
    const entries = snapshot.structure.data?.entries ?? [];
    return entries.find(entry => entry.name === snapshot.structure.selectedName) ?? null;
}

function resolveStructureSelectedName(structure, preferredName) {
    const entries = structure?.entries ?? [];

    if (preferredName && entries.some(entry => entry.name === preferredName)) {
        return preferredName;
    }

    return structure?.grouped?.tables?.[0]?.name ?? entries[0]?.name ?? null;
}

function getTableDesignerContext(snapshot = state) {
    return {
        catalogTables: snapshot.tableDesigner.tables ?? [],
        supportedTypes: snapshot.tableDesigner.supportedTypes ?? [],
        readOnly: Boolean(snapshot.connections.active?.readOnly),
    };
}

function decorateTableDesignerDraft(draft, snapshot = state) {
    if (!draft) {
        return null;
    }

    return hydrateTableDesignerDraft(draft, getTableDesignerContext(snapshot));
}

function buildDeleteRowPreview(fields = []) {
    return fields
        .filter(field => field && field.label)
        .slice(0, 8)
        .map(field => {
            const fullValue = formatCellValue(field.value);

            return {
                label: String(field.label),
                value: truncateMiddle(fullValue, 96),
                fullValue,
            };
        });
}

function buildFallbackDeleteRowPreview(row) {
    return buildDeleteRowPreview(
        Object.entries(row ?? {})
            .filter(([key]) => key !== '__identity')
            .map(([key, value]) => ({
                label: key,
                value,
            })),
    );
}

function areRowIdentitiesEqual(left, right) {
    if (!left || !right || left.kind !== right.kind) {
        return false;
    }

    return (
        JSON.stringify(left.columns ?? []) === JSON.stringify(right.columns ?? []) &&
        JSON.stringify(left.values ?? null) === JSON.stringify(right.values ?? null)
    );
}

function getSelectedDataBrowserRow(snapshot = state) {
    if (snapshot.dataBrowser.selectedRow) {
        return snapshot.dataBrowser.selectedRow;
    }

    const rowIndex = snapshot.dataBrowser.selectedRowIndex;

    if (typeof rowIndex !== 'number') {
        return null;
    }

    return snapshot.dataBrowser.table?.rows?.[rowIndex] ?? null;
}

export function findDataBrowserRowIndexByIdentity(rows = [], identity) {
    if (!identity) {
        return -1;
    }

    return rows.findIndex(row => areRowIdentitiesEqual(row?.__identity, identity));
}

function coerceDataRouteIdentityValue(column, value) {
    const text = String(value ?? '');
    const affinity = String(column?.affinity ?? '').toUpperCase();

    if (['INTEGER', 'REAL', 'NUMERIC'].includes(affinity) && text.trim() !== '') {
        const numberValue = Number(text);

        if (Number.isFinite(numberValue)) {
            return numberValue;
        }
    }

    return value;
}

function parseCompositeDataRoutePrimaryKey(rawValue) {
    try {
        const parsed = JSON.parse(rawValue);

        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed;
        }
    } catch {
        return null;
    }

    return null;
}

function buildDataRouteRowIdentity(table, rawPrimaryKey) {
    const primaryKeyValue = String(rawPrimaryKey ?? '').trim();
    const identityStrategy = table?.identityStrategy ?? null;

    if (!primaryKeyValue || !identityStrategy) {
        return null;
    }

    if (identityStrategy.type === 'rowid') {
        const numberValue = Number(primaryKeyValue);

        return {
            kind: 'rowid',
            values: {
                rowid: Number.isInteger(numberValue) ? numberValue : primaryKeyValue,
            },
        };
    }

    if (identityStrategy.type !== 'primaryKey') {
        return null;
    }

    const columns = identityStrategy.columns ?? [];

    if (columns.length === 1) {
        const columnName = columns[0];
        const column = table?.columnMeta?.find(candidate => candidate.name === columnName);

        return {
            kind: 'primaryKey',
            columns,
            values: {
                [columnName]: coerceDataRouteIdentityValue(column, primaryKeyValue),
            },
        };
    }

    const parsedValue = parseCompositeDataRoutePrimaryKey(primaryKeyValue);

    if (!parsedValue || columns.some(columnName => !Object.prototype.hasOwnProperty.call(parsedValue, columnName))) {
        return null;
    }

    return {
        kind: 'primaryKey',
        columns,
        values: Object.fromEntries(
            columns.map(columnName => {
                const column = table?.columnMeta?.find(candidate => candidate.name === columnName);
                return [columnName, coerceDataRouteIdentityValue(column, parsedValue[columnName])];
            }),
        ),
    };
}

function clearDataBrowserRowSelectionState() {
    state.dataBrowser.selectedRowIndex = null;
    state.dataBrowser.selectedRow = null;
}

function resolveDataBrowserRowSelection(rowIndex, identity = null) {
    const hasRowIndex =
        rowIndex !== null && rowIndex !== undefined && (typeof rowIndex !== 'string' || rowIndex.trim() !== '');
    const numericIndex = hasRowIndex ? Number(rowIndex) : NaN;

    if (Number.isInteger(numericIndex) && numericIndex >= 0) {
        const indexedRow = state.dataBrowser.table?.rows?.[numericIndex] ?? null;

        if (indexedRow?.__identity) {
            return {
                row: indexedRow,
                rowIndex: numericIndex,
                identity: indexedRow.__identity,
            };
        }
    }

    const selectedRow = getSelectedDataBrowserRow();
    const selectedIdentity = identity ?? selectedRow?.__identity ?? null;

    if (
        !selectedRow?.__identity ||
        !selectedIdentity ||
        !areRowIdentitiesEqual(selectedRow.__identity, selectedIdentity)
    ) {
        return {
            row: null,
            rowIndex: null,
            identity: selectedIdentity,
        };
    }

    return {
        row: selectedRow,
        rowIndex: null,
        identity: selectedIdentity,
    };
}

function normalizeQueryHistoryTab(value) {
    return ['recent', 'saved', 'unsaved', 'failed'].includes(value) ? value : 'recent';
}

function findQueryHistoryItem(historyId, snapshot = state) {
    return snapshot.editor.history.find(entry => String(entry.id) === String(historyId)) ?? null;
}

function resolveQueryHistoryItem(historyId, snapshot = state) {
    const historyIdAsString = String(historyId);

    if (String(snapshot.editor.historyDetail?.id ?? '') === historyIdAsString) {
        return snapshot.editor.historyDetail;
    }

    if (String(snapshot.charts.detail?.item?.id ?? '') === historyIdAsString) {
        return snapshot.charts.detail.item;
    }

    return findQueryHistoryItem(historyId, snapshot);
}

function clearQueryHistorySearchTimer() {
    if (!queryHistorySearchTimer) {
        return;
    }

    window.clearTimeout(queryHistorySearchTimer);
    queryHistorySearchTimer = null;
}

function resetQueryHistoryState({ preserveSearch = true } = {}) {
    queryHistoryLoadVersion += 1;
    state.editor.history = [];
    state.editor.historyLoading = false;
    state.editor.historyLoadingMore = false;
    state.editor.historyError = null;
    state.editor.historyTotal = 0;
    state.editor.historyHasMore = false;
    state.editor.historyActiveId = null;
    clearQueryHistoryDetailState();

    if (!preserveSearch) {
        clearQueryHistorySearchTimer();
        state.editor.historySearchInput = '';
        state.editor.historySearch = '';
    }
}

function resetChartsState() {
    chartsLoadVersion += 1;
    chartsDetailLoadVersion += 1;
    state.charts.loaded = false;
    state.charts.queries = [];
    state.charts.loading = false;
    state.charts.error = null;
    state.charts.historyTab = readStoredChartsHistoryTab(state.charts.historyTab);
    state.charts.historySearchInput = '';
    state.charts.historySearch = '';
    state.charts.historyPanelVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsHistoryVisible, true);
    state.charts.detailPanelVisible = false;
    state.charts.selectedHistoryId = null;
    state.charts.chartHeightPreset = readStoredChartsHeightPreset(state.charts.chartHeightPreset);
    state.charts.queryVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsQueryVisible, true);
    state.charts.resultsVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsResultsVisible, true);
    state.charts.detail = null;
    state.charts.detailLoading = false;
    state.charts.detailError = null;
    state.charts.result = null;
    state.charts.resultLoading = false;
    state.charts.resultError = null;
}

function resetDocumentsState() {
    documentsLoadVersion += 1;
    state.documents.items = [];
    state.documents.folders = [];
    state.documents.selectedId = null;
    state.documents.selected = null;
    state.documents.searchQuery = '';
    state.documents.draftFilename = '';
    state.documents.draftContent = '';
    state.documents.dirty = false;
    state.documents.loading = false;
    state.documents.detailLoading = false;
    state.documents.saving = false;
    state.documents.deleting = false;
    state.documents.error = null;
    state.documents.saveError = null;
}

function applyCurrentDocument(document) {
    state.documents.selectedId = document?.id ?? null;
    state.documents.selected = document ?? null;
    state.documents.draftFilename = document?.filename ?? '';
    state.documents.draftContent = document?.content ?? '';
    state.documents.dirty = false;
    state.documents.saveError = null;

    if (document?.id) {
        lastOpenDocumentId = document.id;
    }
}

function upsertDocumentSummary(document) {
    if (!document?.id) {
        return;
    }

    const summary = {
        id: document.id,
        databaseKey: document.databaseKey,
        folderId: document.folderId ?? null,
        title: document.title,
        filename: document.filename,
        contentLength: document.contentLength,
        createdAt: document.createdAt,
        updatedAt: document.updatedAt,
    };
    const existingIndex = state.documents.items.findIndex(item => item.id === document.id);

    if (existingIndex >= 0) {
        state.documents.items.splice(existingIndex, 1, summary);
    } else {
        state.documents.items.unshift(summary);
    }

    state.documents.items.sort((left, right) => {
        const leftTime = Date.parse(left.updatedAt ?? '') || 0;
        const rightTime = Date.parse(right.updatedAt ?? '') || 0;
        return rightTime - leftTime || String(left.id).localeCompare(String(right.id));
    });
}

function resolveDocumentSelection(route) {
    const requestedId = String(route.params?.documentId ?? '').trim();

    if (requestedId && state.documents.items.some(item => String(item.id) === requestedId)) {
        return requestedId;
    }

    if (state.documents.selectedId && state.documents.items.some(item => item.id === state.documents.selectedId)) {
        return state.documents.selectedId;
    }

    return state.documents.items[0]?.id ?? null;
}

function normalizeChartsHeightPreset(value) {
    const normalizedValue = String(value ?? '')
        .trim()
        .toLowerCase();

    return CHART_HEIGHT_PRESETS.has(normalizedValue) ? normalizedValue : 'medium';
}

function normalizeChartsHistoryTab(value) {
    return ['recent', 'saved', 'unsaved'].includes(value) ? value : 'recent';
}

function mergeQueryHistoryItemWithChartSummary(updatedItem, fallbackItem = null) {
    if (!updatedItem) {
        return updatedItem;
    }

    return {
        ...(fallbackItem ?? {}),
        ...updatedItem,
        chartCount:
            updatedItem.chartCount !== undefined
                ? Number(updatedItem.chartCount ?? 0)
                : Number(fallbackItem?.chartCount ?? 0),
        chartTypes: Array.isArray(updatedItem.chartTypes)
            ? [...updatedItem.chartTypes]
            : Array.isArray(fallbackItem?.chartTypes)
              ? [...fallbackItem.chartTypes]
              : [],
    };
}

function syncQueryHistoryItem(updatedItem) {
    if (!updatedItem) {
        return;
    }

    const updatedItemId = String(updatedItem.id);

    state.editor.history = state.editor.history.map(entry =>
        String(entry.id) === updatedItemId ? updatedItem : entry,
    );

    if (String(state.editor.historyDetail?.id ?? '') === updatedItemId) {
        state.editor.historyDetail = updatedItem;
    }

    const existingChartsEntry =
        state.charts.queries.find(entry => String(entry.id) === updatedItemId) ??
        (String(state.charts.detail?.item?.id ?? '') === updatedItemId ? state.charts.detail.item : null);
    const mergedChartsItem = mergeQueryHistoryItemWithChartSummary(updatedItem, existingChartsEntry);

    state.charts.queries = state.charts.queries.map(entry =>
        String(entry.id) === updatedItemId ? mergedChartsItem : entry,
    );

    if (String(state.charts.detail?.item?.id ?? '') === updatedItemId) {
        state.charts.detail = {
            ...state.charts.detail,
            item: mergeQueryHistoryItemWithChartSummary(updatedItem, state.charts.detail.item),
        };
    }
}

function syncChartsQuerySummaryForHistory(historyId) {
    const numericId = Number(historyId);

    if (!Number.isInteger(numericId) || numericId < 1 || state.charts.detail?.item?.id !== numericId) {
        return;
    }

    const charts = state.charts.detail?.charts ?? [];
    const chartTypes = [
        ...new Set(
            charts
                .map(chart =>
                    String(chart?.chartType ?? '')
                        .trim()
                        .toLowerCase(),
                )
                .filter(Boolean),
        ),
    ];
    const chartCount = charts.length;

    state.charts.queries = state.charts.queries.map(entry =>
        entry.id === numericId
            ? {
                  ...entry,
                  chartCount,
                  chartTypes,
              }
            : entry,
    );

    state.charts.detail = {
        ...state.charts.detail,
        item: {
            ...state.charts.detail.item,
            chartCount,
            chartTypes,
        },
    };
}

function resolveQueryHistorySql(historyId) {
    const historyIdAsString = String(historyId);

    if (String(state.editor.historyDetail?.id ?? '') === historyIdAsString) {
        return state.editor.historyDetail.rawSql;
    }

    if (String(state.charts.detail?.item?.id ?? '') === historyIdAsString) {
        return state.charts.detail.item.rawSql;
    }

    return findQueryHistoryItem(historyId)?.rawSql ?? null;
}

function clearRouteSlices() {
    state.overview.error = null;
    state.logs.error = null;
    state.dataBrowser.error = null;
    state.dataBrowser.saveError = null;
    state.charts.error = null;
    state.charts.detailError = null;
    state.charts.resultError = null;
    state.tableDesigner.error = null;
    state.tableDesigner.saveError = null;
    state.tableAdvisor.error = null;
    state.tableAdvisor.analysisError = null;
    state.structure.error = null;
    state.mediaTagging.error = null;
    state.documents.error = null;
    state.documents.saveError = null;
}

function setMissingDatabaseState() {
    const error = { ...MISSING_DATABASE_ERROR };

    state.overview.loading = false;
    state.overview.data = null;
    state.overview.error = error;

    state.logs = createLogsState(state.logs.filters);
    state.logs.error = error;

    state.dataBrowser.loading = false;
    state.dataBrowser.tableLoading = false;
    state.dataBrowser.sheetsLoadingMore = false;
    state.dataBrowser.sheetsHasMore = false;
    state.dataBrowser.tables = [];
    state.dataBrowser.selectedTable = null;
    state.dataBrowser.table = null;
    state.dataBrowser.newSheetRow = null;
    state.dataBrowser.page = 1;
    resetDataBrowserTableSearch();
    resetDataBrowserSort();
    resetDataBrowserSearch();
    clearDataBrowserRowSelectionState();
    state.dataBrowser.pendingOpenRow = null;
    state.dataBrowser.exportLoading = false;
    state.dataBrowser.error = error;
    state.dataBrowser.saveError = null;

    state.structure.loading = false;
    state.structure.detailLoading = false;
    state.structure.data = null;
    state.structure.detail = null;
    state.structure.tablesVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.structureTablesVisible, true);
    state.structure.tableSearchQuery = '';
    state.structure.error = error;

    state.tableDesigner.loading = false;
    state.tableDesigner.detailLoading = false;
    state.tableDesigner.tables = [];
    state.tableDesigner.selectedTableName = null;
    state.tableDesigner.draft = null;
    state.tableDesigner.tablesVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.tableDesignerTablesVisible, true);
    state.tableDesigner.sqlPreviewVisible = readStoredBoolean(
        UI_PREFERENCE_STORAGE_KEYS.tableDesignerSqlPreviewVisible,
        true,
    );
    clearActiveDesignerDraft();
    state.tableDesigner.saving = false;
    state.tableDesigner.searchQuery = '';
    state.tableDesigner.supportedTypes = [];
    state.tableDesigner.error = error;
    state.tableDesigner.saveError = null;

    state.tableAdvisor.loading = false;
    state.tableAdvisor.analysisLoading = false;
    state.tableAdvisor.tables = [];
    state.tableAdvisor.selectedTableName = null;
    state.tableAdvisor.result = null;
    state.tableAdvisor.error = error;
    state.tableAdvisor.analysisError = null;

    state.mediaTagging.loading = false;
    state.mediaTagging.previewLoading = false;
    state.mediaTagging.saving = false;
    state.mediaTagging.creatingTag = false;
    state.mediaTagging.removingTagKey = null;
    state.mediaTagging.applying = false;
    state.mediaTagging.connection = state.connections.active;
    state.mediaTagging.persistedConfig = null;
    state.mediaTagging.persistedAt = null;
    state.mediaTagging.draft = createEmptyMediaTaggingDraft();
    state.mediaTagging.suggestedConfig = null;
    state.mediaTagging.schemaTables = [];
    state.mediaTagging.tagTableColumns = [];
    state.mediaTagging.mediaTableColumns = [];
    state.mediaTagging.pathCandidates = [];
    state.mediaTagging.booleanCandidates = [];
    state.mediaTagging.defaultQueries = {
        untaggedQuery: '',
        taggedQuery: '',
    };
    state.mediaTagging.mappingCandidates = [];
    state.mediaTagging.mappingSelection = {
        selectedTableName: '',
        autoDetected: false,
    };
    state.mediaTagging.tags = [];
    state.mediaTagging.workflow = null;
    state.mediaTagging.issues = [];
    state.mediaTagging.dismissedIssueKeys = [];
    state.mediaTagging.selectedTagKeys = [];
    state.mediaTagging.workflowMediaRotationDegrees = 0;
    state.mediaTagging.skippedMediaKeys = [];
    state.mediaTagging.tagFormValues = {};
    state.mediaTagging.error = error;

    resetChartsState();
    state.charts.error = error;

    resetDocumentsState();
    state.documents.error = error;

    resetQueryHistoryState({ preserveSearch: false });
}

function syncRouteContext() {
    const { route } = state;

    if (state.editor.historyCompact && state.editor.historyPanelVisible &&
        route.name !== 'editor' && route.name !== 'editorResults') {
        state.editor.historyPanelVisible = false;
        clearQueryHistoryDetailState();
    }

    if (route.name === 'editorResults') {
        state.editor.activeTab = 'results';
        storeEditorActiveTab('results');
        clearQueryHistoryDetailState();
    }

    if (route.name !== 'editorResults') {
        state.editor.selectedRowIndex = null;
        state.editor.saveError = null;
    }

    if (
        route.name !== 'data' ||
        (route.params?.tableName && route.params.tableName !== state.dataBrowser.selectedTable)
    ) {
        if (route.name !== 'data' || route.params?.tableName !== state.dataBrowser.selectedTable) {
            state.dataBrowser.page = 1;
        }
        if (route.params?.tableName !== state.dataBrowser.selectedTable) {
            resetDataBrowserSearch();
        }
        clearDataBrowserRowSelectionState();
        if (route.name !== 'data') {
            state.dataBrowser.pendingOpenRow = null;
        }
        state.dataBrowser.saveError = null;
    }

    if (route.name === 'structure' && route.params?.tableName) {
        state.structure.selectedName = route.params.tableName;
        state.structure.detail = null;
    } else if (route.name !== 'structure') {
        state.structure.detail = null;
    }

    if (route.name !== 'tableDesigner') {
        state.tableDesigner.saveError = null;
    }

    if (route.name !== 'documents') {
        state.documents.saveError = null;
    }

    if (route.name !== 'backups') {
        resetBackupDiff();
    }

    if (route.name !== 'logs' && (state.logs.loading || state.logs.loadingMore)) {
        state.logs = createLogsState(state.logs.filters);
    }

    if (route.name !== 'mediaTaggingSetup' && route.name !== 'mediaTaggingQueue') {
        state.mediaTagging.selectedTagKeys = [];
    }
}

function updateTransactionStatus(transactionId) {
    transactionStatusVersion += 1;
    state.connections.transactionId = transactionId ?? null;
}

// A failed statement can either preserve or end a transaction. Read the worker's
// actual state without replaying the statement or replacing the editor draft.
export async function refreshTransactionStatus() {
    const connectionId = state.connections.active?.id;
    if (!connectionId) return;
    const version = ++transactionStatusVersion;
    try {
        const response = await api.getActiveConnection();
        if (version !== transactionStatusVersion || response.data?.id !== connectionId ||
            state.connections.active?.id !== connectionId) return;
        const previous = state.connections.transactionId;
        updateTransactionStatus(response.metadata?.transactionId);
        if (previous !== state.connections.transactionId) emitChange();
    } catch {
        // Keep the last known state if the server is unreachable. The server
        // validates the transaction again before any resolution or switch.
    }
}

function sameDatabase(left, right) {
    return getConnectionIdentity(left) === getConnectionIdentity(right) && left?.path === right?.path;
}

function storageSnapshot(data) {
    // Keep only the fields shared by the lightweight status and the full overview.
    return {
        file: {
            sizeBytes: data?.file?.sizeBytes ?? null,
            walSizeBytes: data?.file?.walSizeBytes ?? null,
            lastModifiedAt: data?.file?.lastModifiedAt ?? null,
        },
        sqlite: {
            journalMode: data?.sqlite?.journalMode ?? null,
            pageSize: data?.sqlite?.pageSize ?? null,
            pageCount: data?.sqlite?.pageCount ?? null,
        },
        estimatedSizeBytes: data?.estimatedSizeBytes ?? null,
    };
}

function invalidateDatabaseStatus() {
    clearTimeout(databaseStatusTimer);
    databaseStatusTimer = null;
    return ++databaseStatusVersion;
}

function scheduleDatabaseStatusRefresh() {
    if (!state.ready || !state.connections.active) return;
    invalidateDatabaseStatus();
    databaseStatusTimer = setTimeout(refreshDatabaseStatus, 100);
}

export async function refreshDatabaseStatus() {
    const active = state.connections.active;
    if (!active) return;
    const version = invalidateDatabaseStatus();
    let data;
    try {
        const response = await api.getDbStatus();
        if (response.data?.connected && sameDatabase(response.data.activeConnection, active)) {
            data = response.data;
        }
    } catch {
        // A missing measurement must not leave the previous file size on screen.
    }
    if (version !== databaseStatusVersion || !sameDatabase(state.connections.active, active)) return;
    const next = storageSnapshot(data);
    if (JSON.stringify(next) === JSON.stringify(state.databaseStatus)) return;
    state.databaseStatus = next;
    emitChange();
}

async function refreshConnectionsState() {
    const version = ++connectionsLoadVersion;
    const statusVersion = transactionStatusVersion;
    state.connections.loading = true;
    state.connections.error = null;
    emitChange();

    try {
        const [recent, active, tags] = await Promise.allSettled([
            api.getRecentConnections(),
            api.getActiveConnection(),
            api.getConnectionTags(),
        ]);
        if (version !== connectionsLoadVersion) return;
        if (active.status === 'rejected') throw active.reason;
        const activeResponse = active.value;

        // A failed sidebar request must not leave the previous database's drafts active.
        const connectionChanged = !sameDatabase(state.connections.active, activeResponse.data);
        const sessionId = activeResponse.metadata?.sessionId ?? null;
        if (connectionChanged || sessionId !== state.connections.sessionId) {
            if (state.modal?.kind === 'backup-safety') state.modal = null;
            resetBackupDiff();
        }
        state.connections.sessionId = sessionId;
        if (connectionChanged) {
            state.logs = createLogsState(state.logs.filters);
            resetTableAdvisor();
            if (state.route.name === 'data') {
                ++routeLoadVersion;
                clearLinkedTable();
            }
            invalidateDatabaseStatus();
            state.databaseStatus = null;
            state.overview.data = null;
            flushEditorTabs();
            clearEditorExecutionState();
            resetQueryHistoryState({ preserveSearch: false });
        }
        if (connectionChanged || statusVersion === transactionStatusVersion) {
            updateTransactionStatus(activeResponse.metadata?.transactionId);
        }
        state.connections.active = activeResponse.data ?? null;
        if (connectionChanged) {
            state.editor.lastClosedQueryTab = null;
            Object.assign(state.editor, tabStorage.load(state.connections.active));
            if (state.ready) void refreshDatabaseStatus();
        }
        if (recent.status === 'fulfilled') state.connections.recent = recent.value.data ?? [];
        if (tags.status === 'fulfilled') state.connections.tags = tags.value.data ?? [];
        const availableTagIds = new Set(state.connections.tags.map(tag => String(tag.id)));
        state.connections.selectedTagIds = state.connections.selectedTagIds.filter(tagId => availableTagIds.has(String(tagId)));
        const failure = [recent, tags].find(response => response.status === 'rejected');
        state.connections.error = failure ? normalizeError(failure.reason) : null;
    } catch (error) {
        state.connections.error = normalizeError(error);
    } finally {
        if (version === connectionsLoadVersion) {
            state.connections.loading = false;
            emitChange();
        }
    }
}

async function refreshSettingsState() {
    state.settings.loading = true;
    state.settings.error = null;
    emitChange();

    try {
        const response = await api.getSettings();
        state.settings.data = {
            ...DEFAULT_SETTINGS,
            ...(response.data ?? {}),
        };
        state.settings.appVersion = response.metadata?.appVersion ?? null;
        state.settings.sqliteVersion = response.metadata?.sqliteVersion ?? null;
        state.settings.apiTokens = response.metadata?.apiTokens ?? [];
        state.settings.tokenDatabase = response.metadata?.activeDatabase ?? null;
        state.settings.createdApiToken = null;
    } catch (error) {
        state.settings.error = normalizeError(error);
    } finally {
        state.settings.loading = false;
        emitChange();
    }
}

async function refreshSettingsMcpStatus() {
    state.settings.mcpStatusLoading = true;
    state.settings.mcpStatusError = null;
    emitChange();

    try {
        const response = await api.getSettingsMcpStatus();
        state.settings.mcpStatus = response.data ?? null;
    } catch (error) {
        state.settings.mcpStatusError = normalizeError(error);
    } finally {
        state.settings.mcpStatusLoading = false;
        emitChange();
    }
}

async function loadLogs(options = {}) {
    const append = Boolean(options.append);

    if (append && (state.logs.loading || state.logs.loadingMore || !state.logs.hasMore)) {
        return;
    }

    // A refresh or filter change replaces the page, invalidating pending responses.
    if (!append) state.logs = createLogsState(state.logs.filters);
    const logs = state.logs;
    const connectionId = state.connections.active?.id;
    const { snapshot, from, to } = logs.metadata ?? {};
    logs.loading = !append;
    logs.loadingMore = append;
    emitChange();

    try {
        const response = await api.getLogs({
            ...logs.filters,
            connectionId,
            limit: logs.limit,
            offset: logs.items.length,
            ...(append && snapshot ? { snapshot, from, to } : {}),
        });
        if (logs !== state.logs) return;
        if (response.metadata?.activeDatabase?.id && response.metadata.activeDatabase.id !== connectionId) {
            throw new Error('The active database changed. Reload the page to view its logs.');
        }
        const data = response.data ?? {};
        // A deletion from Query History can remove earlier runs despite the
        // upper ID bounds. Restart instead of skipping an unseen row by offset.
        if (append && snapshot && data.total !== logs.total) return loadLogs();
        const items = Array.isArray(data.items) ? data.items : [];

        logs.items = append ? [...logs.items, ...items] : items;
        logs.total = Number(data.total ?? logs.items.length);
        logs.limit = Number(data.limit ?? logs.limit);
        logs.offset = Number(data.offset ?? 0);
        logs.hasMore = Boolean(data.hasMore);
        logs.metadata = response.metadata ?? data.filters ?? null;
        logs.filters = normalizeLogFilters({
            ...logs.filters,
            ...(data.filters ?? {}),
            ...(response.metadata ?? {}),
        });
        logs.error = null;
    } catch (error) {
        logs.error = normalizeError(error);
    } finally {
        logs.loading = false;
        logs.loadingMore = false;
        if (logs === state.logs) emitChange();
    }
}

async function refreshBackupsState() {
    if (backupDiffController || !state.connections.active) resetBackupDiff();
    if (!state.connections.active) {
        state.backups.items = [];
        state.backups.error = null;
        emitChange();
        return;
    }

    state.backups.loading = true;
    state.backups.error = null;
    emitChange();

    try {
        const response = await api.getBackups();
        state.backups.items = response.data ?? [];
        state.backups.error = null;
    } catch (error) {
        state.backups.error = normalizeError(error);
    } finally {
        state.backups.loading = false;
        emitChange();
    }
}

export async function createSettingsApiToken(name) {
    state.settings.tokenSaving = true;
    state.settings.error = null;
    emitChange();

    try {
        const response = await api.createApiToken(name);
        state.settings.apiTokens = response.metadata?.apiTokens ?? state.settings.apiTokens;
        state.settings.tokenDatabase = response.metadata?.activeDatabase ?? state.settings.tokenDatabase;
        state.settings.createdApiToken = response.data ?? null;
        pushToast('API token created. Store it now; it will not be shown again.', 'success');
        return response.data ?? null;
    } catch (error) {
        state.settings.error = normalizeError(error);
        return null;
    } finally {
        state.settings.tokenSaving = false;
        emitChange();
    }
}

export function setSettingsSection(section) {
    const normalizedSection =
        section === 'api-tokens' ? 'api-tokens' : section === 'mcp' ? 'mcp' : 'information';

    if (state.settings.section === normalizedSection) {
        return;
    }

    state.settings.section = normalizedSection;
    emitChange();
}

export async function setLogFilter(field, value) {
    if (!Object.prototype.hasOwnProperty.call(state.logs.filters, field)) {
        return;
    }

    state.logs.filters = normalizeLogFilters({
        ...state.logs.filters,
        [field]: value,
    });
    await loadLogs();
}

export function setLogSearchInput(value) {
    state.logs.filters = normalizeLogFilters({
        ...state.logs.filters,
        searchInput: value,
    });
}

export async function applyLogSearch(value = state.logs.filters.searchInput) {
    state.logs.filters = normalizeLogFilters({
        ...state.logs.filters,
        searchInput: value,
        search: value,
    });
    await loadLogs();
}

export async function refreshLogs() {
    await loadLogs();
}

export async function loadMoreLogs() {
    await loadLogs({ append: true });
}

export async function checkSettingsAppVersion(options = {}) {
    const silent = Boolean(options.silent);

    state.settings.versionCheckLoading = true;
    state.settings.versionCheckError = null;
    emitChange();

    try {
        const response = await api.checkAppVersion();
        const result = response.data ?? null;

        state.settings.versionCheck = result;
        if (!silent) {
            pushToast(
                result?.updateAvailable ? `SQLite Hub v${result.latestVersion} is available.` : 'SQLite Hub is up to date.',
                'success',
            );
        }
        return result;
    } catch (error) {
        state.settings.versionCheckError = normalizeError(error);
        if (!silent) {
            pushToast('Version check failed.', 'alert');
        }
        return null;
    } finally {
        state.settings.versionCheckLoading = false;
        emitChange();
    }
}

export async function deleteSettingsApiToken(tokenId) {
    state.settings.tokenSaving = true;
    state.settings.error = null;
    emitChange();

    try {
        const response = await api.deleteApiToken(tokenId);
        state.settings.apiTokens = response.metadata?.apiTokens ?? [];
        state.settings.tokenDatabase = response.metadata?.activeDatabase ?? state.settings.tokenDatabase;

        if (state.settings.createdApiToken?.id === tokenId) {
            state.settings.createdApiToken = null;
        }

        pushToast('API token deleted.', 'success');
        return true;
    } catch (error) {
        if (state.modal?.kind === 'delete-api-token') {
            withModalError(error);
        } else {
            state.settings.error = normalizeError(error);
        }
        return false;
    } finally {
        state.settings.tokenSaving = false;
        emitChange();
    }
}

export function openDeleteSettingsApiTokenModal(tokenId) {
    const token = state.settings.apiTokens.find(candidate => candidate.id === tokenId);

    if (!token) {
        pushToast('The selected API token could not be loaded.', 'alert');
        return;
    }

    state.modal = {
        kind: 'delete-api-token',
        tokenId: token.id,
        tokenName: token.name,
        tokenPrefix: token.tokenPrefix,
        databaseLabel: state.settings.tokenDatabase?.label ?? 'active database',
        error: null,
        submitting: false,
    };
    emitChange();
}

export async function submitDeleteSettingsApiTokenConfirmation() {
    if (state.modal?.kind !== 'delete-api-token') {
        return false;
    }

    const tokenId = state.modal.tokenId;
    startModalSubmission();
    const deleted = await deleteSettingsApiToken(tokenId);

    if (deleted) {
        closeModalInternal();
    }

    return deleted;
}

async function loadQueryHistoryDetail(historyId, options = {}) {
    const normalizedId = String(historyId ?? '').trim();
    const numericId = Number(normalizedId);
    const requestVersion = ++queryHistoryDetailLoadVersion;

    if (!normalizedId) {
        clearQueryHistoryDetailState();
        if (options.notify !== false) {
            emitChange();
        }
        return;
    }

    state.editor.historyDetailLoading = true;
    state.editor.historyDetailError = null;
    if (options.notify !== false) {
        emitChange();
    }

    try {
        const [detailResponse, runsResponse] = await Promise.all([
            api.getQueryHistoryItem(normalizedId),
            api.getQueryHistoryRuns(normalizedId, { limit: QUERY_HISTORY_RUN_LIMIT }),
        ]);

        if (requestVersion !== queryHistoryDetailLoadVersion || state.editor.historySelectedId !== numericId) {
            return;
        }

        state.editor.historyDetail = detailResponse.data ?? null;
        state.editor.historyRuns = runsResponse.data ?? [];
        state.editor.historyDetailError = null;
        if (detailResponse.data) {
            syncQueryHistoryItem(detailResponse.data);
        }
    } catch (error) {
        if (requestVersion !== queryHistoryDetailLoadVersion || state.editor.historySelectedId !== numericId) {
            return;
        }

        state.editor.historyDetail = null;
        state.editor.historyRuns = [];
        state.editor.historyDetailError = normalizeError(error);
    } finally {
        if (requestVersion === queryHistoryDetailLoadVersion) {
            state.editor.historyDetailLoading = false;
            if (options.notify !== false) {
                emitChange();
            }
        }
    }
}

async function refreshQueryHistoryState({ append = false } = {}) {
    if (!state.connections.active) {
        resetQueryHistoryState({ preserveSearch: false });
        emitChange();
        return;
    }

    const requestVersion = ++queryHistoryLoadVersion;
    const nextOffset = append ? state.editor.history.length : 0;

    if (append) {
        state.editor.historyLoadingMore = true;
    } else {
        state.editor.historyLoading = true;
        state.editor.historyError = null;
    }
    emitChange();

    try {
        const response = await api.getQueryHistory({
            tab: state.editor.historyTab,
            limit: state.editor.historyPageSize,
            offset: nextOffset,
            search: state.editor.historySearch,
        });

        if (requestVersion !== queryHistoryLoadVersion) {
            return;
        }

        const payload = response.data ?? {};
        const items = payload.items ?? [];
        state.editor.history = append ? [...state.editor.history, ...items] : items;
        state.editor.historyTotal = payload.total ?? state.editor.history.length;
        state.editor.historyHasMore = Boolean(payload.hasMore);
        state.editor.historyError = null;

        if (
            state.editor.historyActiveId &&
            !state.editor.history.some(entry => entry.id === state.editor.historyActiveId)
        ) {
            state.editor.historyActiveId = null;
        }

        if (
            state.editor.historySelectedId &&
            !state.editor.history.some(entry => entry.id === state.editor.historySelectedId)
        ) {
            clearQueryHistoryDetailState();
        }

        if (
            state.editor.historySelectedId &&
            !state.editor.historyDetailLoading &&
            state.editor.historyDetail?.id !== state.editor.historySelectedId
        ) {
            await loadQueryHistoryDetail(state.editor.historySelectedId);
        } else {
            emitChange();
        }
    } catch (error) {
        if (requestVersion !== queryHistoryLoadVersion) {
            return;
        }

        state.editor.historyError = normalizeError(error);
    } finally {
        if (requestVersion === queryHistoryLoadVersion) {
            state.editor.historyLoading = false;
            state.editor.historyLoadingMore = false;
            emitChange();
        }
    }
}

async function loadChartsDetail(historyId) {
    const numericId = Number(historyId);
    const requestVersion = ++chartsDetailLoadVersion;

    if (!Number.isInteger(numericId) || numericId < 1) {
        state.charts.selectedHistoryId = null;
        state.charts.detailPanelVisible = false;
        state.charts.queryVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsQueryVisible, true);
        state.charts.resultsVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsResultsVisible, true);
        state.charts.detail = null;
        state.charts.detailLoading = false;
        state.charts.detailError = null;
        state.charts.result = null;
        state.charts.resultLoading = false;
        state.charts.resultError = null;
        emitChange();
        return;
    }

    state.charts.selectedHistoryId = numericId;
    state.charts.queryVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsQueryVisible, true);
    state.charts.resultsVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsResultsVisible, true);
    state.charts.detail = null;
    state.charts.detailLoading = true;
    state.charts.detailError = null;
    state.charts.result = null;
    state.charts.resultLoading = true;
    state.charts.resultError = null;
    emitChange();

    const [detailResponse, resultResponse] = await Promise.allSettled([
        api.getChartsQueryHistoryDetail(numericId),
        api.executeChartsQueryHistory(numericId),
    ]);

    if (requestVersion !== chartsDetailLoadVersion || state.charts.selectedHistoryId !== numericId) {
        return;
    }

    if (detailResponse.status === 'fulfilled') {
        state.charts.detail = detailResponse.value.data ?? null;
        state.charts.detailError = null;
        if (detailResponse.value.data?.item) {
            syncQueryHistoryItem(detailResponse.value.data.item);
            syncChartsQuerySummaryForHistory(detailResponse.value.data.item.id);
        }
    } else {
        state.charts.detail = null;
        state.charts.detailError = normalizeError(detailResponse.reason);
    }

    if (resultResponse.status === 'fulfilled') {
        state.charts.result = resultResponse.value.data ?? null;
        state.charts.resultError = null;
    } else {
        state.charts.result = null;
        state.charts.resultError = normalizeError(resultResponse.reason);
    }

    if (requestVersion === chartsDetailLoadVersion) {
        state.charts.detailLoading = false;
        state.charts.resultLoading = false;
        emitChange();
    }
}

function getRequestedChartsHistoryId(route) {
    const requestedHistoryId = Number(route.params?.historyId ?? null);

    return Number.isInteger(requestedHistoryId) && requestedHistoryId > 0 ? requestedHistoryId : null;
}

function resolveLoadableChartsHistoryId(route) {
    const requestedHistoryId = getRequestedChartsHistoryId(route);

    if (requestedHistoryId) {
        return state.charts.queries.some(item => item.id === requestedHistoryId) ? requestedHistoryId : null;
    }

    const selectedHistoryId = Number(state.charts.selectedHistoryId);

    return Number.isInteger(selectedHistoryId) &&
        selectedHistoryId > 0 &&
        state.charts.queries.some(item => item.id === selectedHistoryId)
        ? selectedHistoryId
        : null;
}

function hasSettledChartsDetail(historyId) {
    if (state.charts.detailLoading || state.charts.resultLoading) {
        return false;
    }

    if (historyId === null) {
        return (
            state.charts.selectedHistoryId === null &&
            !state.charts.detail &&
            !state.charts.result &&
            !state.charts.detailError &&
            !state.charts.resultError
        );
    }

    return (
        state.charts.selectedHistoryId === historyId &&
        (state.charts.detail?.item?.id === historyId || Boolean(state.charts.detailError)) &&
        (Boolean(state.charts.result) || Boolean(state.charts.resultError))
    );
}

async function loadCharts(version, route, options = {}) {
    if (!options.force && state.charts.loaded) {
        const historyId = resolveLoadableChartsHistoryId(route);

        if (hasSettledChartsDetail(historyId)) {
            return;
        }

        await loadChartsDetail(historyId);
        return;
    }

    state.charts.loading = true;
    state.charts.error = null;
    emitChange();

    try {
        const response = await api.getChartsQueryHistory();

        if (version !== routeLoadVersion) {
            return;
        }

        state.charts.queries = response.data ?? [];
        state.charts.loaded = true;
        state.charts.error = null;
    } catch (error) {
        if (version !== routeLoadVersion) {
            return;
        }

        state.charts.queries = [];
        state.charts.loaded = false;
        state.charts.error = normalizeError(error);
    } finally {
        if (version === routeLoadVersion) {
            state.charts.loading = false;
            emitChange();
        }
    }

    if (version !== routeLoadVersion) {
        return;
    }

    await loadChartsDetail(resolveLoadableChartsHistoryId(route));
}

async function loadDocumentDetail(version, documentId) {
    if (!documentId) {
        applyCurrentDocument(null);
        return;
    }

    state.documents.detailLoading = true;
    state.documents.saveError = null;
    emitChange();

    try {
        const response = await api.getDocument(documentId);

        if (version !== routeLoadVersion) {
            return;
        }

        const document = await updateDocumentMagicSnippetsOnOpen(version, response.data ?? null);

        if (version !== routeLoadVersion) {
            return;
        }

        applyCurrentDocument(document);
        upsertDocumentSummary(document);
    } catch (error) {
        if (version !== routeLoadVersion) {
            return;
        }

        applyCurrentDocument(null);
        state.documents.error = normalizeError(error);
    } finally {
        if (version === routeLoadVersion) {
            state.documents.detailLoading = false;
            emitChange();
        }
    }
}

async function loadDocuments(version, route) {
    const requestVersion = ++documentsLoadVersion;

    state.documents.loading = true;
    state.documents.error = null;
    emitChange();

    try {
        const response = await api.getDocuments();

        if (version !== routeLoadVersion || requestVersion !== documentsLoadVersion) {
            return;
        }

        state.documents.items = response.data?.items ?? [];
        state.documents.folders = response.data?.folders ?? [];
        state.documents.error = null;

        await loadDocumentDetail(version, resolveDocumentSelection(route));
    } catch (error) {
        if (version !== routeLoadVersion || requestVersion !== documentsLoadVersion) {
            return;
        }

        state.documents.items = [];
        state.documents.folders = [];
        applyCurrentDocument(null);
        state.documents.error = normalizeError(error);
    } finally {
        if (version === routeLoadVersion && requestVersion === documentsLoadVersion) {
            state.documents.loading = false;
            emitChange();
        }
    }
}

async function loadOverview(version) {
    const active = state.connections.active;
    const statusVersion = databaseStatusVersion;
    state.overview.data = null;
    state.overview.detailsLoading = false;
    state.overview.detailsError = null;
    state.overview.checking = false;
    state.overview.checkError = null;
    state.overview.loading = true;
    state.overview.error = null;
    emitChange();

    try {
        const response = await api.getOverview();

        if (version !== routeLoadVersion || !sameDatabase(active, state.connections.active)) {
            return;
        }

        if (response.data?.connection && !sameDatabase(active, response.data.connection)) {
            throw new Error('The active database changed. Refresh the overview.');
        }
        if (active && statusVersion === databaseStatusVersion) {
            invalidateDatabaseStatus();
            state.databaseStatus = storageSnapshot(response.data);
        }
        const { checking, ...data } = response.data;
        state.overview.data = data;
        state.overview.error = null;
        if (data.overviewId) {
            void loadOverviewDetails();
            if (checking) void loadOverviewSupplement(api.getOverviewIntegrity);
        }
    } catch (error) {
        if (version !== routeLoadVersion) {
            return;
        }

        state.overview.data = null;
        state.overview.error = normalizeError(error);
    } finally {
        if (version === routeLoadVersion) {
            state.overview.loading = false;
            emitChange();
        }
    }
}

// Details and a manual check can finish in either order. Only merge their own
// fields into this exact overview, even if a refresh opened the same file.
async function loadOverviewSupplement(request) {
    const version = routeLoadVersion;
    const overview = state.overview;
    const data = overview.data;
    const details = request === api.getOverviewDetails;
    const busy = details ? 'detailsLoading' : 'checking';
    const errorKey = details ? 'detailsError' : 'checkError';
    if (!data?.overviewId || overview[busy] || state.route.name !== 'overview') return;
    const current = () => version === routeLoadVersion && overview.data === data &&
        sameDatabase(data.connection, state.connections.active);
    overview[busy] = true;
    overview[errorKey] = null;
    if (!overview.loading) emitChange();
    try {
        const response = await request(data.overviewId);
        if (!current()) return;
        if (response.data?.overviewId !== data.overviewId) {
            throw new Error('The active database changed. Refresh the overview.');
        }
        if (details) {
            const { topTablesByRowCount, topTablesByEstimatedSize, schemaMap, warnings } = response.data;
            Object.assign(data, { topTablesByRowCount, topTablesByEstimatedSize, schemaMap, warnings });
        } else {
            data.integrity = response.data.integrity;
        }
    } catch (error) {
        if (current()) overview[errorKey] = normalizeError(error);
    } finally {
        if (current()) {
            overview[busy] = false;
            emitChange();
        }
    }
}

export function loadOverviewDetails() {
    return loadOverviewSupplement(api.getOverviewDetails);
}

export function runIntegrityCheck() {
    return loadOverviewSupplement(api.runIntegrityCheck);
}

async function resolvePendingDataBrowserRow(version) {
    const pendingTarget = state.dataBrowser.pendingOpenRow;
    const tableName = state.dataBrowser.selectedTable;
    const table = state.dataBrowser.table;

    if (!pendingTarget || !tableName || pendingTarget.tableName !== tableName || !table) {
        return;
    }

    if (!pendingTarget.identity && Number.isInteger(pendingTarget.rowIndex)) {
        if (table.rows?.[pendingTarget.rowIndex]) {
            state.dataBrowser.selectedRowIndex = pendingTarget.rowIndex;
            state.dataBrowser.selectedRow = null;
        }

        state.dataBrowser.pendingOpenRow = null;
        return;
    }

    const matchingRowIndex = findDataBrowserRowIndexByIdentity(table.rows ?? [], pendingTarget.identity);

    if (matchingRowIndex >= 0) {
        state.dataBrowser.selectedRowIndex = matchingRowIndex;
        state.dataBrowser.selectedRow = null;
        state.dataBrowser.pendingOpenRow = null;
        return;
    }

    try {
        const response = await api.getDataTableRow(tableName, {
            connectionId: state.connections.active?.id,
            identity: pendingTarget.identity,
        });

        if (version !== routeLoadVersion) {
            return;
        }

        state.dataBrowser.selectedRowIndex = null;
        state.dataBrowser.selectedRow = response.data?.row ?? null;
        state.dataBrowser.pendingOpenRow = null;
    } catch (error) {
        if (version !== routeLoadVersion) {
            return;
        }

        state.dataBrowser.pendingOpenRow = null;
        state.dataBrowser.selectedRow = null;
        pushToast(normalizeError(error).message || 'The requested row could not be opened.', 'alert');
    }
}

function stopSheetRequest() {
    sheetRequest?.controller.abort();
    sheetRequest = null;
    state.dataBrowser.sheetsLoadingMore = false;
}

function stopBrowseRequest() {
    stopSheetRequest();
    clearTimeout(dataSearchTimer);
    dataSearchTimer = null;
    browseController?.abort();
    browseController = null;
}

async function applyBrowseCounts(counts, table, controller) {
    const current = () => controller === browseController && table === state.dataBrowser.table;
    try {
        const totals = await counts;
        if (!current()) return;
        Object.assign(table, totals);
    } catch (error) {
        if (!current()) return;
        if (error.code === 'BROWSE_DATABASE_CHANGED') {
            clearLinkedTable();
            state.dataBrowser.error = normalizeError(error);
            emitChange();
            return;
        }
        // The page can still be browsed with the extra row fetched for Next.
        table.countsFailed = true;
    }
    table.countsPending = false;
    browseController = null;
    emitChange('browse-counts');
}

async function loadDataTable(version, options = {}) {
    stopBrowseRequest();
    state.dataBrowser.editingCell = null;
    const tableName = state.dataBrowser.selectedTable;
    const routeRowPrimaryKey = options.rowPrimaryKey ?? null;
    const sheetsMode = (options.mode ?? state.dataBrowser.mode) === 'sheets';
    const sheetRange = Math.min(SHEET_CACHE_SIZE, Math.max(SHEET_BATCH_SIZE, options.sheetRange ?? 0));
    const pageSize = sheetsMode
        ? SHEET_BATCH_SIZE
        : normalizeDataPageSize(state.dataBrowser.pageSize, DEFAULT_DATA_PAGE_SIZE);
    const page = Math.max(1, Number(state.dataBrowser.page) || 1);
    const sortColumn = state.dataBrowser.sortColumn;
    const sortDirection = normalizeSortDirection(state.dataBrowser.sortDirection);

    if (!tableName) {
        state.dataBrowser.table = null;
        state.dataBrowser.sheetsLoadingMore = false;
        state.dataBrowser.sheetsHasMore = false;
        clearDataBrowserRowSelectionState();
        state.dataBrowser.pendingOpenRow = null;
        return;
    }

    const controller = new AbortController();
    let counts;
    browseController = controller;
    state.dataBrowser.tableLoading = true;
    state.dataBrowser.error = null;
    state.dataBrowser.sheetsLoadingMore = false;
    state.dataBrowser.sheetsHasMore = false;
    state.dataBrowser.saveError = null;
    emitChange();

    try {
        const request = {
            limit: pageSize,
            offset: sheetsMode ? (options.sheetOffset ?? 0) : (page - 1) * pageSize,
            connectionId: state.connections.active?.id,
            sortColumn,
            sortDirection,
            filterColumn: state.dataBrowser.searchColumn,
            filterOperator: state.dataBrowser.filterOperator,
            filterValue: state.dataBrowser.searchQuery,
        };
        let response = await api.getDataTable(tableName, {
            ...request, signal: controller.signal, stream: !sheetsMode,
        });

        if (version !== routeLoadVersion || controller.signal.aborted) return;

        // A filtered edit can remove the last row of the previous window.
        if (sheetsMode && request.offset && !response.data.rows.length) {
            request.offset = sheetPageStart(response.data.rowCount - 1);
            response = await api.getDataTable(tableName, { ...request, signal: controller.signal });
            if (version !== routeLoadVersion || controller.signal.aborted) return;
        }
        // Refresh only the bounded range, even near the end of a large sheet.
        if (sheetsMode && sheetRange > pageSize && response.data?.rows) {
            const rows = response.data.rows;
            const end = Math.min(sheetRange, response.data.rowCount - request.offset);
            while (rows.length < end) {
                const batch = await api.getDataTable(tableName, {
                    ...request,
                    signal: controller.signal,
                    offset: request.offset + rows.length,
                    limit: SHEET_BATCH_SIZE,
                });
                if (version !== routeLoadVersion || controller.signal.aborted) return;
                if (!batch.data?.rows?.length) break;
                rows.push(...batch.data.rows);
            }
        }

        state.dataBrowser.table = applyDataSheetLayout(response.data ?? null);
        if (sheetsMode) state.dataBrowser.sheetRevision++;
        counts = response.counts;
        if (counts) state.dataBrowser.table.countsPending = true;
        state.dataBrowser.sheetsHasMore = sheetsMode &&
            request.offset + (response.data?.rows?.length ?? 0) < (response.data?.rowCount ?? 0);
        if (!sheetsMode) {
            state.dataBrowser.pageSize = pageSize;
            state.dataBrowser.page = response.data?.page ?? page;
        }
        state.dataBrowser.sortColumn = response.data?.sort?.column ?? null;
        state.dataBrowser.sortDirection = response.data?.sort?.direction ?? null;
        const responseColumns = response.data?.columns ?? [];
        const responseFilter = response.data?.filter ?? null;

        state.dataBrowser.searchColumn =
            responseFilter?.column ??
            (responseColumns.includes(state.dataBrowser.searchColumn)
                ? state.dataBrowser.searchColumn
                : (responseColumns[0] ?? ''));
        const responseOperator = DATA_FILTER_OPERATORS.has(responseFilter?.operator)
            ? responseFilter.operator
            : state.dataBrowser.filterOperator;

        state.dataBrowser.filterOperator = normalizeDataFilterOperatorForColumn(
            responseOperator,
            state.dataBrowser.searchColumn,
        );
        clearDataBrowserRowSelectionState();
        const routeRowIdentity = buildDataRouteRowIdentity(state.dataBrowser.table, routeRowPrimaryKey);
        if (routeRowPrimaryKey !== null && routeRowPrimaryKey !== undefined) {
            state.dataBrowser.pendingOpenRow = routeRowIdentity
                ? {
                      tableName,
                      identity: routeRowIdentity,
                  }
                : null;
        }
        await resolvePendingDataBrowserRow(version);
    } catch (error) {
        if (version !== routeLoadVersion || controller.signal.aborted) {
            return;
        }

        if (error.code === 'BROWSE_DATABASE_CHANGED') {
            clearLinkedTable();
            state.dataBrowser.error = normalizeError(error);
            emitChange();
            return;
        }
        state.dataBrowser.table = null;
        clearDataBrowserRowSelectionState();
        state.dataBrowser.error = normalizeError(error);
    } finally {
        if (version === routeLoadVersion && !controller.signal.aborted) {
            state.dataBrowser.tableLoading = false;
            const table = state.dataBrowser.table;
            if (!counts || !table) browseController = null;
            emitChange();
            if (counts && table) void applyBrowseCounts(counts, table, controller);
        }
    }
}

function clearLinkedTable() {
    stopBrowseRequest();
    Object.assign(state.dataBrowser, {
        loading: false, tableLoading: false, sheetsLoadingMore: false, sheetsHasMore: false,
        tables: [], table: null, selectedTable: null, pendingOpenRow: null, newSheetRow: null,
    });
    clearDataBrowserRowSelectionState();
}

function rememberDataTable(tableName) {
    const { mode } = state.dataBrowser;
    const connectionId = state.connections.active?.id ?? null;
    if (state.dataBrowser.table?.name !== tableName) {
        state.dataBrowser.table = null;
        state.dataBrowser.newSheetRow = null;
    }
    state.dataBrowser.selectedTable = tableName;
    state.route = {
        name: 'data',
        path: dataTablePath(mode, tableName, connectionId),
        params: { mode, tableName, connectionId, rowPrimaryKey: null },
    };
}

async function loadData(version, route) {
    state.dataBrowser.loading = true;
    state.dataBrowser.error = null;
    emitChange();

    try {
        const response = await api.getDataTables();

        if (version !== routeLoadVersion) {
            return;
        }

        const tables = response.data?.tables ?? [];
        const requestedTableName = route.params?.tableName ?? null;

        state.dataBrowser.tables = tables;
        state.dataBrowser.error = null;

        const preferred = requestedTableName ?? state.dataBrowser.selectedTable;
        const selected = tables.find(table => table.name === preferred)?.name ??
            (requestedTableName ? null : tables[0]?.name ?? null);
        if (selected !== state.dataBrowser.selectedTable) {
            state.dataBrowser.page = 1;
            resetDataBrowserSort();
            resetDataBrowserSearch();
        }

        if (!selected) {
            state.dataBrowser.selectedTable = null;
            state.dataBrowser.table = null;
            state.dataBrowser.tableLoading = false;
            resetDataBrowserSearch();
            clearDataBrowserRowSelectionState();
            state.dataBrowser.pendingOpenRow = null;
            if (requestedTableName) {
                state.dataBrowser.tablesVisible = true;
                resetDataBrowserTableSearch();
                state.dataBrowser.error = {
                    code: 'TABLE_NOT_FOUND',
                    message: `Table “${requestedTableName}” was not found in this database. Select another table.`,
                };
            }
            return;
        }

        rememberDataTable(selected);
        await loadDataTable(version, {
            rowPrimaryKey: route.params?.rowPrimaryKey ?? null,
        });
    } catch (error) {
        if (version !== routeLoadVersion) {
            return;
        }

        state.dataBrowser.tables = [];
        state.dataBrowser.selectedTable = null;
        state.dataBrowser.table = null;
        clearDataBrowserRowSelectionState();
        state.dataBrowser.pendingOpenRow = null;
        state.dataBrowser.error = normalizeError(error);
    } finally {
        if (version === routeLoadVersion) {
            state.dataBrowser.loading = false;
            emitChange();
        }
    }
}

function stopAdvisorRequest() {
    advisorController?.abort();
    advisorController = null;
    state.tableAdvisor.running = false;
    state.tableAdvisor.progress = null;
}

function resetTableAdvisor() {
    stopAdvisorRequest();
    const advisor = state.tableAdvisor;
    advisor.result = null;
    advisor.lastAnalysis = null;
    advisor.analysisLoading = false;
    advisor.analysisError = null;
    advisor.cancelled = false;
    advisor.sample = false;
}

async function loadTableAdvisor(version, route) {
    const advisor = state.tableAdvisor;
    const active = state.connections.active;
    const current = () => version === routeLoadVersion && sameDatabase(active, state.connections.active);
    resetTableAdvisor();
    advisor.loading = true;
    advisor.error = null;
    emitChange();

    try {
        const response = await api.getDataTables();
        if (!current()) return;
        const tables = (response.data?.tables ?? []).filter(table => !table.isShadow);
        advisor.tables = tables;
        const requested = route.params?.tableName;
        const preferred = requested ?? advisor.selectedTableName;
        const match = tables.find(table => table.name === preferred);
        if (requested && !match) {
            advisor.selectedTableName = null;
            advisor.error = { message: 'This table is unavailable. Select another table.' };
            return;
        }
        const tableName = match?.name ?? tables[0]?.name ?? null;
        advisor.selectedTableName = tableName;
        if (!tableName) return;

        advisor.loading = false;
        advisor.analysisLoading = true;
        emitChange();
        const { data } = await api.getTableAdvisorSchema(tableName);
        if (!current()) return;
        if (!sameDatabase(active, data?.connection) || data.tableName !== tableName) {
            throw new Error('The active database changed. Refresh the schema.');
        }
        advisor.result = data;
        advisor.lastAnalysis = data.lastAnalysis;
    } catch (error) {
        if (!current()) return;
        if (advisor.analysisLoading) {
            advisor.analysisError = normalizeError(error);
        } else {
            advisor.tables = [];
            advisor.selectedTableName = null;
            advisor.error = normalizeError(error);
        }
    } finally {
        if (current()) {
            advisor.loading = false;
            advisor.analysisLoading = false;
            emitChange();
        }
    }
}

export function setAdvisorSample(sample) {
    if (state.tableAdvisor.running) return;
    state.tableAdvisor.sample = sample;
    emitChange();
}

export function cancelTableAnalysis() {
    if (!advisorController) return;
    stopAdvisorRequest();
    state.tableAdvisor.cancelled = true;
    emitChange();
}

export async function analyzeTableData() {
    const advisor = state.tableAdvisor;
    const previous = advisor.result;
    if (state.route.name !== 'tableAdvisor' || advisorController || !previous?.canAnalyze ||
        previous.tableName !== advisor.selectedTableName) return;
    const { sessionId, schemaVersion, tableName } = previous;
    const { sample } = advisor;
    const controller = new AbortController();
    advisorController = controller;
    advisor.running = true;
    advisor.cancelled = false;
    advisor.analysisError = null;
    advisor.progress = { completed: 0, total: previous.table.columnCount };
    emitChange();

    try {
        let lastUpdate = 0;
        const result = await api.analyzeTableAdvisor(tableName, { sessionId, schemaVersion, sample }, {
            signal: controller.signal,
            onProgress(progress) {
                if (controller !== advisorController || Date.now() - lastUpdate < 75) return;
                lastUpdate = Date.now();
                advisor.progress = progress;
                emitChange();
            },
        });
        if (controller !== advisorController) return;
        if (result.tableName !== tableName || result.sessionId !== sessionId || result.schemaVersion !== schemaVersion ||
            result.scope !== (sample ? 'sample' : 'full')) {
            throw new Error('The table changed. Refresh the schema before analyzing data.');
        }
        advisor.result = result;
        advisor.lastAnalysis = { analyzedAt: result.analyzedAt, scope: result.scope };
    } catch (error) {
        if (controller === advisorController) advisor.analysisError = normalizeError(error);
    } finally {
        if (controller === advisorController) {
            advisorController = null;
            advisor.running = false;
            advisor.progress = null;
            emitChange();
        }
    }
}

async function loadStructureDetail(version) {
    const entry = getCurrentStructureEntry(state);

    if (!entry) {
        state.structure.detail = null;
        return;
    }

    if (entry.type !== 'table') {
        state.structure.detail = {
            name: entry.name,
            type: entry.type,
            tableName: entry.tableName,
            ddl: entry.sql,
            columns: [],
            foreignKeys: [],
            indexes: [],
            triggers: [],
            identityStrategy: null,
            notSafelyUpdatable: true,
        };
        emitChange();
        return;
    }

    state.structure.detailLoading = true;
    emitChange();

    try {
        const response = await api.getStructureDetail(entry.name);

        if (version !== routeLoadVersion) {
            return;
        }

        state.structure.detail = response.data;
    } catch (error) {
        if (version !== routeLoadVersion) {
            return;
        }

        state.structure.error = normalizeError(error);
        state.structure.detail = null;
    } finally {
        if (version === routeLoadVersion) {
            state.structure.detailLoading = false;
            emitChange();
        }
    }
}

async function loadStructure(version) {
    state.structure.loading = true;
    state.structure.error = null;
    emitChange();

    try {
        const response = await api.getStructureOverview();

        if (version !== routeLoadVersion) {
            return;
        }

        state.structure.data = response.data;
        state.structure.selectedName = resolveStructureSelectedName(response.data, state.structure.selectedName);

        await loadStructureDetail(version);
    } catch (error) {
        if (version !== routeLoadVersion) {
            return;
        }

        state.structure.data = null;
        state.structure.detail = null;
        state.structure.error = normalizeError(error);
    } finally {
        if (version === routeLoadVersion) {
            state.structure.loading = false;
            emitChange();
        }
    }
}

function designerWorkspace() {
    const connection = state.connections.active;
    if (!connection) return null;
    const key = JSON.stringify([connection.id, connection.path]);
    if (!designerWorkspaces.has(key)) {
        designerWorkspaces.set(key, { drafts: new Map(), selected: undefined, saving: null });
    }
    return designerWorkspaces.get(key);
}

export function hasUnsavedTableDrafts() {
    for (const workspace of designerWorkspaces.values()) {
        if (workspace.drafts.size) return true;
    }
    return false;
}

function clearActiveDesignerDraft() {
    activeDesignerDraft = null;
    const designer = state.tableDesigner;
    designer.draft = null;
    designer.hasDraft = false;
    designer.hasNewDraft = false;
    designer.otherDraftNames = [];
    designer.constraintsDrawer = createClosedTableDesignerConstraintsDrawer();
    designer.loading = false;
    designer.detailLoading = false;
    designer.saving = false;
}

function designerSchema(draft) {
    return JSON.stringify([draft.tableName, draft.columns, draft.uniqueConstraints, draft.checkConstraints]);
}

// SQL generation can report a clean draft for incomplete edits. Preserve these
// too, without serializing an import or its SQL preview on each keystroke.
function rememberDesignerDraft() {
    const designer = state.tableDesigner;
    const { draft } = designer;
    if (!draft || !activeDesignerDraft) return;
    const { workspace, name, baseline, conflict } = activeDesignerDraft;
    if (conflict) draft.canSave = false;
    designer.hasDraft = Boolean(draft.importFormat || draft.dirty || designerSchema(draft) !== baseline);
    if (designer.hasDraft) workspace.drafts.set(name, { draft, baseline });
    else workspace.drafts.delete(name);
    designer.hasNewDraft = workspace.drafts.has(null);
    designer.saveError = null;
}

function showDesignerDraft(workspace, name, source) {
    const designer = state.tableDesigner;
    const cached = workspace.drafts.get(name);
    const fresh = decorateTableDesignerDraft(source);
    const schema = fresh && designerSchema(fresh);
    const conflict = Boolean(name && cached && cached.baseline !== schema);
    activeDesignerDraft = { workspace, name, baseline: cached?.baseline ?? schema, conflict };
    workspace.selected = name;
    designer.selectedTableName = name;
    designer.draft = cached ? decorateTableDesignerDraft(cached.draft) : fresh;
    if (cached) cached.draft = designer.draft;
    designer.hasDraft = Boolean(cached);
    designer.hasNewDraft = workspace.drafts.has(null);
    designer.otherDraftNames = [...workspace.drafts.keys()].filter(key => key !== null && key !== name);
    if (conflict) {
        designer.draft.canSave = false;
        designer.error = {
            code: 'SCHEMA_CHANGED',
            message: 'The original table changed or was removed. Your draft is still available. Reload the schema to check again or discard this draft to use the current schema.',
        };
    }
}

async function loadTableDesigner(version, route) {
    const designer = state.tableDesigner;
    const workspace = designerWorkspace();
    const isCurrent = () => version === routeLoadVersion && workspace === designerWorkspace();
    const checkDatabase = response => {
        if (response.metadata?.databaseKey && response.metadata.databaseKey !== state.connections.active.id) {
            throw new Error('The active database changed. Reopen the original database to continue editing.');
        }
    };
    clearActiveDesignerDraft();
    designer.loading = true;
    designer.error = null;
    emitChange();

    try {
        // A failed save keeps the cached draft. Reopen it even if the request
        // finished while the user was already on their way back.
        if (workspace.saving) await workspace.saving.catch(() => {});
        if (!isCurrent()) return;
        const response = await api.getTableDesignerOverview();
        if (!isCurrent()) return;
        checkDatabase(response);
        designer.tables = response.data?.tables ?? [];
        designer.supportedTypes = response.data?.supportedTypes ?? [];
        designer.hasNewDraft = workspace.drafts.has(null);

        // null identifies the new-table slot. Edits keep their original table
        // name as key, including while the user is renaming the table.
        const requested = route.params?.isNew ? null : route.params?.tableName ?? workspace.selected;
        if (requested === null) {
            showDesignerDraft(workspace, null, createNewTableDesignerDraft());
            return;
        }
        const exists = designer.tables.some(table => table.name === requested);
        if (!exists && workspace.drafts.has(requested)) {
            showDesignerDraft(workspace, requested, null);
            return;
        }
        const name = exists ? requested : designer.tables[0]?.name;
        designer.selectedTableName = name ?? null;
        if (!name) return;

        designer.detailLoading = true;
        emitChange();
        const detail = await api.getTableDesignerTable(name);
        if (!isCurrent()) return;
        checkDatabase(detail);
        showDesignerDraft(workspace, name, detail.data.draft);
    } catch (error) {
        if (!isCurrent()) return;
        designer.error = normalizeError(error);
    } finally {
        if (isCurrent()) {
            designer.loading = false;
            designer.detailLoading = false;
            emitChange();
        }
    }
}

function applyMediaTaggingResponse(data, options = {}) {
    const nextDraft = normalizeMediaTaggingDraft(data?.config ?? createEmptyMediaTaggingDraft());
    const previousDraft = normalizeMediaTaggingDraft(state.mediaTagging.draft ?? createEmptyMediaTaggingDraft());
    const previousCurrentKey = state.mediaTagging.workflow?.currentItem?.key ?? null;
    const nextCurrentKey = data?.workflow?.currentItem?.key ?? null;
    const coreChanged = getMediaTaggingCoreSignature(previousDraft) !== getMediaTaggingCoreSignature(nextDraft);
    const allowedTagKeys = (data?.tags ?? []).filter(tag => !tag.isParentTag).map(tag => tag.key);
    const preferredExistingKeys = Array.isArray(data?.workflow?.currentItem?.existingTagKeys)
        ? data.workflow.currentItem.existingTagKeys
        : [];

    state.mediaTagging.connection = data?.connection ?? state.connections.active ?? null;
    state.mediaTagging.persistedConfig = data?.persistedConfig ?? null;
    state.mediaTagging.persistedAt = data?.persistedAt ?? null;
    state.mediaTagging.draft = nextDraft;
    state.mediaTagging.suggestedConfig = normalizeMediaTaggingDraft(
        data?.suggestedConfig ?? createEmptyMediaTaggingDraft(),
    );
    state.mediaTagging.schemaTables = data?.schemaTables ?? [];
    state.mediaTagging.tagTableColumns = data?.tagTableColumns ?? [];
    state.mediaTagging.mediaTableColumns = data?.mediaTableColumns ?? [];
    state.mediaTagging.pathCandidates = data?.pathCandidates ?? [];
    state.mediaTagging.booleanCandidates = data?.booleanCandidates ?? [];
    state.mediaTagging.defaultQueries = data?.defaultQueries ?? {
        untaggedQuery: '',
        taggedQuery: '',
    };
    state.mediaTagging.mappingCandidates = data?.mappingCandidates ?? [];
    state.mediaTagging.mappingSelection = data?.mappingSelection ?? {
        selectedTableName: '',
        autoDetected: false,
    };
    state.mediaTagging.tags = data?.tags ?? [];
    state.mediaTagging.workflow = data?.workflow ?? null;
    if (previousCurrentKey !== nextCurrentKey) {
        state.mediaTagging.workflowMediaRotationDegrees = 0;
    }
    state.mediaTagging.issues = data?.issues ?? [];
    state.mediaTagging.error = null;
    syncDismissedMediaTaggingIssues();

    if (coreChanged) {
        state.mediaTagging.skippedMediaKeys = [];
    } else if (Array.isArray(options.skippedMediaKeys)) {
        state.mediaTagging.skippedMediaKeys = [...options.skippedMediaKeys];
    }

    const keepSelectedTags =
        !coreChanged && previousCurrentKey === nextCurrentKey && options.keepSelectedTags !== false;
    state.mediaTagging.selectedTagKeys = keepSelectedTags
        ? intersectMediaTaggingKeys(state.mediaTagging.selectedTagKeys, allowedTagKeys)
        : intersectMediaTaggingKeys(preferredExistingKeys, allowedTagKeys);

    state.mediaTagging.tagFormValues =
        options.resetTagForm === true
            ? buildMediaTaggingTagFormValues(state.mediaTagging.tagTableColumns)
            : buildMediaTaggingTagFormValues(
                  state.mediaTagging.tagTableColumns,
                  coreChanged ? {} : state.mediaTagging.tagFormValues,
              );
}

async function loadMediaTagging(version) {
    state.mediaTagging.loading = true;
    state.mediaTagging.error = null;
    emitChange();

    try {
        const response = await api.getMediaTaggingState();

        if (version !== routeLoadVersion) {
            return;
        }

        applyMediaTaggingResponse(response.data ?? null, {
            resetTagForm: false,
            keepSelectedTags: false,
        });
    } catch (error) {
        if (version !== routeLoadVersion) {
            return;
        }

        state.mediaTagging.error = normalizeError(error);
        state.mediaTagging.connection = state.connections.active ?? null;
        state.mediaTagging.persistedConfig = null;
        state.mediaTagging.persistedAt = null;
        state.mediaTagging.draft = createEmptyMediaTaggingDraft();
        state.mediaTagging.suggestedConfig = createEmptyMediaTaggingDraft();
        state.mediaTagging.schemaTables = [];
        state.mediaTagging.tagTableColumns = [];
        state.mediaTagging.mediaTableColumns = [];
        state.mediaTagging.pathCandidates = [];
        state.mediaTagging.booleanCandidates = [];
        state.mediaTagging.defaultQueries = {
            untaggedQuery: '',
            taggedQuery: '',
        };
        state.mediaTagging.mappingCandidates = [];
        state.mediaTagging.mappingSelection = {
            selectedTableName: '',
            autoDetected: false,
        };
        state.mediaTagging.tags = [];
        state.mediaTagging.workflow = null;
        state.mediaTagging.issues = [];
        state.mediaTagging.dismissedIssueKeys = [];
        state.mediaTagging.selectedTagKeys = [];
        state.mediaTagging.workflowMediaRotationDegrees = 0;
        state.mediaTagging.skippedMediaKeys = [];
        state.mediaTagging.tagFormValues = {};
        state.mediaTagging.removingTagKey = null;
        syncDismissedMediaTaggingIssues();
    } finally {
        if (version === routeLoadVersion) {
            state.mediaTagging.loading = false;
            emitChange();
        }
    }
}

async function previewMediaTaggingDraft(options = {}) {
    const requestVersion = ++mediaTaggingPreviewVersion;

    state.mediaTagging.previewLoading = true;
    state.mediaTagging.error = null;
    emitChange();

    try {
        const response = await api.previewMediaTaggingConfig({
            config: state.mediaTagging.draft ?? createEmptyMediaTaggingDraft(),
            skippedMediaKeys: options.resetSkippedMediaKeys === true ? [] : state.mediaTagging.skippedMediaKeys,
        });

        if (requestVersion !== mediaTaggingPreviewVersion) {
            return null;
        }

        applyMediaTaggingResponse(response.data ?? null, {
            resetTagForm: Boolean(options.resetTagForm),
            keepSelectedTags: options.keepSelectedTags !== false,
            skippedMediaKeys: options.resetSkippedMediaKeys === true ? [] : state.mediaTagging.skippedMediaKeys,
        });
        return response.data ?? null;
    } catch (error) {
        if (requestVersion !== mediaTaggingPreviewVersion) {
            return null;
        }

        state.mediaTagging.error = normalizeError(error);
        syncDismissedMediaTaggingIssues();
        emitChange();
        return null;
    } finally {
        if (requestVersion === mediaTaggingPreviewVersion) {
            state.mediaTagging.previewLoading = false;
            emitChange();
        }
    }
}

function invalidateDatabaseCaches(options = {}) {
    stopBrowseRequest();
    resetTableAdvisor();
    const preserveDataBrowserState = options.preserveDataBrowserState === true;

    if (!preserveDataBrowserState) {
        lastOpenDocumentId = null;
    }

    state.overview.data = null;
    resetBackupDiff();
    state.dataBrowser.tables = [];
    if (!preserveDataBrowserState) {
        state.dataBrowser.selectedTable = null;
    }
    state.dataBrowser.table = null;
    state.dataBrowser.newSheetRow = null;
    state.dataBrowser.sheetsLoadingMore = false;
    state.dataBrowser.sheetsHasMore = false;
    if (!preserveDataBrowserState) {
        state.dataBrowser.page = 1;
        resetDataBrowserTableSearch();
        resetDataBrowserSort();
        resetDataBrowserSearch();
    }
    clearDataBrowserRowSelectionState();
    state.dataBrowser.pendingOpenRow = null;
    state.dataBrowser.exportLoading = false;
    state.dataBrowser.error = null;
    state.dataBrowser.saveError = null;
    state.tableDesigner.tables = [];
    state.tableDesigner.selectedTableName = null;
    state.tableDesigner.draft = null;
    state.tableDesigner.tablesVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.tableDesignerTablesVisible, true);
    state.tableDesigner.sqlPreviewVisible = readStoredBoolean(
        UI_PREFERENCE_STORAGE_KEYS.tableDesignerSqlPreviewVisible,
        true,
    );
    clearActiveDesignerDraft();
    state.tableDesigner.saving = false;
    state.tableDesigner.searchQuery = '';
    state.tableDesigner.supportedTypes = [];
    state.tableDesigner.error = null;
    state.tableDesigner.saveError = null;
    resetChartsState();
    state.structure.data = null;
    state.structure.detail = null;
    state.structure.tablesVisible = readStoredBoolean(UI_PREFERENCE_STORAGE_KEYS.structureTablesVisible, true);
    state.structure.tableSearchQuery = '';
    resetDocumentsState();
    // Discard older previews. Creating a setup table already returned an updated media view.
    mediaTaggingPreviewVersion++;
    state.mediaTagging.previewLoading = false;
    if (options.preserveMediaTaggingState) return;
    state.mediaTagging.loading = false;
    state.mediaTagging.saving = false;
    state.mediaTagging.creatingTag = false;
    state.mediaTagging.removingTagKey = null;
    state.mediaTagging.applying = false;
    state.mediaTagging.error = null;
    state.mediaTagging.persistedConfig = null;
    state.mediaTagging.persistedAt = null;
    state.mediaTagging.connection = null;
    state.mediaTagging.draft = createEmptyMediaTaggingDraft();
    state.mediaTagging.suggestedConfig = null;
    state.mediaTagging.schemaTables = [];
    state.mediaTagging.tagTableColumns = [];
    state.mediaTagging.mediaTableColumns = [];
    state.mediaTagging.pathCandidates = [];
    state.mediaTagging.booleanCandidates = [];
    state.mediaTagging.defaultQueries = {
        untaggedQuery: '',
        taggedQuery: '',
    };
    state.mediaTagging.mappingCandidates = [];
    state.mediaTagging.mappingSelection = {
        selectedTableName: '',
        autoDetected: false,
    };
    state.mediaTagging.tags = [];
    state.mediaTagging.workflow = null;
    state.mediaTagging.issues = [];
    state.mediaTagging.dismissedIssueKeys = [];
    state.mediaTagging.selectedTagKeys = [];
    state.mediaTagging.workflowMediaDetailsVisible = readStoredBoolean(
        UI_PREFERENCE_STORAGE_KEYS.mediaTaggingViewerVisible,
        true,
    );
    state.mediaTagging.workflowMediaRotationDegrees = 0;
    state.mediaTagging.skippedMediaKeys = [];
    state.mediaTagging.tagFormValues = {};
}

async function loadRouteData(route, options = {}) {
    stopBrowseRequest();
    // The response stream owns the analysis. Navigation and refresh release its reader.
    if (advisorController) stopAdvisorRequest();
    // Even a cached view or a switch prompt supersedes any pending table selection.
    const version = ++routeLoadVersion;
    clearRouteSlices();

    if (dataConnectionMismatch(route, state.connections.active)) {
        clearLinkedTable();
        emitChange();
        return;
    }

    if (requiresActiveDatabase(route.name) && !state.connections.active) {
        setMissingDatabaseState();
        emitChange();
        return;
    }

    if (!options.force && isMediaTaggingRouteName(route.name) && hasLoadedMediaTaggingForActiveConnection()) {
        return;
    }

    if (route.name === 'landing' || route.name === 'connections') {
        if (!options.initial) await refreshConnectionsState();
        return;
    }

    switch (route.name) {
        case 'overview':
            await loadOverview(version);
            return;
        case 'backups':
            await refreshBackupsState();
            return;
        case 'logs':
            await loadLogs();
            return;
        case 'data':
            await loadData(version, route);
            return;
        case 'charts':
            await loadCharts(version, route, options);
            return;
        case 'documents':
            await loadDocuments(version, route);
            return;
        case 'editor':
        case 'editorResults':
            await refreshQueryHistoryState();
            return;
        case 'structure':
            await loadStructure(version);
            return;
        case 'tableDesigner':
            await loadTableDesigner(version, route);
            return;
        case 'tableAdvisor':
            await loadTableAdvisor(version, route);
            return;
        case 'mediaTaggingSetup':
        case 'mediaTaggingQueue':
            await loadMediaTagging(version);
            return;
        case 'settings':
            if (!options.initial) await refreshSettingsState();
            await refreshSettingsMcpStatus();
            await checkSettingsAppVersion({ silent: true });
            return;
        default:
    }
}

function pushToast(message, tone = 'muted') {
    const id = crypto.randomUUID();
    state.toasts.push({ id, message, tone });
    emitChange();

    window.setTimeout(() => {
        dismissToast(id);
    }, 4500);
}

function withModalError(error) {
    if (!state.modal) {
        return;
    }

    state.modal.error = normalizeError(error);
    state.modal.submitting = false;
    emitChange();
}

function startModalSubmission() {
    if (!state.modal) {
        return;
    }

    state.modal.submitting = true;
    state.modal.error = null;
    emitChange();
}

function closeModalInternal() {
    if (state.modal?.kind === 'backup-restore-preview') {
        const { backupId, connectionId } = state.modal;
        resetBackupDiff();
        if (state.route.name === 'backups' && state.connections.active?.id === connectionId) {
            openRestoreBackupModal(backupId, { fromPreview: true });
        } else {
            emitChange();
        }
        return;
    }
    if (state.modal?.kind === 'discard-table-draft') {
        finishDiscardTableDraft?.(false);
        return;
    }
    if (state.modal?.kind === 'document-save-error') {
        resolveDocumentSaveError('stay');
        return;
    }
    if (state.modal?.kind === 'transaction-switch') {
        if (!state.modal.submitting) finishTransactionSwitch?.(false);
        return;
    }
    if (state.modal?.kind === 'database-discovery') {
        if (databaseDiscoveryPollTimer) {
            window.clearTimeout(databaseDiscoveryPollTimer);
            databaseDiscoveryPollTimer = null;
        }
        if (state.modal.sessionId && state.modal.scanStatus === 'running') {
            void api.cancelDatabaseDiscoveryScan(state.modal.sessionId).catch(() => {});
        }
    }
    state.modal = null;
    emitChange();
}

function getChartsResultAnalysis(snapshot = state) {
    return snapshot.charts.result ? analyzeQueryChartResult(snapshot.charts.result) : null;
}

function buildQueryChartDraft(mode, chart = null) {
    const queryItem = state.charts.detail?.item ?? null;
    const analysis = getChartsResultAnalysis();

    if (!queryItem || !analysis) {
        return null;
    }

    const existingCharts = state.charts.detail?.charts ?? [];

    if (mode === 'edit' && chart) {
        return {
            mode,
            chartId: chart.id,
            queryHistoryId: chart.queryHistoryId,
            chartType: chart.chartType,
            name: chart.name,
            nameTouched: true,
            config: structuredClone(chart.config),
            tableVisible: chart.tableVisible,
            resultColumns: buildQueryChartResultColumns(analysis),
        };
    }

    const chartType = suggestQueryChartType(analysis);
    const name = resolveUniqueQueryChartName(
        buildDefaultQueryChartName(chartType, queryItem.displayTitle),
        existingCharts,
    );

    return {
        mode: 'create',
        chartId: null,
        queryHistoryId: queryItem.id,
        chartType,
        name,
        nameTouched: false,
        config: buildSuggestedChartConfig(chartType, analysis),
        tableVisible: true,
        resultColumns: buildQueryChartResultColumns(analysis),
    };
}

function upsertChartDetailItem(updatedChart) {
    if (!updatedChart || state.charts.detail?.item?.id !== updatedChart.queryHistoryId) {
        return;
    }

    const nextCharts = [...(state.charts.detail?.charts ?? [])];
    const existingIndex = nextCharts.findIndex(chart => chart.id === updatedChart.id);

    if (existingIndex >= 0) {
        nextCharts.splice(existingIndex, 1, updatedChart);
    } else {
        nextCharts.push(updatedChart);
    }

    nextCharts.sort((left, right) => {
        const leftTime = Date.parse(left.createdAt ?? '') || 0;
        const rightTime = Date.parse(right.createdAt ?? '') || 0;
        return leftTime - rightTime || left.id - right.id;
    });

    state.charts.detail = {
        ...state.charts.detail,
        charts: nextCharts,
    };

    syncChartsQuerySummaryForHistory(updatedChart.queryHistoryId);
}

function removeChartDetailItem(chartId) {
    if (!state.charts.detail) {
        return;
    }

    state.charts.detail = {
        ...state.charts.detail,
        charts: (state.charts.detail.charts ?? []).filter(chart => chart.id !== Number(chartId)),
    };

    syncChartsQuerySummaryForHistory(state.charts.detail.item?.id);
}

export function getState() {
    return clone(state);
}

export function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export async function initializeApp(route = state.route) {
    initializing = true;
    state.ready = false;
    state.route = route;
    try {
        await Promise.all([refreshConnectionsState(), refreshSettingsState()]);
    } finally {
        initializing = false;
    }

    state.ready = true;
    void refreshDatabaseStatus();
    await setRoute(state.route, { initial: true });
}

export async function setRoute(route, { initial = false } = {}) {
    // While the shared requests are pending, only the latest destination needs data.
    if (initializing) {
        state.route = route;
        return;
    }
    if (hasPendingDocumentChanges() && !await prepareDocumentNavigation()) return;
    if (state.modal?.kind === 'discard-table-draft') {
        closeModalInternal();
        state.modal = null;
    }
    if (state.route.name === 'tableDesigner' && route.name !== 'tableDesigner') clearActiveDesignerDraft();
    if (state.modal?.kind === 'transaction-switch' && !state.modal.submitting) closeModalInternal();
    if (state.modal?.kind === 'row-update-preview') state.modal = null;
    if (state.modal?.kind === 'backup-restore-preview') resetBackupDiff();
    if (state.modal?.kind === 'backup-safety' && state.modal.operation === 'restore' && !state.modal.submitting) {
        state.modal = null;
    }
    const browser = state.dataBrowser;
    const isDataRoute = route.name === 'data';
    const nextMode = route.params?.rowPrimaryKey != null ? 'browse' : (route.params?.mode === 'sheets' ? 'sheets' : 'browse');
    const sameLoadedTable = isDataRoute && !dataConnectionMismatch(route, state.connections.active) &&
        state.route.name === 'data' && browser.table && browser.table.name === browser.selectedTable &&
        !browser.loading && !browser.tableLoading && route.params?.rowPrimaryKey == null &&
        (route.params?.tableName ?? browser.selectedTable) === browser.selectedTable;
    const modeNavigation = sameLoadedTable && nextMode !== browser.mode;

    browser.editingCell = null;
    browser.newSheetRow = null;
    if (isDataRoute) {
        resetDataPanels(nextMode);
        if (route.params?.tableName && route.params.tableName !== browser.selectedTable) browser.table = null;
    }
    state.route = route;
    if (modeNavigation) {
        rememberDataTable(browser.selectedTable);
        clearDataBrowserRowSelectionState();
        browser.saveError = null;
        browser.table = null;
        emitChange();
        await loadDataTable(++routeLoadVersion, { mode: nextMode });
        return;
    }
    syncRouteContext();
    emitChange();
    await loadRouteData(route, { initial });
}

export function openModal(kind, options = {}) {
    state.modal = {
        kind,
        error: null,
        submitting: false,
        ...options,
    };
    emitChange();
}

export function openQueryExportModal() {
    if (!hasDisplayedRows(state.editor) && !state.editor.sqlText.trim()) {
        pushToast('Enter a query before exporting.', 'alert');
        return;
    }

    // When the dialog opens mid-execution, choose the default once the result arrives.
    const source = state.editor.executing ? null : defaultQueryExportSource();
    state.modal = {
        kind: 'query-export',
        source,
        filename: getCurrentQueryExportFilename('csv', '', source),
        error: null,
        submitting: false,
    };
    emitChange();
}

export function setQueryExportSource(source, filename) {
    const { modal, editor, connections } = state;
    if (modal?.kind !== 'query-export' || modal.submitting || editor.executing || connections.resolvingTransaction) return;
    if (!canUseQueryExportSource(source)) return;

    const currentName = filename ?? modal.filename;
    modal.filename = currentName === getCurrentQueryExportFilename('csv', '', modal.source)
        ? getCurrentQueryExportFilename('csv', '', source) : currentName;
    modal.source = source;
    modal.error = null;
    emitChange();
}

function getExportableDataTable() {
    const { selectedTable, table, tableLoading } = state.dataBrowser;
    if (!table || table.name !== selectedTable || tableLoading) {
        pushToast(tableLoading ? 'Wait for the table to finish loading.' : 'No table selected for export.', 'alert');
        return null;
    }
    return table;
}

export function openDataExportModal() {
    if (!getExportableDataTable()) return;

    state.modal = {
        kind: 'data-export',
        filename: getCurrentDataTableExportFilename('csv'),
        error: null,
        submitting: false,
    };
    emitChange();
}

function getGenerateDataModalColumn(modal, columnName) {
    return (modal?.columns ?? []).find(column => column.name === columnName) ?? null;
}

function resetGenerateDataPreview(modal) {
    if (!modal) {
        return;
    }

    modal.previewRows = [];
    modal.previewColumns = (modal.columns ?? []).map(column => column.name);
}

function buildGenerateDataPayload(modal) {
    return {
        rowCount: Number(modal.rowCount ?? 100),
        mappings: (modal.mappings ?? []).map(mapping => ({
            columnName: mapping.columnName,
            generator: mapping.generator,
            options: { ...(mapping.options ?? {}) },
        })),
    };
}

export function openGenerateDataModal() {
    const table = state.dataBrowser.table;
    const tableName = table?.name ?? state.dataBrowser.selectedTable;

    if (!tableName || !table) {
        pushToast('Select a table before generating rows.', 'alert');
        return;
    }

    if (table.isShadow) {
        pushToast('Shadow tables are read-only in Tables.', 'alert');
        return;
    }

    const columns = (table.columnMeta ?? []).filter(column => column.visible && !column.generated);

    state.modal = {
        kind: 'generate-data',
        tableName,
        columns,
        rowCount: 100,
        mappings: buildSyntheticDataMappings(columns, table.foreignKeys ?? []),
        previewColumns: columns.map(column => column.name),
        previewRows: [],
        previewLoading: false,
        previewRequestId: 0,
        error: null,
        submitting: false,
    };
    emitChange();
}

export function updateGenerateDataModal(field, value, options = {}) {
    if (state.modal?.kind !== 'generate-data') {
        return;
    }

    if (field === 'rowCount') {
        const nextValue = String(value ?? '');

        if (state.modal.rowCount === nextValue) {
            return;
        }

        state.modal.rowCount = nextValue;
        state.modal.error = null;
        resetGenerateDataPreview(state.modal);
        if (options.notify !== false) {
            emitChange();
        }
    }
}

export function updateGenerateDataMapping(columnName, field, value, options = {}) {
    const modal = state.modal;

    if (modal?.kind !== 'generate-data') {
        return;
    }

    const mapping = (modal.mappings ?? []).find(item => item.columnName === columnName);

    if (!mapping) {
        return;
    }

    const column = getGenerateDataModalColumn(modal, columnName);

    if (field === 'generator') {
        const generator = normalizeSyntheticGeneratorType(value, mapping.generator);

        if (mapping.generator === generator) {
            return;
        }

        mapping.generator = generator;
        mapping.options = getDefaultSyntheticOptions(generator, column ?? {});
    } else {
        const nextValue = value;

        if ((mapping.options ?? {})[field] === nextValue) {
            return;
        }

        mapping.options = {
            ...(mapping.options ?? {}),
            [field]: nextValue,
        };
    }

    modal.error = null;
    resetGenerateDataPreview(modal);
    if (options.notify !== false) {
        emitChange();
    }
}

export async function previewGenerateDataRows() {
    const modal = state.modal;

    if (modal?.kind !== 'generate-data') {
        return null;
    }

    const requestId = (modal.previewRequestId ?? 0) + 1;
    modal.previewRequestId = requestId;
    modal.previewLoading = true;
    modal.error = null;
    emitChange();

    try {
        const response = await api.previewSyntheticDataRows(modal.tableName, buildGenerateDataPayload(modal));

        if (state.modal?.kind !== 'generate-data' || state.modal.previewRequestId !== requestId) {
            return null;
        }

        state.modal.previewColumns = response.data?.columns ?? [];
        state.modal.previewRows = response.data?.rows ?? [];
        state.modal.error = null;
        return response.data;
    } catch (error) {
        if (state.modal?.kind === 'generate-data' && state.modal.previewRequestId === requestId) {
            state.modal.error = normalizeError(error);
        }

        return null;
    } finally {
        if (state.modal?.kind === 'generate-data' && state.modal.previewRequestId === requestId) {
            state.modal.previewLoading = false;
            emitChange();
        }
    }
}

export async function submitGenerateDataRows() {
    const modal = state.modal;
    const connection = state.connections.active;

    if (modal?.kind !== 'generate-data' || modal.submitting || !connection || connection.readOnly) {
        return null;
    }

    startModalSubmission();

    try {
        const response = await api.insertSyntheticDataRows(modal.tableName, buildGenerateDataPayload(modal));
        scheduleDatabaseStatusRefresh();

        if (state.modal?.kind === 'generate-data') {
            closeModalInternal();
        }

        pushToast(response.message || `Generated ${response.data?.insertedRowCount ?? modal.rowCount} rows for ${modal.tableName}.`, 'success');
        await loadDataTable(++routeLoadVersion);
        clearDataBrowserRowSelectionState();
        return response.data;
    } catch (error) {
        withModalError(error);
        return null;
    }
}

export function openCopyColumnModal({ scope = 'editor', columnName = '', mode = 'column' } = {}) {
    const resultScope = normalizeCopyColumnScope(scope);
    const normalizedColumnName = String(columnName ?? '');
    const result = getResultByCopyColumnScope(resultScope);
    const hasColumn = (result?.columns ?? []).some(column => String(column) === normalizedColumnName);

    if (!hasColumn) {
        pushToast('Column could not be found in the current result set.', 'alert');
        return;
    }

    const preferences = readCopyColumnPreferences();

    state.modal = {
        kind: 'copy-column',
        scope: resultScope,
        columnName: normalizedColumnName,
        copyMode: normalizeCopyColumnMode(mode),
        separator: preferences.separator,
        wrapper: preferences.wrapper,
        lineBreaks: preferences.lineBreaks,
        editedText: null,
        error: null,
        submitting: false,
    };
    emitChange();
}

export function storeCopyColumnPreferences({ separator = ',', wrapper = '"', lineBreaks = false } = {}) {
    storeString(COPY_COLUMN_SEPARATOR_STORAGE_KEY, separator);
    storeString(COPY_COLUMN_WRAPPER_STORAGE_KEY, wrapper);
    storeBoolean(COPY_COLUMN_LINE_BREAKS_STORAGE_KEY, lineBreaks);

    if (state.modal?.kind === 'copy-column') {
        state.modal.separator = String(separator ?? '');
        state.modal.wrapper = String(wrapper ?? '');
        state.modal.lineBreaks = Boolean(lineBreaks);
    }
}

export function updateCopyColumnModalFormatField(field, value) {
    if (state.modal?.kind !== 'copy-column') {
        return;
    }

    const normalizedField = String(field ?? '').trim();

    if (normalizedField !== 'separator' && normalizedField !== 'wrapper' && normalizedField !== 'lineBreaks') {
        return;
    }

    const normalizedValue = normalizedField === 'lineBreaks' ? Boolean(value) : String(value ?? '');
    state.modal[normalizedField] = normalizedValue;
    state.modal.error = null;

    if (normalizedField === 'lineBreaks') {
        storeBoolean(COPY_COLUMN_LINE_BREAKS_STORAGE_KEY, normalizedValue);
    } else {
        storeString(
            normalizedField === 'separator' ? COPY_COLUMN_SEPARATOR_STORAGE_KEY : COPY_COLUMN_WRAPPER_STORAGE_KEY,
            normalizedValue,
        );
    }
    emitChange();
}

export function setCopyColumnModalEditedText(text) {
    if (state.modal?.kind !== 'copy-column') {
        return;
    }

    state.modal.editedText = String(text ?? '');
}

export function setCopyColumnModalSubmitting(submitting) {
    if (state.modal?.kind !== 'copy-column') {
        return;
    }

    state.modal.submitting = Boolean(submitting);
    if (submitting) {
        state.modal.error = null;
    }
    emitChange();
}

export function setCopyColumnModalError(error) {
    if (state.modal?.kind !== 'copy-column') {
        return;
    }

    withModalError(error);
}

export function updateCurrentDocumentDraftField(field, value) {
    if (state.route.name !== 'documents') {
        return;
    }

    const normalizedField = String(field ?? '').trim();

    if (normalizedField === 'filename') {
        state.documents.draftFilename = String(value ?? '');
    } else if (normalizedField === 'content') {
        state.documents.draftContent = String(value ?? '');
    } else {
        return;
    }

    state.documents.dirty = true;
    state.documents.saveError = null;
    emitChange();
}

export function setDocumentsPaneVisibility(pane, visible) {
    const normalizedPane = String(pane ?? '').trim();
    const nextVisible = Boolean(visible);

    if (normalizedPane !== 'editor' && normalizedPane !== 'preview') {
        return;
    }

    if (normalizedPane === 'editor') {
        state.documents.editorVisible = nextVisible;

        if (!state.documents.editorVisible && !state.documents.previewVisible) {
            state.documents.previewVisible = true;
        }
    } else {
        state.documents.previewVisible = nextVisible;

        if (!state.documents.editorVisible && !state.documents.previewVisible) {
            state.documents.editorVisible = true;
        }
    }

    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.documentsEditorVisible, state.documents.editorVisible);
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.documentsPreviewVisible, state.documents.previewVisible);
    emitChange();
}

export function toggleDocumentsPane(pane) {
    const normalizedPane = String(pane ?? '').trim();

    if (normalizedPane === 'editor') {
        setDocumentsPaneVisibility('editor', !state.documents.editorVisible);
    } else if (normalizedPane === 'preview') {
        setDocumentsPaneVisibility('preview', !state.documents.previewVisible);
    }
}

function normalizeDocumentInsertionRange(range = null, currentContent = state.documents.draftContent) {
    const contentLength = String(currentContent ?? '').length;
    const start = Number(range?.start);
    const end = Number(range?.end);
    const normalizedStart = Number.isInteger(start) ? Math.max(0, Math.min(contentLength, start)) : contentLength;
    const normalizedEnd = Number.isInteger(end)
        ? Math.max(normalizedStart, Math.min(contentLength, end))
        : normalizedStart;

    return {
        start: normalizedStart,
        end: normalizedEnd,
    };
}

function buildDocumentMarkdownInsertion(currentContent, insertion, range = null) {
    const content = String(currentContent ?? '');
    const text = String(insertion ?? '').trim();

    if (!text) {
        return content;
    }

    const normalizedRange = normalizeDocumentInsertionRange(range, content);
    const before = content.slice(0, normalizedRange.start);
    const after = content.slice(normalizedRange.end);
    const prefix = before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
    const suffix = after && !after.startsWith('\n\n') ? (after.startsWith('\n') ? '\n' : '\n\n') : '';

    return `${before}${prefix}${text}${suffix}${after}`;
}

const DOCUMENT_METADATA_MAGIC_SNIPPET_ID = 'document-metadata';
const DATABASE_INFO_MAGIC_SNIPPET_ID = 'database-info';
const TABLE_DEFINITION_MAGIC_SNIPPET_ID = 'table-definition';
const DOCUMENT_METADATA_MAGIC_SNIPPET_PATTERN =
    /(^|\n)-?[^\S\r\n]*created at:[^\r\n]*(?:\r?\n)-?[^\S\r\n]*last modified:[^\r\n]*/i;
const DATABASE_INFO_MAGIC_SNIPPET_START = '<!-- sqlite-hub:magic database-info -->';
const DATABASE_INFO_MAGIC_SNIPPET_END = '<!-- /sqlite-hub:magic database-info -->';
const DATABASE_INFO_MAGIC_SNIPPET_MARKED_PATTERN =
    /(^|\n)<!-- sqlite-hub:magic database-info -->[\s\S]*?<!-- \/sqlite-hub:magic database-info -->/i;
const DATABASE_INFO_MAGIC_SNIPPET_LEGACY_PATTERN =
    /(^|\n)## Database Info[^\S\r\n]*(?:\r?\n){2}- Database Size:[^\r\n]*(?:\r?\n)- Estimated pages:[^\r\n]*(?:\r?\n)- Tables:[^\r\n]*(?:\r?\n)- Journal Mode:[^\r\n]*/i;
const DATABASE_INFO_MAGIC_SNIPPET_PATTERN =
    /(^|\n)(?:<!-- sqlite-hub:magic database-info -->[\s\S]*?<!-- \/sqlite-hub:magic database-info -->|## Database Info[^\S\r\n]*(?:\r?\n){2}- Database Size:[^\r\n]*(?:\r?\n)- Estimated pages:[^\r\n]*(?:\r?\n)- Tables:[^\r\n]*(?:\r?\n)- Journal Mode:[^\r\n]*)/i;
const TABLE_DEFINITION_MAGIC_SNIPPET_PATTERN =
    /(^|\n)<!-- sqlite-hub:magic table-definition ([^\r\n]+) -->[\s\S]*?<!-- \/sqlite-hub:magic table-definition -->/i;
const TABLE_DEFINITION_MAGIC_SNIPPET_BLOCK_PATTERN =
    /(^|\n)<!-- sqlite-hub:magic table-definition ([^\r\n]+) -->[\s\S]*?<!-- \/sqlite-hub:magic table-definition -->/gi;
const TABLE_DEFINITION_SAMPLE_ROW_COUNTS = new Set([3, 5, 10]);
const TABLE_DEFINITION_DEFAULT_SAMPLE_ROW_COUNT = 5;
const TABLE_DEFINITION_LONG_TEXT_LIMIT = 120;

function buildDocumentMetadataMagicSnippet(context = {}) {
    const document = context.document ?? {};
    const createdAt = String(context.databaseCreatedAt ?? context.createdAt ?? document.createdAt ?? '').trim();
    const lastModifiedAt = String(
        context.lastModifiedAt ?? context.latestActivityLogTimestamp ?? document.updatedAt ?? '',
    ).trim();

    if (!createdAt || !lastModifiedAt) {
        return '';
    }

    return [
        `- created at:    ${createdAt}`,
        `- last modified: ${lastModifiedAt}`,
    ].join('\n');
}

function unwrapDatabaseInfoMagicSnippet(markdown = '') {
    const value = String(markdown ?? '').trim();
    const match = value.match(
        /^<!-- sqlite-hub:magic database-info -->\s*([\s\S]*?)\s*<!-- \/sqlite-hub:magic database-info -->$/i,
    );

    return String(match?.[1] ?? value).trim();
}

function wrapDatabaseInfoMagicSnippet(body = '') {
    const normalizedBody = String(body ?? '').trim();

    if (!normalizedBody) {
        return '';
    }

    return [
        DATABASE_INFO_MAGIC_SNIPPET_START,
        normalizedBody,
        DATABASE_INFO_MAGIC_SNIPPET_END,
    ].join('\n');
}

function buildDatabaseInfoMagicSnippetBody(context = {}) {
    const providedMarkdown = unwrapDatabaseInfoMagicSnippet(context.databaseInfoMarkdown);

    if (providedMarkdown) {
        return providedMarkdown;
    }

    const overview = context.overview;

    if (!overview) {
        return '';
    }

    const estimatedSizeBytes = overview.estimatedSizeBytes || overview.file?.sizeBytes || 0;

    return [
        '## Database Info',
        '',
        `- Database Size: ${formatBytes(overview.file?.sizeBytes ?? estimatedSizeBytes)}`,
        `- Estimated pages: ${formatNumber(overview.sqlite?.pageCount ?? 0)}`,
        `- Tables: ${formatNumber(overview.counts?.tables ?? 0)}`,
        `- Journal Mode: ${String(overview.sqlite?.journalMode ?? 'n/a').toUpperCase()}`,
    ].join('\n');
}

function buildDatabaseInfoMagicSnippet(context = {}) {
    return wrapDatabaseInfoMagicSnippet(buildDatabaseInfoMagicSnippetBody(context));
}

function buildDatabaseInfoMarkdown(overview = {}) {
    return buildDatabaseInfoMagicSnippetBody({ overview });
}

function normalizeTableDefinitionSampleRowCount(value) {
    const numericValue = Number(value);

    return TABLE_DEFINITION_SAMPLE_ROW_COUNTS.has(numericValue)
        ? numericValue
        : TABLE_DEFINITION_DEFAULT_SAMPLE_ROW_COUNT;
}

function normalizeTableDefinitionOptions(options = {}) {
    const tableName = String(options.tableName ?? options.table ?? '').trim();
    const markdownTable = Boolean(options.markdownTable ?? options.includeMarkdownTable ?? false);
    const sqlDefinition = Boolean(options.sqlDefinition ?? options.includeSqlDefinition ?? false);
    const sampleData = Boolean(options.sampleData ?? options.includeSampleData ?? false);

    return {
        tableName,
        markdownTable,
        sqlDefinition,
        sampleData,
        sampleRowCount: normalizeTableDefinitionSampleRowCount(options.sampleRowCount),
    };
}

function normalizeTableDefinitionTableKey(tableName) {
    return String(tableName ?? '').trim().toLowerCase();
}

function getTableDefinitionSnippetKey(options = {}) {
    const normalized = normalizeTableDefinitionOptions(options);

    return JSON.stringify({
        tableName: normalizeTableDefinitionTableKey(normalized.tableName),
        markdownTable: normalized.markdownTable,
        sqlDefinition: normalized.sqlDefinition,
        sampleData: normalized.sampleData,
        sampleRowCount: normalized.sampleRowCount,
    });
}

function encodeDocumentMagicSnippetMetadata(metadata = {}) {
    return encodeURIComponent(JSON.stringify(metadata));
}

function decodeDocumentMagicSnippetMetadata(encodedMetadata = '') {
    try {
        return JSON.parse(decodeURIComponent(String(encodedMetadata ?? '').trim()));
    } catch {
        return null;
    }
}

function buildTableDefinitionMagicSnippetMetadata(options = {}) {
    const normalized = normalizeTableDefinitionOptions(options);

    return {
        type: TABLE_DEFINITION_MAGIC_SNIPPET_ID,
        version: 1,
        tableName: normalized.tableName,
        markdownTable: normalized.markdownTable,
        sqlDefinition: normalized.sqlDefinition,
        sampleData: normalized.sampleData,
        sampleRowCount: normalized.sampleRowCount,
    };
}

function normalizeMarkdownInlineText(value = '') {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function escapeMarkdownTableCell(value = '') {
    return String(value ?? '')
        .replace(/\r?\n/g, ' ')
        .replace(/\\/g, '\\\\')
        .replace(/\|/g, '\\|')
        .trim();
}

function escapeRegExpText(value = '') {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function expressionReferencesColumn(expression = '', columnName = '') {
    const normalizedColumn = String(columnName ?? '').trim();

    if (!normalizedColumn) {
        return false;
    }

    return new RegExp(`(^|[^A-Za-z0-9_$])${escapeRegExpText(normalizedColumn)}([^A-Za-z0-9_$]|$)`, 'i').test(
        String(expression ?? ''),
    );
}

function tableColumnHasUniqueConstraint(table = {}, columnName = '') {
    return (table.indexes ?? []).some(index => {
        if (!index?.unique) {
            return false;
        }

        const indexColumns = (index.columns ?? [])
            .map(column => String(column.name ?? '').trim())
            .filter(Boolean);

        return indexColumns.length === 1 && indexColumns[0] === columnName;
    });
}

function tableColumnHasAutoincrement(table = {}, column = {}) {
    return Boolean(column.primaryKeyPosition) && /\bAUTOINCREMENT\b/i.test(String(table.ddl ?? ''));
}

function getColumnForeignKeyRestrictions(table = {}, columnName = '') {
    return (table.foreignKeys ?? [])
        .flatMap(foreignKey =>
            (foreignKey.mappings ?? [])
                .filter(mapping => mapping.from === columnName)
                .map(mapping => {
                    const referencedColumn = String(mapping.to ?? '').trim();
                    const columnSuffix = referencedColumn ? `(${referencedColumn})` : '';

                    return `REFERENCES ${foreignKey.referencedTable}${columnSuffix}`;
                }),
        )
        .filter(Boolean);
}

function buildColumnRestrictionText(table = {}, column = {}) {
    const restrictions = [];

    if (Number(column.primaryKeyPosition ?? 0) > 0) {
        restrictions.push('PRIMARY KEY');
    }

    if (tableColumnHasAutoincrement(table, column)) {
        restrictions.push('AUTOINCREMENT');
    }

    if (column.notNull) {
        restrictions.push('NOT NULL');
    }

    if (tableColumnHasUniqueConstraint(table, column.name)) {
        restrictions.push('UNIQUE');
    }

    if (column.defaultValue !== null && column.defaultValue !== undefined && String(column.defaultValue).trim()) {
        restrictions.push(`DEFAULT ${String(column.defaultValue).trim()}`);
    }

    (table.checkConstraints ?? [])
        .filter(constraint => expressionReferencesColumn(constraint.expression, column.name))
        .forEach(constraint => restrictions.push(`CHECK (${String(constraint.expression ?? '').trim()})`));

    restrictions.push(...getColumnForeignKeyRestrictions(table, column.name));

    return restrictions.join(', ');
}

function getVisibleTableDefinitionColumns(table = {}) {
    return (table.columns ?? []).filter(column => column.visible !== false && !column.generated);
}

function buildTableDefinitionMarkdownTable(table = {}) {
    const rows = getVisibleTableDefinitionColumns(table).map(column => [
        escapeMarkdownTableCell(column.name),
        escapeMarkdownTableCell(column.declaredType || column.affinity || ''),
        escapeMarkdownTableCell(buildColumnRestrictionText(table, column)),
    ]);

    return [
        '| Column | Type | Restrictions |',
        '|---|---|---|',
        ...rows.map(row => `| ${row.join(' | ')} |`),
    ].join('\n');
}

function normalizeSqlDefinition(sql = '') {
    const statement = String(sql ?? '').trim();

    if (!statement) {
        return '';
    }

    return /;\s*$/.test(statement) ? statement : `${statement};`;
}

function buildTableDefinitionSqlBlock(table = {}) {
    const statement = normalizeSqlDefinition(table.ddl);

    if (!statement) {
        return '';
    }

    return ['```sql', statement, '```'].join('\n');
}

function formatTableDefinitionSampleValue(value) {
    if (value && typeof value === 'object' && value.__type === 'blob') {
        return `[BLOB - ${formatBytes(value.sizeBytes ?? 0)}]`;
    }

    if (value === null) {
        return 'NULL';
    }

    if (value === undefined) {
        return '';
    }

    const rawText =
        typeof value === 'object'
            ? JSON.stringify(value)
            : String(value);
    const normalizedText = rawText.replace(/\s+/g, ' ').trim();

    return normalizedText.length > TABLE_DEFINITION_LONG_TEXT_LIMIT
        ? `${normalizedText.slice(0, TABLE_DEFINITION_LONG_TEXT_LIMIT - 3)}...`
        : normalizedText;
}

function isNumericTableDefinitionColumn(table = {}, columnName = '') {
    const column = (table.columns ?? []).find(candidate => candidate.name === columnName);
    const affinity = String(column?.affinity ?? column?.declaredType ?? '').toUpperCase();

    return ['INTEGER', 'REAL', 'NUMERIC'].includes(affinity);
}

function buildTableDefinitionSampleDataMarkdown(table = {}, sampleData = {}) {
    const columns = (sampleData.columns ?? getVisibleTableDefinitionColumns(table).map(column => column.name))
        .filter(columnName => columnName !== '__identity__');
    const rows = (sampleData.rows ?? []).slice(0, normalizeTableDefinitionSampleRowCount(sampleData.limit));

    if (!rows.length) {
        return ['### Sample Data', '', '_No rows available._'].join('\n');
    }

    const header = `| ${columns.map(escapeMarkdownTableCell).join(' | ')} |`;
    const alignment = `| ${columns
        .map(columnName => (isNumericTableDefinitionColumn(table, columnName) ? '---:' : '---'))
        .join(' | ')} |`;
    const rowLines = rows.map(row => {
        const cells = columns.map(columnName => escapeMarkdownTableCell(formatTableDefinitionSampleValue(row[columnName])));

        return `| ${cells.join(' | ')} |`;
    });

    return ['### Sample Data', '', header, alignment, ...rowLines].join('\n');
}

function buildMissingTableDefinitionSnippetBody(tableName, message = 'Table no longer exists.') {
    return [`## Definition: ${normalizeMarkdownInlineText(tableName || 'Table')}`, '', message].join('\n');
}

function buildTableDefinitionSnippetBody({ table = null, sampleData = null, options = {}, errorMessage = '' } = {}) {
    const normalizedOptions = normalizeTableDefinitionOptions(options);

    if (!table || errorMessage) {
        return buildMissingTableDefinitionSnippetBody(normalizedOptions.tableName, errorMessage || 'Table no longer exists.');
    }

    if (table.isShadow) {
        return buildMissingTableDefinitionSnippetBody(
            normalizedOptions.tableName,
            'Shadow tables are not available for table definitions.',
        );
    }

    const sections = [`## Definition: ${normalizeMarkdownInlineText(table.name ?? normalizedOptions.tableName)}`];

    if (normalizedOptions.markdownTable) {
        sections.push('', buildTableDefinitionMarkdownTable(table));
    }

    if (normalizedOptions.sqlDefinition) {
        const sqlBlock = buildTableDefinitionSqlBlock(table);

        if (sqlBlock) {
            sections.push('', sqlBlock);
        }
    }

    if (normalizedOptions.sampleData) {
        sections.push('', buildTableDefinitionSampleDataMarkdown(table, sampleData ?? {}));
    }

    if (sections.length === 1) {
        sections.push('', '_No table definition options are enabled._');
    }

    return sections.join('\n');
}

export function buildTableDefinitionMagicSnippet(context = {}) {
    const options = normalizeTableDefinitionOptions(context.options ?? context);
    const metadata = buildTableDefinitionMagicSnippetMetadata(options);
    const body = buildTableDefinitionSnippetBody({
        table: context.table ?? null,
        sampleData: context.sampleData ?? null,
        options,
        errorMessage: context.errorMessage ?? '',
    });

    if (!options.tableName) {
        return '';
    }

    return [
        `<!-- sqlite-hub:magic table-definition ${encodeDocumentMagicSnippetMetadata(metadata)} -->`,
        body,
        '<!-- /sqlite-hub:magic table-definition -->',
    ].join('\n');
}

export function getDocumentTableDefinitionMagicSnippets(content = '') {
    TABLE_DEFINITION_MAGIC_SNIPPET_BLOCK_PATTERN.lastIndex = 0;

    return Array.from(String(content ?? '').matchAll(TABLE_DEFINITION_MAGIC_SNIPPET_BLOCK_PATTERN))
        .map(match => {
            const metadata = decodeDocumentMagicSnippetMetadata(match[2]);
            const options = normalizeTableDefinitionOptions(metadata ?? {});

            return metadata && options.tableName
                ? {
                      metadata,
                      options,
                      key: getTableDefinitionSnippetKey(options),
                      tableKey: normalizeTableDefinitionTableKey(options.tableName),
                  }
                : null;
        })
        .filter(Boolean);
}

export function hasDocumentTableDefinitionMagicSnippet(content = '', tableName = '') {
    const tableKey = normalizeTableDefinitionTableKey(tableName);

    if (!tableKey) {
        return false;
    }

    return getDocumentTableDefinitionMagicSnippets(content).some(snippet => snippet.tableKey === tableKey);
}

async function buildTableDefinitionMagicSnippetFromOptions(options = {}) {
    const normalizedOptions = normalizeTableDefinitionOptions(options);

    if (!normalizedOptions.tableName) {
        return '';
    }

    try {
        const structureResponse = await api.getStructureDetail(normalizedOptions.tableName);
        const table = structureResponse.data ?? null;

        if (!table || table.isShadow) {
            return buildTableDefinitionMagicSnippet({
                ...normalizedOptions,
                errorMessage: table?.isShadow
                    ? 'Shadow tables are not available for table definitions.'
                    : 'Table no longer exists.',
            });
        }

        let sampleData = null;

        if (normalizedOptions.sampleData) {
            const sampleResponse = await api.getDataTable(normalizedOptions.tableName, {
                limit: normalizedOptions.sampleRowCount,
                offset: 0,
            });

            sampleData = sampleResponse.data ?? {};
        }

        return buildTableDefinitionMagicSnippet({
            ...normalizedOptions,
            table,
            sampleData,
        });
    } catch {
        return buildTableDefinitionMagicSnippet({
            ...normalizedOptions,
            errorMessage: 'Table no longer exists.',
        });
    }
}

async function getSnippetMetadata() {
    const active = state.connections.active;
    const { data } = await api.getDatabaseMetadata();
    if (!sameDatabase(active, data?.connection) || !sameDatabase(active, state.connections.active)) {
        throw new Error('The active database changed. Reopen the document.');
    }
    return data;
}

async function hydrateDocumentMetadataMagicSnippetContext(context = {}) {
    const metadata = await hydrateDatabaseInfoMagicSnippetContext(context);
    return {
        ...metadata,
        latestActivityLogTimestamp: await getLatestActivityLogTimestamp(context.document?.updatedAt ?? null),
        databaseCreatedAt: metadata.overview?.file?.createdAt ?? context.databaseCreatedAt ?? null,
    };
}

async function hydrateDatabaseInfoMagicSnippetContext(context = {}) {
    // Both time metadata and Database Info can occur in the same document.
    if (context.overview) return context;
    try {
        return { ...context, overview: await getSnippetMetadata() };
    } catch {
        return context;
    }
}

async function hydrateTableDefinitionMagicSnippetContext(context = {}) {
    const content = String(context.content ?? context.document?.content ?? '');
    const snippets = getDocumentTableDefinitionMagicSnippets(content);

    if (!snippets.length) {
        return context;
    }

    const tableDefinitionSnippets = new Map(context.tableDefinitionSnippets ?? []);

    for (const snippet of snippets) {
        if (tableDefinitionSnippets.has(snippet.key)) {
            continue;
        }

        tableDefinitionSnippets.set(snippet.key, {
            markdown: await buildTableDefinitionMagicSnippetFromOptions(snippet.options),
        });
    }

    return {
        ...context,
        tableDefinitionSnippets,
    };
}

const DOCUMENT_MAGIC_SNIPPETS = [
    {
        id: DOCUMENT_METADATA_MAGIC_SNIPPET_ID,
        pattern: DOCUMENT_METADATA_MAGIC_SNIPPET_PATTERN,
        build: buildDocumentMetadataMagicSnippet,
        hydrateContext: hydrateDocumentMetadataMagicSnippetContext,
    },
    {
        id: DATABASE_INFO_MAGIC_SNIPPET_ID,
        pattern: DATABASE_INFO_MAGIC_SNIPPET_PATTERN,
        build: buildDatabaseInfoMagicSnippet,
        hydrateContext: hydrateDatabaseInfoMagicSnippetContext,
    },
    {
        id: TABLE_DEFINITION_MAGIC_SNIPPET_ID,
        pattern: TABLE_DEFINITION_MAGIC_SNIPPET_PATTERN,
        hydrateContext: hydrateTableDefinitionMagicSnippetContext,
        replace(content, context = {}) {
            if (!context.tableDefinitionSnippets) {
                return String(content ?? '');
            }

            TABLE_DEFINITION_MAGIC_SNIPPET_BLOCK_PATTERN.lastIndex = 0;

            return String(content ?? '').replace(
                TABLE_DEFINITION_MAGIC_SNIPPET_BLOCK_PATTERN,
                (match, prefix = '', encodedMetadata = '') => {
                    const metadata = decodeDocumentMagicSnippetMetadata(encodedMetadata);
                    const options = normalizeTableDefinitionOptions(metadata ?? {});
                    const key = getTableDefinitionSnippetKey(options);
                    const replacement = context.tableDefinitionSnippets.get(key)?.markdown;

                    return replacement ? `${prefix}${replacement}` : match;
                },
            );
        },
    },
];

function getDocumentMagicSnippet(snippetId) {
    return DOCUMENT_MAGIC_SNIPPETS.find(snippet => snippet.id === snippetId) ?? null;
}

function hasDocumentMagicSnippet(content, snippet) {
    return snippet.pattern.test(String(content ?? ''));
}

function replaceDocumentMagicSnippet(content, snippet, context = {}) {
    const block = String(snippet.build(context) ?? '').trim();

    if (!block || !hasDocumentMagicSnippet(content, snippet)) {
        return String(content ?? '');
    }

    return String(content ?? '').replace(snippet.pattern, (match, prefix = '') => `${prefix}${block}`);
}

async function buildDocumentMagicSnippetContext(content, document) {
    let context = { document, content, databaseCreatedAt: state.connections.active?.createdAt ?? null };

    for (const snippet of DOCUMENT_MAGIC_SNIPPETS) {
        if (!hasDocumentMagicSnippet(content, snippet) || !snippet.hydrateContext) {
            continue;
        }

        context = await snippet.hydrateContext(context);
    }

    return context;
}

export function updateDocumentMagicSnippets(content, context = {}) {
    return DOCUMENT_MAGIC_SNIPPETS.reduce(
        (nextContent, snippet) =>
            typeof snippet.replace === 'function'
                ? snippet.replace(nextContent, context)
                : replaceDocumentMagicSnippet(nextContent, snippet, context),
        String(content ?? ''),
    );
}

export function insertDocumentMagicSnippet(currentContent, snippetId, context = {}, range = null) {
    const content = String(currentContent ?? '');
    const snippet = getDocumentMagicSnippet(snippetId);

    if (!snippet) {
        return {
            alreadyInserted: false,
            content,
            inserted: false,
        };
    }

    if (hasDocumentMagicSnippet(content, snippet)) {
        return {
            alreadyInserted: true,
            content,
            inserted: false,
        };
    }

    const block = String(snippet.build(context) ?? '').trim();

    if (!block) {
        return {
            alreadyInserted: false,
            content,
            inserted: false,
        };
    }

    return {
        alreadyInserted: false,
        content: buildDocumentMarkdownInsertion(content, block, range),
        inserted: true,
    };
}

export function upsertDocumentMagicSnippet(currentContent, snippetId, context = {}, range = null) {
    const content = String(currentContent ?? '');
    const snippet = getDocumentMagicSnippet(snippetId);
    const block = String(snippet?.build(context) ?? '').trim();

    if (!snippet || !block) {
        return content;
    }

    if (hasDocumentMagicSnippet(content, snippet)) {
        return replaceDocumentMagicSnippet(content, snippet, context);
    }

    return buildDocumentMarkdownInsertion(content, block, range);
}

export function upsertDatabaseInfoMarkdown(currentContent, databaseInfoMarkdown, range = null) {
    return upsertDocumentMagicSnippet(
        currentContent,
        DATABASE_INFO_MAGIC_SNIPPET_ID,
        { overview: null, databaseInfoMarkdown },
        range,
    );
}

export function getLatestActivityLogTimestampFromResponse(response = {}) {
    return String(response?.data?.items?.[0]?.occurredAt ?? '').trim() || null;
}

async function getLatestActivityLogTimestamp(fallback = null) {
    try {
        const response = await api.getLogs({
            connectionId: state.connections.active?.id,
            range: 'all',
            limit: 1,
        });

        return getLatestActivityLogTimestampFromResponse(response) ?? fallback;
    } catch {
        return fallback;
    }
}

async function getDatabaseCreatedAt(fallback = null) {
    try {
        const metadata = await getSnippetMetadata();
        return metadata.file?.createdAt ?? metadata.connection?.createdAt ?? fallback;
    } catch {
        return fallback;
    }
}

async function updateDocumentMagicSnippetsOnOpen(version, document) {
    if (!document?.id) {
        return document;
    }

    const context = await buildDocumentMagicSnippetContext(document.content, document);
    if (version !== routeLoadVersion) return null;
    const nextContent = updateDocumentMagicSnippets(document.content, context);

    if (nextContent === String(document.content ?? '')) {
        return document;
    }

    try {
        const response = await api.updateDocument(document.id, {
            content: nextContent,
        });

        if (version !== routeLoadVersion) {
            return null;
        }

        return response.data ?? { ...document, content: nextContent };
    } catch {
        return document;
    }
}

export function insertMarkdownIntoCurrentDocumentDraft(markdown, range = null) {
    if (!state.documents.selectedId) {
        return false;
    }

    const nextContent = buildDocumentMarkdownInsertion(state.documents.draftContent, markdown, range);

    if (nextContent === state.documents.draftContent) {
        return false;
    }

    state.documents.draftContent = nextContent;
    state.documents.dirty = true;
    state.documents.saveError = null;
    emitChange();
    return true;
}

export async function insertMarkdownIntoLastOpenDocument(markdown) {
    if (state.route.name === 'documents' && state.documents.selectedId) {
        const inserted = insertMarkdownIntoCurrentDocumentDraft(markdown);

        return {
            documentId: state.documents.selectedId,
            inserted,
            saved: false,
        };
    }

    const documentId = lastOpenDocumentId ?? state.documents.selectedId;

    if (!documentId) {
        return {
            documentId: null,
            inserted: false,
            saved: false,
        };
    }

    const response = await api.getDocument(documentId);
    const document = response.data ?? null;

    if (!document?.id) {
        return {
            documentId: null,
            inserted: false,
            saved: false,
        };
    }

    const nextContent = buildDocumentMarkdownInsertion(document.content, markdown);

    if (nextContent === document.content) {
        return {
            documentId: document.id,
            inserted: false,
            saved: false,
        };
    }

    const updateResponse = await api.updateDocument(document.id, {
        content: nextContent,
    });
    const updatedDocument = updateResponse.data ?? document;

    lastOpenDocumentId = updatedDocument.id;
    upsertDocumentSummary(updatedDocument);

    return {
        documentId: updatedDocument.id,
        inserted: true,
        saved: true,
    };
}

function getDocumentInsertQueryTitle(query) {
    return query?.displayTitle || query?.title || query?.previewSql || query?.rawSql || 'Saved query';
}

export function buildSavedQueriesMarkdown(queries = []) {
    const queryTitles = (Array.isArray(queries) ? queries : [])
        .map(query => String(getDocumentInsertQueryTitle(query)).replace(/\s+/g, ' ').trim())
        .filter(Boolean);

    if (!queryTitles.length) {
        return '';
    }

    return [
        '## Saved Queries',
        '',
        ...queryTitles.map(title => `- ${title}`),
    ].join('\n');
}

async function openDocumentInsertModal(kind, insertionRange = null) {
    if (!state.documents.selectedId) {
        pushToast('Select a document before inserting Markdown.', 'alert');
        return;
    }

    state.modal = {
        kind,
        documentId: state.documents.selectedId,
        insertionRange: normalizeDocumentInsertionRange(insertionRange),
        queries: [],
        selectedHistoryId: '',
        loading: true,
        error: null,
        submitting: false,
    };
    emitChange();

    try {
        const response = await api.getQueryHistory({
            tab: 'saved',
            onlySaved: true,
            limit: 100,
        });
        const loadedQueries = response.data?.items ?? [];
        const queries =
            kind === 'document-insert-note'
                ? loadedQueries.filter(query => String(query.notes ?? '').trim())
                : loadedQueries;

        if (state.modal?.kind !== kind) {
            return;
        }

        state.modal.queries = queries;
        state.modal.selectedHistoryId = String(queries[0]?.id ?? '');
        state.modal.loading = false;
        state.modal.error = null;
        emitChange();
    } catch (error) {
        if (state.modal?.kind !== kind) {
            return;
        }

        state.modal.loading = false;
        state.modal.error = normalizeError(error);
        emitChange();
    }
}

export function updateDocumentInsertQuerySelection(historyId) {
    if (state.modal?.kind !== 'document-insert-table' && state.modal?.kind !== 'document-insert-note') {
        return;
    }

    state.modal.selectedHistoryId = String(historyId ?? '');
    state.modal.error = null;
    emitChange();
}

function getSelectedDocumentInsertQuery(modal) {
    const selectedHistoryId = String(modal?.selectedHistoryId ?? '');

    return (modal?.queries ?? []).find(query => String(query.id) === selectedHistoryId) ?? null;
}

function setDocumentInsertModalError(message, code = 'DOCUMENT_INSERT_UNAVAILABLE') {
    if (!state.modal) {
        return;
    }

    state.modal.error = { code, message };
    state.modal.submitting = false;
    emitChange();
}

function canSubmitDocumentInsertModal(modal, kind) {
    if (modal?.kind !== kind) {
        return false;
    }

    if (String(modal.documentId ?? '') !== String(state.documents.selectedId ?? '')) {
        setDocumentInsertModalError('The selected document changed while the dialog was open.');
        return false;
    }

    return true;
}

export async function openDocumentInsertTableModal(insertionRange = null) {
    await openDocumentInsertModal('document-insert-table', insertionRange);
}

export async function openDocumentInsertNoteModal(insertionRange = null) {
    await openDocumentInsertModal('document-insert-note', insertionRange);
}

export async function openDocumentInsertChartModal(insertionRange = null, repair = null) {
    if (!state.documents.selectedId) {
        pushToast('Select a document before inserting a chart.', 'alert');
        return;
    }

    const databaseId = String(state.connections.active?.id ?? '').trim();

    if (!databaseId) {
        pushToast('Select a database before inserting a chart.', 'alert');
        return;
    }

    const range = repair
        ? getLinkedChartRange(state.documents.draftContent, repair.lineIndex)
        : normalizeDocumentInsertionRange(insertionRange);
    if (repair && (!range || range.path !== repair.path)) {
        pushToast('The chart link changed. Try again from the current preview.', 'alert');
        return;
    }

    const modal = {
        kind: 'document-insert-chart',
        documentId: state.documents.selectedId,
        databaseId,
        insertionRange: range,
        relink: Boolean(repair),
        lineIndex: repair?.lineIndex,
        charts: [],
        selectedChartId: '',
        loading: true,
        error: null,
        submitting: false,
    };
    state.modal = modal;
    emitChange();

    try {
        const response = await api.getQueryHistoryCharts();
        if (state.modal !== modal) return;
        if (state.connections.active?.id !== databaseId || response.metadata?.databaseKey !== databaseId) {
            throw new Error('The active database changed. Reopen the chart picker.');
        }
        modal.charts = (response.data ?? []).map(chart => ({
            ...chart,
            publicUrl: buildChartPublicUrl(chart, databaseId),
        }));
        modal.selectedChartId = String(modal.charts[0]?.id ?? '');
    } catch (error) {
        if (state.modal === modal) modal.error = normalizeError(error);
    } finally {
        if (state.modal === modal) {
            modal.loading = false;
            emitChange();
        }
    }
}

export function updateDocumentInsertChartSelection(chartId) {
    if (state.modal?.kind !== 'document-insert-chart') {
        return;
    }

    state.modal.selectedChartId = String(chartId ?? '');
    state.modal.error = null;
    emitChange();
}

function getSelectedDocumentInsertChart(modal) {
    const selectedChartId = String(modal?.selectedChartId ?? '');

    return (modal?.charts ?? []).find(chart => String(chart.id) === selectedChartId) ?? null;
}

function getDocumentTableDefinitionModalOptions(modal = state.modal) {
    return normalizeTableDefinitionOptions({
        tableName: modal?.selectedTableName,
        markdownTable: modal?.markdownTable,
        sqlDefinition: modal?.sqlDefinition,
        sampleData: modal?.sampleData,
        sampleRowCount: modal?.sampleRowCount,
    });
}

function setDocumentTableDefinitionModalError(message, code = 'TABLE_DEFINITION_INSERT_UNAVAILABLE') {
    setDocumentInsertModalError(message, code);
}

export async function openDocumentInsertTableDefinitionModal(insertionRange = null) {
    if (!state.documents.selectedId) {
        pushToast('Select a document before inserting a table definition.', 'alert');
        return;
    }

    state.modal = {
        kind: 'document-insert-table-definition',
        documentId: state.documents.selectedId,
        insertionRange: normalizeDocumentInsertionRange(insertionRange),
        tables: [],
        selectedTableName: '',
        markdownTable: true,
        sqlDefinition: false,
        sampleData: false,
        sampleRowCount: TABLE_DEFINITION_DEFAULT_SAMPLE_ROW_COUNT,
        loading: true,
        error: null,
        submitting: false,
    };
    emitChange();

    try {
        const response = await api.getDataTables();
        const tables = (response.data?.tables ?? []).filter(table => !table.isShadow && table.tableKind !== 'shadow');

        if (state.modal?.kind !== 'document-insert-table-definition') {
            return;
        }

        state.modal.tables = tables;
        state.modal.selectedTableName = String(tables[0]?.name ?? '');
        state.modal.loading = false;
        state.modal.error = null;
        emitChange();
    } catch (error) {
        if (state.modal?.kind !== 'document-insert-table-definition') {
            return;
        }

        state.modal.loading = false;
        state.modal.error = normalizeError(error);
        emitChange();
    }
}

export function updateDocumentTableDefinitionSelection(tableName) {
    if (state.modal?.kind !== 'document-insert-table-definition') {
        return;
    }

    const selectedTable = (state.modal.tables ?? []).find(table => table.name === tableName);

    state.modal.selectedTableName = String(selectedTable?.name ?? '');
    state.modal.error = null;
    emitChange();
}

export function updateDocumentTableDefinitionOption(option, value) {
    if (state.modal?.kind !== 'document-insert-table-definition') {
        return;
    }

    const normalizedOption = String(option ?? '');

    if (!['markdownTable', 'sqlDefinition', 'sampleData'].includes(normalizedOption)) {
        return;
    }

    state.modal[normalizedOption] = Boolean(value);
    state.modal.error = null;
    emitChange();
}

export function updateDocumentTableDefinitionSampleRowCount(value) {
    if (state.modal?.kind !== 'document-insert-table-definition') {
        return;
    }

    state.modal.sampleRowCount = normalizeTableDefinitionSampleRowCount(value);
    state.modal.error = null;
    emitChange();
}

export async function submitDocumentInsertTableDefinition() {
    const modal = state.modal;

    if (!canSubmitDocumentInsertModal(modal, 'document-insert-table-definition')) {
        return false;
    }

    const options = getDocumentTableDefinitionModalOptions(modal);

    if (!options.tableName) {
        setDocumentTableDefinitionModalError('Select a table before inserting a definition.');
        return false;
    }

    if (!options.markdownTable && !options.sqlDefinition && !options.sampleData) {
        setDocumentTableDefinitionModalError('Select at least one table definition option.');
        return false;
    }

    if (hasDocumentTableDefinitionMagicSnippet(state.documents.draftContent, options.tableName)) {
        pushToast('Magic Snippet already inserted.');
        return false;
    }

    startModalSubmission();

    try {
        const markdown = await buildTableDefinitionMagicSnippetFromOptions(options);
        const inserted = insertMarkdownIntoCurrentDocumentDraft(markdown, modal.insertionRange);

        closeModalInternal();
        if (inserted) {
            pushToast(`Inserted definition for "${options.tableName}".`, 'success');
        }
        return inserted;
    } catch (error) {
        withModalError(error);
        return false;
    }
}

export async function submitDocumentInsertTable() {
    const modal = state.modal;

    if (!canSubmitDocumentInsertModal(modal, 'document-insert-table')) {
        return false;
    }

    const query = getSelectedDocumentInsertQuery(modal);

    if (!query) {
        setDocumentInsertModalError('Select a saved query before inserting a table.');
        return false;
    }

    startModalSubmission();

    try {
        const response = await api.getQueryExport(query.rawSql, 'md');
        const markdownTable = String(response.data?.content ?? '').trim();

        if (!markdownTable) {
            throw new Error('The selected query returned no Markdown table content.');
        }

        const inserted = insertMarkdownIntoCurrentDocumentDraft(markdownTable, modal.insertionRange);

        closeModalInternal();
        if (inserted) {
            pushToast(`Inserted table from "${getDocumentInsertQueryTitle(query)}".`, 'success');
        }
        return inserted;
    } catch (error) {
        withModalError(error);
        return false;
    }
}

export function submitDocumentInsertChart() {
    const modal = state.modal;

    if (!canSubmitDocumentInsertModal(modal, 'document-insert-chart')) {
        return false;
    }

    if (modal.loading || modal.submitting) return false;
    if (state.connections.active?.id !== modal.databaseId) {
        setDocumentInsertModalError('The active database changed. Reopen the chart picker.');
        return false;
    }
    const chart = getSelectedDocumentInsertChart(modal);
    const markdown = buildChartMarkdownImage(chart, modal.databaseId);

    if (!chart || !markdown) {
        setDocumentInsertModalError('Select a chart before inserting an image.');
        return false;
    }

    if (modal.relink) {
        const content = state.documents.draftContent;
        const range = getLinkedChartRange(content, modal.lineIndex);
        if (!range || range.source !== modal.insertionRange.source || range.start !== modal.insertionRange.start) {
            setDocumentInsertModalError('The chart link changed. Try again from the current preview.');
            return false;
        }
        if (range.source === markdown) {
            setDocumentInsertModalError('Choose a different chart to replace this link.');
            return false;
        }
        // A repair replaces just the selected image, including its alt text.
        // Normal insertions add paragraph breaks that would alter the document.
        updateCurrentDocumentDraftField('content', content.slice(0, range.start) + markdown + content.slice(range.end));
    } else if (!insertMarkdownIntoCurrentDocumentDraft(markdown, modal.insertionRange)) {
        return false;
    }
    closeModalInternal();
    pushToast(`${modal.relink ? 'Relinked' : 'Inserted'} chart "${chart.name}".`, 'success');
    return true;
}

export async function insertCurrentDocumentDatabaseInfo(insertionRange = null) {
    if (!state.documents.selectedId) {
        pushToast('Select a document before inserting database info.', 'alert');
        return false;
    }

    const snippet = getDocumentMagicSnippet(DATABASE_INFO_MAGIC_SNIPPET_ID);

    if (snippet && hasDocumentMagicSnippet(state.documents.draftContent, snippet)) {
        pushToast('Magic Snippet already inserted.');
        return false;
    }

    try {
        const metadata = await getSnippetMetadata();
        const result = insertDocumentMagicSnippet(
            state.documents.draftContent,
            DATABASE_INFO_MAGIC_SNIPPET_ID,
            { databaseInfoMarkdown: buildDatabaseInfoMarkdown(metadata) },
            insertionRange,
        );

        if (result.alreadyInserted) {
            pushToast('Magic Snippet already inserted.');
            return false;
        }

        if (!result.inserted || result.content === state.documents.draftContent) {
            return false;
        }

        state.documents.draftContent = result.content;
        state.documents.dirty = true;
        state.documents.saveError = null;
        emitChange();
        pushToast('Database info inserted.', 'success');
        return true;
    } catch (error) {
        pushToast(normalizeError(error).message || 'Database info could not be inserted.', 'alert');
        return false;
    }
}

export async function insertCurrentDocumentTimeMetadata(insertionRange = null) {
    if (!state.documents.selectedId) {
        pushToast('Select a document before inserting time metadata.', 'alert');
        return false;
    }

    const snippet = getDocumentMagicSnippet(DOCUMENT_METADATA_MAGIC_SNIPPET_ID);

    if (snippet && hasDocumentMagicSnippet(state.documents.draftContent, snippet)) {
        pushToast('Magic Snippet already inserted.');
        return false;
    }

    const latestActivityLogTimestamp = await getLatestActivityLogTimestamp(state.documents.selected?.updatedAt ?? null);
    const databaseCreatedAt = await getDatabaseCreatedAt(state.connections.active?.createdAt ?? state.documents.selected?.createdAt ?? null);
    const result = insertDocumentMagicSnippet(
        state.documents.draftContent,
        DOCUMENT_METADATA_MAGIC_SNIPPET_ID,
        {
            document: state.documents.selected,
            databaseCreatedAt,
            latestActivityLogTimestamp,
        },
        insertionRange,
    );

    if (result.alreadyInserted) {
        pushToast('Magic Snippet already inserted.');
        return false;
    }

    if (!result.inserted || result.content === state.documents.draftContent) {
        return false;
    }

    state.documents.draftContent = result.content;
    state.documents.dirty = true;
    state.documents.saveError = null;
    emitChange();
    pushToast('Time metadata inserted.', 'success');
    return true;
}

export async function insertCurrentDocumentSavedQueries(insertionRange = null) {
    if (!state.documents.selectedId) {
        pushToast('Select a document before inserting saved queries.', 'alert');
        return false;
    }

    try {
        const response = await api.getQueryHistory({
            tab: 'saved',
            onlySaved: true,
            limit: 100,
        });
        const savedQueriesMarkdown = buildSavedQueriesMarkdown(response.data?.items ?? []);

        if (!savedQueriesMarkdown) {
            pushToast('No saved queries are available for this database.', 'alert');
            return false;
        }

        const inserted = insertMarkdownIntoCurrentDocumentDraft(savedQueriesMarkdown, insertionRange);

        if (inserted) {
            pushToast('Saved queries inserted.', 'success');
        }

        return inserted;
    } catch (error) {
        pushToast(normalizeError(error).message || 'Saved queries could not be inserted.', 'alert');
        return false;
    }
}

export function submitDocumentInsertNote() {
    const modal = state.modal;

    if (!canSubmitDocumentInsertModal(modal, 'document-insert-note')) {
        return false;
    }

    const query = getSelectedDocumentInsertQuery(modal);
    const note = String(query?.notes ?? '').trim();

    if (!query || !note) {
        setDocumentInsertModalError('Select a saved query with notes before inserting.');
        return false;
    }

    startModalSubmission();
    const inserted = insertMarkdownIntoCurrentDocumentDraft(note, modal.insertionRange);

    closeModalInternal();
    if (inserted) {
        pushToast(`Inserted note from "${getDocumentInsertQueryTitle(query)}".`, 'success');
    }
    return inserted;
}

export function openCreateDocumentFolderModal() {
    state.modal = {
        kind: 'create-document-folder',
        name: '',
        error: null,
        submitting: false,
    };
    emitChange();
}

export async function submitCreateDocumentFolder(name) {
    const folderName = String(name ?? '').trim();

    if (!folderName) {
        withModalError(new Error('Folder name is required.'));
        return null;
    }

    startModalSubmission();

    try {
        const response = await api.createDocumentFolder({ name: folderName });
        const folder = response.data ?? null;

        state.documents.folders = response.metadata?.folders ?? (
            folder ? [...state.documents.folders.filter(candidate => candidate.id !== folder.id), folder] : state.documents.folders
        );
        state.documents.folders.sort((left, right) =>
            String(left.name ?? '').localeCompare(String(right.name ?? ''), undefined, { sensitivity: 'base' }) ||
            String(left.id).localeCompare(String(right.id)),
        );
        closeModalInternal();

        if (folder) {
            pushToast(`Folder "${folder.name}" created.`, 'success');
        }

        return folder;
    } catch (error) {
        withModalError(error);
        return null;
    }
}

export async function moveCurrentDocumentToFolder(folderId = null) {
    const documentId = state.documents.selectedId;

    if (!documentId) {
        pushToast('Select a document before moving it.', 'alert');
        return null;
    }

    const normalizedFolderId = String(folderId ?? '').trim() || null;
    const currentFolderId = state.documents.selected?.folderId ?? null;

    if (String(currentFolderId ?? '') === String(normalizedFolderId ?? '')) {
        return state.documents.selected;
    }

    state.documents.saving = true;
    state.documents.saveError = null;
    emitChange();

    try {
        const response = await api.updateDocument(documentId, {
            folderId: normalizedFolderId,
        });
        const document = response.data ?? null;

        if (document) {
            upsertDocumentSummary(document);
            if (String(state.documents.selectedId ?? '') === String(documentId)) {
                if (state.documents.dirty) {
                    state.documents.selected = {
                        ...state.documents.selected,
                        folderId: document.folderId ?? null,
                        updatedAt: document.updatedAt,
                    };
                } else {
                    applyCurrentDocument(document);
                }
            }
        }

        const folder = normalizedFolderId
            ? state.documents.folders.find(candidate => String(candidate.id) === String(normalizedFolderId))
            : null;
        pushToast(`Document moved to ${folder ? `"${folder.name}"` : 'No Folder'}.`, 'success');
        return document;
    } catch (error) {
        state.documents.saveError = normalizeError(error);
        pushToast(state.documents.saveError.message || 'Document could not be moved.', 'alert');
        return null;
    } finally {
        state.documents.saving = false;
        emitChange();
    }
}

export async function createDocument(options = {}) {
    if (state.documents.changing || state.documents.creating || state.documents.deleting) return null;
    if (hasPendingDocumentChanges() && !await flushDocumentChanges()) return null;
    state.documents.creating = true;
    state.documents.saving = true;
    state.documents.saveError = null;
    emitChange();

    try {
        const response = await api.createDocument({
            title: options.title,
            filename: options.filename,
            content: options.content,
            folderId: options.folderId,
        });
        const document = response.data ?? null;

        if (document) {
            upsertDocumentSummary(document);
            applyCurrentDocument(document);
        }

        if (options.toast !== false) {
            pushToast(`Document "${document?.filename ?? 'Untitled.md'}" created.`, 'success');
        }

        return document;
    } catch (error) {
        state.documents.saveError = normalizeError(error);
        if (options.toast !== false) {
            pushToast(state.documents.saveError.message || 'Document could not be created.', 'alert');
        }
        return null;
    } finally {
        state.documents.creating = false;
        state.documents.saving = false;
        emitChange();
    }
}

async function writeDocumentDraft(options) {
    const { selectedId, selected, draftFilename, draftContent } = state.documents;
    const databaseKey = getConnectionIdentity(state.connections.active);
    const version = documentsLoadVersion;
    const isCurrent = () => version === documentsLoadVersion && selectedId === state.documents.selectedId &&
        databaseKey === getConnectionIdentity(state.connections.active);

    try {
        let content = draftContent;
        if (DOCUMENT_METADATA_MAGIC_SNIPPET_PATTERN.test(draftContent)) {
            const context = await hydrateDocumentMetadataMagicSnippetContext({
                document: selected,
                databaseCreatedAt: state.connections.active?.createdAt ?? selected?.createdAt,
            });
            if (!isCurrent()) return null;
            content = updateDocumentMagicSnippets(draftContent, context);
        }
        const response = await api.updateDocument(selectedId, {
            filename: draftFilename,
            content,
        });
        if (!isCurrent()) return null;
        const document = response.data;
        if (document?.id !== selectedId || typeof document.filename !== 'string' || typeof document.content !== 'string' ||
            (response.metadata?.databaseKey && response.metadata.databaseKey !== databaseKey)) {
            throw new Error('The server did not confirm the save for this document.');
        }

        // Discard must restore the latest confirmed version, even if typing continued during the request.
        upsertDocumentSummary(document);
        state.documents.selected = document;
        if (state.documents.draftFilename === draftFilename && state.documents.draftContent === draftContent) {
            applyCurrentDocument(document);
            if (options.toast !== false) pushToast(`Document "${document.filename}" saved.`, 'success');
        }
        return document;
    } catch (error) {
        if (!isCurrent()) return null;
        state.documents.saveError = { ...normalizeError(error), draft: true };
        if (options.toast !== false) {
            pushToast(state.documents.saveError.message || 'Document could not be saved.', 'alert');
        }
        return null;
    }
}

export async function saveCurrentDocument(options = {}) {
    if (!state.documents.selectedId || state.documents.deleting || state.documents.creating) return null;
    if (documentSave) {
        const saved = await documentSave;
        if (!saved || !state.documents.dirty) return saved;
        return saveCurrentDocument(options);
    }
    state.documents.saving = true;
    state.documents.saveError = null;
    documentSave = writeDocumentDraft(options).finally(() => {
        documentSave = null;
        state.documents.saving = false;
        emitChange();
    });
    return documentSave;
}

export function hasPendingDocumentChanges() {
    return state.route.name === 'documents' && Boolean(state.documents.dirty || documentSave);
}

export function resolveDocumentSaveError(choice) {
    // A background autosave failure offers the same recovery in the editor.
    if (choice === 'discard' && !state.modal && !documentSave && state.documents.saveError?.draft &&
        state.documents.dirty && !state.documents.changing) {
        applyCurrentDocument(state.documents.selected);
        emitChange();
        return;
    }
    if (state.modal?.kind !== 'document-save-error' || state.modal.submitting || !finishDocumentSaveError) return;
    finishDocumentSaveError(choice);
    finishDocumentSaveError = null;
    if (choice === 'retry') startModalSubmission();
}

// Suspend the initiating operation, not just its UI. No create or connection request
// may reach the server until the current document has been saved or explicitly discarded.
async function flushDocumentChanges() {
    if (state.documents.changing) return false;
    state.documents.changing = true;
    const previousModal = state.modal;
    const documentId = state.documents.selectedId;
    const databaseKey = getConnectionIdentity(state.connections.active);
    const isCurrent = () => documentId === state.documents.selectedId &&
        databaseKey === getConnectionIdentity(state.connections.active);
    emitChange();
    try {
        while (hasPendingDocumentChanges()) {
            const saved = await (documentSave ?? saveCurrentDocument({ toast: false }));
            if (!isCurrent()) return false;
            if (saved) continue;
            const choice = await new Promise(resolve => {
                finishDocumentSaveError = resolve;
                openModal('document-save-error', {
                    filename: state.documents.draftFilename || state.documents.selected?.filename,
                    error: state.documents.saveError,
                });
            });
            if (!isCurrent()) return false;
            if (choice === 'discard') {
                applyCurrentDocument(state.documents.selected);
                break;
            }
            if (choice !== 'retry') return false;
        }
        return true;
    } finally {
        state.documents.changing = false;
        if (state.modal?.kind === 'document-save-error') {
            state.modal = previousModal;
            if (previousModal) previousModal.submitting = false;
        }
        emitChange();
    }
}

export function prepareDocumentNavigation() {
    if (initializing || state.route.name !== 'documents') return null;
    if (state.documents.creating || state.documents.deleting || state.connections.loading) return Promise.resolve(false);
    if (!hasPendingDocumentChanges()) return null;
    documentNavigation ??= flushDocumentChanges().finally(() => { documentNavigation = null; });
    return documentNavigation;
}

export async function deleteCurrentDocument(options = {}) {
    const documentId = options.documentId ?? state.documents.selectedId;
    const reportErrorToModal = Boolean(options.reportErrorToModal);

    if (!documentId) {
        return { deleted: false, nextDocumentId: null };
    }

    const deletedIndex = state.documents.items.findIndex(item => item.id === documentId);
    const isSelectedDocument = String(state.documents.selectedId ?? '') === String(documentId);

    state.documents.deleting = true;
    state.documents.saveError = null;
    emitChange();

    try {
        await api.deleteDocument(documentId);
        state.documents.items = state.documents.items.filter(item => item.id !== documentId);
        const nextDocument =
            state.documents.items[Math.max(0, Math.min(deletedIndex, state.documents.items.length - 1))] ?? null;
        if (isSelectedDocument) {
            applyCurrentDocument(null);
        }
        pushToast('Document deleted.', 'success');
        return { deleted: true, nextDocumentId: nextDocument?.id ?? null };
    } catch (error) {
        state.documents.saveError = normalizeError(error);
        if (reportErrorToModal) {
            withModalError(error);
        } else {
            pushToast(state.documents.saveError.message || 'Document could not be deleted.', 'alert');
        }
        return { deleted: false, nextDocumentId: null };
    } finally {
        state.documents.deleting = false;
        emitChange();
    }
}

export function toggleCurrentDocumentTodo(lineIndex) {
    if (!state.documents.selectedId) {
        return false;
    }

    const nextContent = toggleMarkdownTodoLine(state.documents.draftContent, lineIndex);

    if (nextContent === state.documents.draftContent) {
        return false;
    }

    state.documents.draftContent = nextContent;
    state.documents.dirty = true;
    state.documents.saveError = null;
    emitChange();

    return true;
}

export async function createDocumentFromMarkdownExport({ filename, content, title } = {}) {
    return createDocument({
        title,
        filename,
        content,
        toast: false,
    });
}

export async function submitDeleteDocumentConfirmation() {
    const modal = state.modal;

    if (modal?.kind !== 'delete-document') {
        return { deleted: false, nextDocumentId: null };
    }

    startModalSubmission();
    const result = await deleteCurrentDocument({
        documentId: modal.documentId,
        reportErrorToModal: true,
    });

    if (result.deleted) {
        closeModalInternal();
    }

    return result;
}

function normalizeConnectionTagDrafts(tags = []) {
    const draftsByKey = new Map();

    for (const tag of tags) {
        const name = normalizeConnectionTagName(tag?.name ?? tag);

        if (!name) {
            continue;
        }

        const key = normalizeConnectionTagKey(name);

        if (!draftsByKey.has(key)) {
            draftsByKey.set(key, {
                id: tag?.id ?? null,
                name,
            });
        }
    }

    return [...draftsByKey.values()];
}

function findKnownConnectionTagByName(name) {
    const key = normalizeConnectionTagKey(name);

    return state.connections.tags.find(tag => normalizeConnectionTagKey(tag.name) === key) ?? null;
}

export function setConnectionSearchQuery(query) {
    const nextQuery = String(query ?? '');

    if (state.connections.searchQuery === nextQuery) {
        return;
    }

    state.connections.searchQuery = nextQuery;
    emitChange();
}

export function toggleConnectionTagFilter(tagId, selected) {
    const normalizedTagId = String(tagId ?? '').trim();

    if (!normalizedTagId) {
        return;
    }

    const currentIds = new Set(state.connections.selectedTagIds.map(id => String(id)));

    if (selected) {
        currentIds.add(normalizedTagId);
    } else {
        currentIds.delete(normalizedTagId);
    }

    const nextTagIds = [...currentIds];

    if (JSON.stringify(nextTagIds) === JSON.stringify(state.connections.selectedTagIds)) {
        return;
    }

    state.connections.selectedTagIds = nextTagIds;
    emitChange();
}

export function clearConnectionTagFilters() {
    if (!state.connections.selectedTagIds.length) {
        return;
    }

    state.connections.selectedTagIds = [];
    emitChange();
}

export function updateEditConnectionTagQuery(query) {
    if (state.modal?.kind !== 'edit-connection') {
        return;
    }

    state.modal.tagQuery = String(query ?? '');
    state.modal.tagError = null;
    emitChange();
}

export function addEditConnectionTag(tagName) {
    if (state.modal?.kind !== 'edit-connection') {
        return;
    }

    const name = normalizeConnectionTagName(tagName);

    if (!name) {
        state.modal.tagError = 'Tag names must be 1-40 characters.';
        emitChange();
        return;
    }

    const currentTags = normalizeConnectionTagDrafts(state.modal.assignedTags);
    const key = normalizeConnectionTagKey(name);

    if (currentTags.some(tag => normalizeConnectionTagKey(tag.name) === key)) {
        state.modal.tagQuery = '';
        state.modal.tagError = null;
        emitChange();
        return;
    }

    const knownTag = findKnownConnectionTagByName(name);
    state.modal.assignedTags = [
        ...currentTags,
        knownTag ? { id: knownTag.id, name: knownTag.name } : { id: null, name },
    ];
    state.modal.tagQuery = '';
    state.modal.tagError = null;
    emitChange();
}

export function removeEditConnectionTag(tagName) {
    if (state.modal?.kind !== 'edit-connection') {
        return;
    }

    const key = normalizeConnectionTagKey(tagName);
    state.modal.assignedTags = normalizeConnectionTagDrafts(state.modal.assignedTags).filter(
        tag => normalizeConnectionTagKey(tag.name) !== key,
    );
    state.modal.tagError = null;
    emitChange();
}

export function openEditConnectionModal(id) {
    const connection = state.connections.recent.find(entry => entry.id === id);

    if (!connection) {
        pushToast('Connection could not be loaded for editing.', 'alert');
        return;
    }

    state.modal = {
        kind: 'edit-connection',
        connectionId: connection.id,
        connection,
        assignedTags: normalizeConnectionTagDrafts(connection.tags),
        tagQuery: '',
        tagError: null,
        error: null,
        submitting: false,
    };
    emitChange();
}

export function openDeleteDataRowModal(rowIndex) {
    const selection = selectedRowForUpdate('data');
    const index = String(rowIndex ?? '').trim() ? Number(rowIndex) : null;
    if (!selection?.identity || selection.rowIndex !== index) {
        pushToast('The selected row could not be loaded.', 'alert');
        return;
    }
    const row = getSelectedDataBrowserRow();
    const rowPreview = buildDeleteRowPreview(
        (state.dataBrowser.table?.columnMeta ?? [])
            .filter(column => column.visible)
            .map(column => ({
                label: column.name,
                value: row?.[column.name],
            })),
    );

    state.modal = {
        kind: 'delete-row',
        target: 'data',
        ...selection,
        connectionId: state.connections.active.id,
        version: routeLoadVersion,
        rowLabel: index === null ? 'targeted row' : `row ${index + 1}`,
        rowPreview: rowPreview.length ? rowPreview : buildFallbackDeleteRowPreview(row),
        error: null,
        submitting: false,
    };
    emitChange();
}

export function openDeleteEditorRowModal(rowIndex) {
    const numericIndex = Number(rowIndex);
    const tableName = state.editor.result?.editing?.tableName ?? null;
    const row = state.editor.result?.rows?.[numericIndex];
    const columns = state.editor.result?.editing?.columns ?? [];
    const rowPreview = buildDeleteRowPreview(
        columns
            .filter(column => column.visible !== false)
            .map(column => ({
                label: column.sourceColumn || column.resultName,
                value: row[column.resultName],
            })),
    );

    if (!tableName || !row?.__identity || !canEditQueryResult()) {
        pushToast('The selected query result row could not be loaded.', 'alert');
        return;
    }

    state.modal = {
        kind: 'delete-row',
        target: 'editor',
        rowIndex: numericIndex,
        tableName,
        rowLabel: `query row ${numericIndex + 1}`,
        rowPreview: rowPreview.length ? rowPreview : buildFallbackDeleteRowPreview(row),
        error: null,
        submitting: false,
    };
    emitChange();
}

export function openCreateQueryChartModal() {
    const draft = buildQueryChartDraft('create');

    if (!state.charts.detail?.item || !state.charts.result) {
        pushToast('The selected query has no chartable result set yet.', 'alert');
        return;
    }

    if (!draft) {
        pushToast('The chart editor could not be opened for this query.', 'alert');
        return;
    }

    state.modal = {
        kind: 'chart-editor',
        error: null,
        submitting: false,
        draft,
    };
    emitChange();
}

export function openEditQueryChartModal(chartId) {
    if (!state.charts.result) {
        pushToast('Reload the query result before editing this chart.', 'alert');
        return;
    }

    const chart = state.charts.detail?.charts?.find(entry => entry.id === Number(chartId)) ?? null;
    const draft = chart ? buildQueryChartDraft('edit', chart) : null;

    if (!chart || !draft) {
        pushToast('The selected chart could not be loaded.', 'alert');
        return;
    }

    state.modal = {
        kind: 'chart-editor',
        error: null,
        submitting: false,
        draft,
    };
    emitChange();
}

function chartDeletionTarget(modal) {
    switch (modal.kind) {
        case 'delete-chart': return api.chartDeletion(modal.chartId);
        case 'delete-query-history': return api.queryHistoryDeletion(modal.historyId);
        case 'clear-query-history': return api.recentHistoryDeletion;
    }
}

async function loadChartDeletionImpact(modal, change = null) {
    modal.impact = null;
    modal.error = null;
    modal.submitting = false;
    emitChange();

    try {
        const { data, metadata } = await chartDeletionTarget(modal).preview();
        if (state.modal !== modal) return;
        if (!modal.databaseKey || metadata?.databaseKey !== modal.databaseKey ||
            state.connections.active?.id !== modal.databaseKey) {
            throw new Error('The active database changed. Reload the page before deleting.');
        }
        modal.impact = data;
        modal.error = normalizeError(change);
        emitChange();
    } catch (error) {
        if (state.modal === modal) withModalError(error);
    }
}

function openChartDeletionModal(options) {
    state.modal = { ...options, databaseKey: state.connections.active?.id };
    return loadChartDeletionImpact(state.modal);
}

export function openDeleteQueryChartModal(chartId) {
    const chart = state.charts.detail?.charts?.find(entry => entry.id === Number(chartId)) ?? null;

    if (!chart) {
        pushToast('The selected chart could not be loaded.', 'alert');
        return;
    }

    return openChartDeletionModal({
        kind: 'delete-chart',
        chartId: chart.id,
        chartName: chart.name,
    });
}

export function openDeleteQueryHistoryModal(historyId) {
    const queryItem = resolveQueryHistoryItem(historyId);

    if (!queryItem) {
        pushToast('The selected query could not be loaded.', 'alert');
        return;
    }

    return openChartDeletionModal({
        kind: 'delete-query-history',
        historyId: queryItem.id,
        queryTitle: queryItem.displayTitle,
    });
}

export function openClearQueryHistoryModal() {
    if (!state.connections.active?.id) {
        pushToast('Select a database before clearing query history.', 'alert');
        return;
    }

    return openChartDeletionModal({
        kind: 'clear-query-history',
        databaseLabel: state.connections.active.label || state.connections.active.name || state.connections.active.id,
    });
}

export function openDeleteDocumentModal() {
    const documentId = state.documents.selectedId;
    const document = state.documents.selected;

    if (!documentId || !document) {
        pushToast('The selected document could not be loaded.', 'alert');
        return;
    }

    state.modal = {
        kind: 'delete-document',
        documentId,
        filename: document.filename,
        contentLength: document.contentLength ?? String(document.content ?? '').length,
        error: null,
        submitting: false,
    };
    emitChange();
}

export function closeModal() {
    if (state.modal?.kind === 'row-update-preview' && state.modal.submitting) return;
    closeModalInternal();
}

function selectedRowForUpdate(target) {
    if (!state.connections.active || state.connections.active.readOnly) return null;
    if (target === 'editor') {
        const { result, selectedRowIndex, deleting } = state.editor;
        if (state.route.name !== 'editorResults' || !canEditQueryResult() || deleting || selectedRowIndex === null) return null;
        return {
            tableName: result.editing.tableName,
            rowIndex: selectedRowIndex,
            identity: result.rows[selectedRowIndex]?.__identity,
        };
    }

    const browser = state.dataBrowser;
    const newSheetRow = browser.mode === 'sheets' && browser.selectedRowIndex === null &&
        areRowIdentitiesEqual(sheetRowActions(state).identity, browser.selectedRow?.__identity);
    if (state.route.name !== 'data' || (browser.mode !== 'browse' && !newSheetRow) ||
        browser.deleting || browser.loading || browser.tableLoading ||
        !browser.table || browser.table.isShadow || browser.table.notSafelyUpdatable) return null;
    return {
        tableName: browser.selectedTable,
        rowIndex: browser.selectedRowIndex,
        identity: getSelectedDataBrowserRow()?.__identity,
    };
}

function isCurrentRowReview(modal) {
    const selection = selectedRowForUpdate(modal.target);
    // Compare the original identity object as well as the index. Reloading a result
    // invalidates its review even when the new row has the same primary key.
    return selection !== null && state.modal === modal && modal.version === routeLoadVersion &&
        modal.connectionId === state.connections.active.id && selection.tableName === modal.tableName &&
        selection.rowIndex === modal.rowIndex && selection.identity === modal.identity;
}

async function openRowUpdatePreview(target, rowIndex, values, identity = null) {
    if (state.modal) return null;
    const selection = selectedRowForUpdate(target);
    const index = String(rowIndex ?? '').trim() ? Number(rowIndex) : null;
    if (!selection?.tableName || !selection.identity || selection.rowIndex !== index ||
        ((index === null || identity) && !areRowIdentitiesEqual(selection.identity, identity))) {
        pushToast('Select an editable row before reviewing changes.', 'alert');
        return null;
    }

    // Only the modal changes while reviewing. Rebuilding the drawer would reset its inputs.
    const modal = {
        kind: 'row-update-preview',
        target,
        ...selection,
        connectionId: state.connections.active.id,
        version: routeLoadVersion,
        values: clone(values),
        preview: null,
        loading: true,
        error: null,
        submitting: false,
    };
    state.modal = modal;
    emitChange();

    try {
        const response = await api.previewDataTableRowUpdate(modal.tableName, {
            connectionId: modal.connectionId,
            identity: modal.identity,
            values: modal.values,
        });
        modal.preview = response.data;
    } catch (error) {
        modal.error = normalizeError(error);
    }

    if (!isCurrentRowReview(modal)) {
        if (state.modal === modal) closeModalInternal();
        return null;
    }
    modal.loading = false;
    emitChange();
    return modal.preview;
}

export function openDataRowUpdatePreview(rowIndex, values, identity = null) {
    return openRowUpdatePreview('data', rowIndex, values, identity);
}

export function openEditorRowUpdatePreview(rowIndex, values) {
    return openRowUpdatePreview('editor', rowIndex, values);
}

export function toggleChartsSqlPanel() {
    state.charts.queryVisible = !state.charts.queryVisible;
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsQueryVisible, state.charts.queryVisible);
    emitChange();
}

export function toggleChartsResultsPanel() {
    state.charts.resultsVisible = !state.charts.resultsVisible;
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsResultsVisible, state.charts.resultsVisible);
    emitChange();
}

export function setChartsHistoryPanelVisibility(visible) {
    const nextValue = typeof visible === 'boolean' ? visible : !Boolean(state.charts.historyPanelVisible);

    if (state.charts.historyPanelVisible === nextValue) {
        return;
    }

    state.charts.historyPanelVisible = nextValue;
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.chartsHistoryVisible, nextValue);
    emitChange();
}

export function setChartsDetailPanelVisibility(visible) {
    const nextValue = typeof visible === 'boolean' ? visible : !Boolean(state.charts.detailPanelVisible);

    if (state.charts.detailPanelVisible === nextValue) {
        return;
    }

    state.charts.detailPanelVisible = nextValue;
    emitChange();
}

export function setChartsHeightPreset(preset) {
    const nextPreset = normalizeChartsHeightPreset(preset);

    if (state.charts.chartHeightPreset === nextPreset) {
        return;
    }

    state.charts.chartHeightPreset = nextPreset;
    storeChartsHeightPreset(nextPreset);
    emitChange();
}

export function setChartsHistoryTab(tab) {
    const nextTab = normalizeChartsHistoryTab(
        String(tab ?? '')
            .trim()
            .toLowerCase(),
    );

    if (state.charts.historyTab === nextTab) {
        return;
    }

    state.charts.historyTab = nextTab;
    storeChartsHistoryTab(nextTab);
    emitChange();
}

export function setChartsHistorySearchInput(query) {
    const nextQuery = String(query ?? '');

    if (state.charts.historySearchInput === nextQuery && state.charts.historySearch === nextQuery.trim()) {
        return;
    }

    state.charts.historySearchInput = nextQuery;
    state.charts.historySearch = nextQuery.trim();
    emitChange();
}

export function updateCurrentQueryChartDraftField(field, value) {
    if (state.modal?.kind !== 'chart-editor' || !state.modal.draft) {
        return;
    }

    state.modal.error = null;

    if (field === 'name') {
        state.modal.draft.name = String(value ?? '');
        state.modal.draft.nameTouched = true;
        emitChange();
        return;
    }

    if (field === 'chartType') {
        const nextType = String(value ?? '')
            .trim()
            .toLowerCase();
        const analysis = getChartsResultAnalysis();

        state.modal.draft.chartType = nextType;
        state.modal.draft.config = buildSuggestedChartConfig(nextType, analysis);

        if (!state.modal.draft.nameTouched) {
            const existingCharts = state.charts.detail?.charts ?? [];
            state.modal.draft.name = resolveUniqueQueryChartName(
                buildDefaultQueryChartName(nextType, state.charts.detail?.item?.displayTitle),
                existingCharts,
                state.modal.draft.chartId,
            );
        }

        emitChange();
        return;
    }

    if (field === 'tableVisible') {
        state.modal.draft.tableVisible = Boolean(value);
        emitChange();
    }
}

export function updateCurrentQueryChartDraftConfigField(field, value) {
    if (state.modal?.kind !== 'chart-editor' || !state.modal.draft) {
        return;
    }

    state.modal.error = null;
    state.modal.draft.config = {
        ...state.modal.draft.config,
        [field]: value,
    };
    emitChange();
}

export function dismissToast(id) {
    const nextToasts = state.toasts.filter(toast => toast.id !== id);

    if (nextToasts.length === state.toasts.length) {
        return;
    }

    state.toasts = nextToasts;
    emitChange();
}

function createDatabaseDiscoveryModal() {
    return {
        kind: 'database-discovery',
        error: null,
        submitting: false,
        locationsLoading: true,
        locations: [],
        selectedLocationKeys: [],
        customDirectories: [],
        showAlreadyConnected: false,
        sessionId: null,
        scanStatus: 'idle',
        progress: {
            scannedDirectories: 0,
            scannedFiles: 0,
            discoveredCount: 0,
            alreadyConnectedCount: 0,
            inaccessibleCount: 0,
            currentPath: '',
        },
        results: [],
        selectedIds: [],
        selectedResultId: null,
        previewLoading: false,
        search: '',
        sourceDirectory: 'all',
        writableOnly: false,
        walOnly: false,
        recentOnly: false,
        minSizeMb: '',
        maxSizeMb: '',
        sortBy: 'modifiedAt',
        sortDirection: 'desc',
        confirmingImport: false,
    };
}

function syncDatabaseDiscoverySession(payload) {
    if (state.modal?.kind !== 'database-discovery' || state.modal.sessionId !== payload?.id) {
        return false;
    }

    state.modal.scanStatus = payload.status;
    state.modal.progress = payload.progress ?? state.modal.progress;
    state.modal.results = payload.results ?? [];
    state.modal.selectedIds = state.modal.selectedIds.filter(id =>
        state.modal.results.some(item => item.id === id && !item.isAlreadyConnected)
    );
    return true;
}

function scheduleDatabaseDiscoveryPoll(sessionId) {
    if (databaseDiscoveryPollTimer) {
        window.clearTimeout(databaseDiscoveryPollTimer);
    }
    databaseDiscoveryPollTimer = window.setTimeout(async () => {
        try {
            const response = await api.getDatabaseDiscoveryScan(sessionId);
            if (!syncDatabaseDiscoverySession(response.data)) {
                return;
            }
            emitChange();
            if (response.data.status === 'running') {
                scheduleDatabaseDiscoveryPoll(sessionId);
            } else {
                databaseDiscoveryPollTimer = null;
            }
        } catch (error) {
            if (state.modal?.kind === 'database-discovery' && state.modal.sessionId === sessionId) {
                state.modal.error = normalizeError(error);
                state.modal.scanStatus = 'failed';
                emitChange();
            }
        }
    }, 300);
}

export async function openDatabaseDiscoveryModal() {
    state.modal = createDatabaseDiscoveryModal();
    emitChange();

    try {
        const response = await api.getDatabaseDiscoveryLocations();
        if (state.modal?.kind !== 'database-discovery') {
            return;
        }
        state.modal.locations = response.data ?? [];
        state.modal.selectedLocationKeys = state.modal.locations
            .filter(location => !location.optional)
            .map(location => location.key);
        state.modal.locationsLoading = false;
        emitChange();
    } catch (error) {
        if (state.modal?.kind === 'database-discovery') {
            state.modal.locationsLoading = false;
            state.modal.error = normalizeError(error);
            emitChange();
        }
    }
}

export async function startDatabaseDiscoveryScan() {
    const modal = state.modal;
    if (modal?.kind !== 'database-discovery' || modal.submitting) {
        return false;
    }

    modal.submitting = true;
    modal.error = null;
    modal.results = [];
    modal.selectedIds = [];
    modal.selectedResultId = null;
    modal.confirmingImport = false;
    emitChange();

    try {
        const response = await api.startDatabaseDiscovery({
            locationKeys: modal.selectedLocationKeys,
            customDirectories: modal.customDirectories,
            showAlreadyConnected: modal.showAlreadyConnected,
        });
        if (state.modal !== modal) {
            return false;
        }
        modal.sessionId = response.data.id;
        modal.scanStatus = response.data.status;
        modal.progress = response.data.progress;
        modal.results = response.data.results ?? [];
        scheduleDatabaseDiscoveryPoll(modal.sessionId);
        return true;
    } catch (error) {
        modal.error = normalizeError(error);
        modal.scanStatus = 'failed';
        return false;
    } finally {
        modal.submitting = false;
        emitChange();
    }
}

export async function cancelDatabaseDiscoveryScan() {
    const modal = state.modal;
    if (modal?.kind !== 'database-discovery' || !modal.sessionId || modal.scanStatus !== 'running') {
        return false;
    }
    try {
        const response = await api.cancelDatabaseDiscoveryScan(modal.sessionId);
        syncDatabaseDiscoverySession(response.data);
        if (databaseDiscoveryPollTimer) {
            window.clearTimeout(databaseDiscoveryPollTimer);
            databaseDiscoveryPollTimer = null;
        }
        emitChange();
        return true;
    } catch (error) {
        modal.error = normalizeError(error);
        emitChange();
        return false;
    }
}

export function updateDatabaseDiscoveryField(field, value) {
    const modal = state.modal;
    if (modal?.kind !== 'database-discovery') {
        return;
    }

    if (field === 'location') {
        const key = String(value?.key ?? '');
        const selected = Boolean(value?.selected);
        modal.selectedLocationKeys = selected
            ? [...new Set([...modal.selectedLocationKeys, key])]
            : modal.selectedLocationKeys.filter(item => item !== key);
    } else if (['showAlreadyConnected', 'writableOnly', 'walOnly', 'recentOnly'].includes(field)) {
        modal[field] = Boolean(value);
    } else if (['search', 'sourceDirectory', 'minSizeMb', 'maxSizeMb', 'sortBy', 'sortDirection'].includes(field)) {
        modal[field] = String(value ?? '');
    }
    emitChange();
}

export async function addDatabaseDiscoveryDirectory() {
    const modal = state.modal;
    if (modal?.kind !== 'database-discovery') {
        return null;
    }
    try {
        const response = await api.chooseDiscoveryDirectory();
        const selectedPath = response.data?.path ?? null;
        if (selectedPath && state.modal === modal && !modal.customDirectories.includes(selectedPath)) {
            modal.customDirectories.push(selectedPath);
            emitChange();
        }
        return selectedPath;
    } catch (error) {
        modal.error = normalizeError(error);
        emitChange();
        return null;
    }
}

export function removeDatabaseDiscoveryDirectory(directoryPath) {
    if (state.modal?.kind !== 'database-discovery') {
        return;
    }
    state.modal.customDirectories = state.modal.customDirectories.filter(item => item !== directoryPath);
    emitChange();
}

export function getFilteredDatabaseDiscoveryResults(snapshot = state) {
    const modal = snapshot.modal?.kind === 'database-discovery' ? snapshot.modal : null;
    if (!modal) {
        return [];
    }
    const search = String(modal.search ?? '').trim().toLocaleLowerCase('en-US');
    const minBytes = Number(modal.minSizeMb) > 0 ? Number(modal.minSizeMb) * 1024 * 1024 : 0;
    const maxBytes = Number(modal.maxSizeMb) > 0 ? Number(modal.maxSizeMb) * 1024 * 1024 : Infinity;
    const recentCutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const sortDirection = modal.sortDirection === 'asc' ? 1 : -1;

    return [...(modal.results ?? [])]
        .filter(item => {
            const haystack = `${item.name} ${item.applicationName ?? ''} ${item.path}`.toLocaleLowerCase('en-US');
            return (!search || haystack.includes(search))
                && (modal.sourceDirectory === 'all' || item.sourceDirectory === modal.sourceDirectory)
                && (!modal.writableOnly || item.isWritable)
                && (!modal.walOnly || item.hasWal)
                && (!modal.recentOnly || new Date(item.modifiedAt).getTime() >= recentCutoff)
                && item.sizeBytes >= minBytes
                && item.sizeBytes <= maxBytes;
        })
        .sort((left, right) => {
            const field = modal.sortBy || 'modifiedAt';
            const leftValue = field === 'applicationName' ? left.applicationName ?? '' : left[field] ?? '';
            const rightValue = field === 'applicationName' ? right.applicationName ?? '' : right[field] ?? '';
            return String(leftValue).localeCompare(String(rightValue), undefined, { numeric: true, sensitivity: 'base' }) * sortDirection;
        });
}

export function toggleDiscoveredDatabaseSelection(resultId, selected, options = {}) {
    const modal = state.modal;
    const result = modal?.kind === 'database-discovery'
        ? modal.results.find(item => item.id === resultId)
        : null;
    if (!result || result.isAlreadyConnected) {
        return;
    }
    modal.selectedIds = selected
        ? [...new Set([...modal.selectedIds, resultId])]
        : modal.selectedIds.filter(id => id !== resultId);
    if (options.notify !== false) {
        emitChange();
    }
    return [...modal.selectedIds];
}

export function selectAllDiscoveredDatabases(options = {}) {
    if (state.modal?.kind !== 'database-discovery') {
        return [];
    }
    state.modal.selectedIds = getFilteredDatabaseDiscoveryResults(state)
        .filter(item => !item.isAlreadyConnected)
        .map(item => item.id);
    if (options.notify !== false) {
        emitChange();
    }
    return [...state.modal.selectedIds];
}

export function clearDiscoveredDatabaseSelection(options = {}) {
    if (state.modal?.kind !== 'database-discovery') {
        return [];
    }
    state.modal.selectedIds = [];
    if (options.notify !== false) {
        emitChange();
    }
    return [];
}

export async function previewDiscoveredDatabase(resultId) {
    const modal = state.modal;
    if (modal?.kind !== 'database-discovery' || !modal.sessionId) {
        return null;
    }
    modal.selectedResultId = resultId;
    modal.previewLoading = true;
    emitChange();
    try {
        const response = await api.previewDiscoveredDatabase(modal.sessionId, resultId);
        if (state.modal !== modal || modal.selectedResultId !== resultId) {
            return null;
        }
        modal.results = modal.results.map(item => item.id === resultId ? response.data : item);
        return response.data;
    } catch (error) {
        if (state.modal === modal) {
            modal.error = normalizeError(error);
        }
        return null;
    } finally {
        if (state.modal === modal) {
            modal.previewLoading = false;
            emitChange();
        }
    }
}

export function confirmDiscoveredDatabaseImport(confirm = true) {
    if (state.modal?.kind !== 'database-discovery' || !state.modal.selectedIds.length) {
        return;
    }
    state.modal.confirmingImport = Boolean(confirm);
    emitChange();
}

export async function importSelectedDiscoveredDatabases() {
    const modal = state.modal;
    if (modal?.kind !== 'database-discovery' || !modal.sessionId || !modal.selectedIds.length) {
        return null;
    }
    modal.submitting = true;
    modal.error = null;
    emitChange();
    try {
        const response = await api.importDiscoveredDatabases(modal.sessionId, modal.selectedIds);
        const result = response.data;
        state.connections.highlightedConnectionIds = result.added.map(item => item.id);
        await refreshConnectionsState();
        closeModalInternal();
        pushToast(response.message, result.failed.length ? 'alert' : 'success');
        return result;
    } catch (error) {
        modal.error = normalizeError(error);
        modal.submitting = false;
        emitChange();
        return null;
    }
}

export async function revealDiscoveredDatabase(resultId) {
    const modal = state.modal;
    if (modal?.kind !== 'database-discovery' || !modal.sessionId) {
        return false;
    }
    try {
        const response = await api.revealDiscoveredDatabase(modal.sessionId, resultId);
        pushToast(response.message, 'muted');
        return true;
    } catch (error) {
        modal.error = normalizeError(error);
        emitChange();
        return false;
    }
}

function connectionName(id) {
    const connection = state.connections.recent.find(item => item.id === id);
    return connection?.label || connection?.path || id;
}

// Keep the original operation suspended so only the initiating action can navigate
// or submit its form, and only after the worker confirms the transaction ended.
async function requestConnectionChange(send, targetName, { changesActive = true, operation = 'switch' } = {}) {
    if (finishTransactionSwitch || state.documents.changing || state.documents.creating || state.documents.deleting) return null;
    if (hasPendingDocumentChanges() && !await flushDocumentChanges()) return null;
    if (state.connections.resolvingTransaction) throw new Error('Wait for the transaction to finish before switching.');
    const { active } = state.connections;
    if (!active || !changesActive || !state.connections.transactionId) {
        try {
            return await send();
        } catch (error) {
            // A transaction may have started since the last status update. Only this
            // explicit preflight rejection guarantees the server made no changes.
            if (!active || error.code !== 'TRANSACTION_OPEN' || !error.details?.transactionId ||
                error.details.connectionId !== active.id || active !== state.connections.active || finishTransactionSwitch) throw error;
            updateTransactionStatus(error.details.transactionId);
        }
    }

    const previousModal = state.modal;
    const confirmed = await new Promise(resolve => {
        finishTransactionSwitch = proceed => {
            finishTransactionSwitch = null;
            state.modal = proceed ? previousModal : null;
            emitChange();
            resolve(proceed);
        };
        openModal('transaction-switch', {
            operation, targetName,
            databaseName: active.label || active.path,
            connectionId: active.id,
            transactionId: state.connections.transactionId,
        });
    });
    return confirmed ? send() : null;
}

export async function resolveEditorTransaction(action, switching = false) {
    const connections = state.connections;
    const modal = state.modal?.kind === 'transaction-switch' ? state.modal : null;
    if (!['commit', 'rollback'].includes(action) || connections.resolvingTransaction ||
        state.editor.executing || Boolean(modal) !== switching) return false;
    const connectionId = connections.active?.id;
    const transactionId = connections.transactionId;
    if (modal && (modal.connectionId !== connectionId || modal.transactionId !== transactionId)) {
        finishTransactionSwitch(false);
        pushToast('The transaction changed. Review it in the SQL editor before switching.', 'alert');
        return false;
    }
    if (!connectionId || !transactionId) return false;

    connections.resolvingTransaction = true;
    if (modal) startModalSubmission();
    else emitChange();
    try {
        const response = await api.resolveTransaction(action, connectionId, transactionId);
        if (response.metadata?.transactionId !== null || connectionId !== connections.active?.id) {
            throw new Error('The transaction could not be verified. Check the SQL editor before continuing.');
        }
        updateTransactionStatus(null);
        if (action === 'rollback') clearEditorExecutionState({ keepHistoryDetail: true });
        pushToast(action === 'commit' ? 'Transaction committed.' : 'Transaction rolled back.', 'success');
        if (modal) finishTransactionSwitch(true);
        else await refreshQueryHistoryState();
        return true;
    } catch (error) {
        await refreshTransactionStatus();
        if (modal && error.code !== 'TRANSACTION_CHANGED' && connections.transactionId === transactionId) {
            withModalError(error);
        } else {
            if (modal) finishTransactionSwitch(false);
            pushToast(normalizeError(error).message, 'alert');
        }
        return false;
    } finally {
        connections.resolvingTransaction = false;
        if (connectionId === connections.active?.id) scheduleDatabaseStatusRefresh();
        emitChange();
    }
}

export async function submitOpenConnection(payload) {
    const modal = state.modal;
    if (modal && (modal.kind !== 'open-connection' || modal.submitting)) return null;

    // Submitting replaces the form, including when a transaction prompt intervenes.
    const draft = { ...payload };
    if (modal) modal.draft = draft;
    startModalSubmission();

    try {
        const response = await requestConnectionChange(() => api.openConnection(draft), draft.label || draft.path);
        if (!response) return null;
        if (state.modal === modal) closeModalInternal();
        pushToast(response.message || 'Database connected.', 'success');
        await refreshConnectionsState();
        invalidateDatabaseCaches();
        return response.data;
    } catch (error) {
        if (state.modal === modal) withModalError(error);
        return null;
    }
}

export async function submitCreateConnection(payload) {
    startModalSubmission();

    try {
        const response = await requestConnectionChange(() => api.createConnection(payload), payload.label || payload.path);
        if (!response) return null;
        closeModalInternal();
        pushToast(response.message || 'Database created.', 'success');
        await refreshConnectionsState();
        invalidateDatabaseCaches();
        return response.data;
    } catch (error) {
        withModalError(error);
        return null;
    }
}

export async function chooseOpenDatabasePath() {
    try {
        const response = await api.chooseOpenDatabasePath();
        return response.data?.path ?? null;
    } catch (error) {
        pushToast(normalizeError(error).message || 'Native file dialog could not be opened.', 'alert');
        return null;
    }
}

export async function chooseCreateDatabasePath() {
    try {
        const response = await api.chooseCreateDatabasePath();
        return response.data?.path ?? null;
    } catch (error) {
        pushToast(normalizeError(error).message || 'Native file dialog could not be opened.', 'alert');
        return null;
    }
}

export async function submitImportSql(payload) {
    if (!payload?.skipSafety && !payload?.createNew && !payload?.targetConnectionId && !payload?.targetPath) {
        try {
            const preview = await api.previewImportSql(payload);

            if (preview.data?.requiresSafetyBackup) {
                openBackupSafetyDialog({
                    operation: 'import',
                    importPayload: payload,
                    backupType: 'pre_import',
                    backupName: 'Before import',
                    notes: `SQL import, ${preview.data.statementCount ?? 0} statements, ${preview.data.sizeBytes ?? 0} bytes`,
                    description: 'This SQL dump is large enough to change substantial data. Creating a backup allows you to restore the current state if the import goes wrong.',
                });
                return null;
            }
        } catch (error) {
            withModalError(error);
            return null;
        }
    }

    startModalSubmission();

    try {
        const { skipSafety, ...requestPayload } = payload ?? {};
        const { targetConnectionId, targetPath, createNew } = requestPayload;
        const active = state.connections.active;
        const changesActive = createNew || (targetConnectionId ? targetConnectionId !== active?.id :
            Boolean(targetPath && targetPath !== active?.path));
        const target = targetConnectionId ? connectionName(targetConnectionId) : targetPath;
        const response = await requestConnectionChange(() => api.importSql(requestPayload), target, { changesActive });
        if (!response) return null;
        scheduleDatabaseStatusRefresh();
        closeModalInternal();
        if (response.warnings?.length) {
            pushToast(response.warnings.join(' '), 'alert');
        } else {
            pushToast(response.message || 'SQL dump imported.', 'success');
        }
        await refreshConnectionsState();
        invalidateDatabaseCaches();
        return response.data;
    } catch (error) {
        withModalError(error);
        return null;
    }
}

export async function submitEditConnection(id, payload) {
    startModalSubmission();

    const wasActive = state.connections.active?.id === id;

    try {
        const response = await requestConnectionChange(() => api.updateRecentConnection(id, payload),
            payload.label || payload.path, { changesActive: wasActive });
        if (!response) return null;
        closeModalInternal();
        pushToast(response.message || 'Connection updated.', 'success');
        await refreshConnectionsState();
        invalidateDatabaseCaches();

        if (wasActive && state.route.name !== 'connections') {
            await loadRouteData(state.route);
        }

        return response.data;
    } catch (error) {
        withModalError(error);
        return null;
    }
}

export async function selectConnection(id) {
    // The active card is labelled "Open Overview". Keep its existing session.
    if (state.connections.active?.id === id && state.connections.transactionId) return state.connections.active;
    if (backupDiffController) resetBackupDiff();
    state.connections.loading = true;
    emitChange();

    try {
        const response = await requestConnectionChange(() => api.selectActiveConnection(id), connectionName(id));
        if (!response) return null;
        await refreshConnectionsState();
        invalidateDatabaseCaches();
        pushToast(response.message || 'Active database updated.', 'success');
        return response.data;
    } catch (error) {
        state.connections.error = normalizeError(error);
        emitChange();
        return null;
    } finally {
        state.connections.loading = false;
        emitChange();
    }
}

export async function removeConnection(id) {
    state.connections.loading = true;
    emitChange();

    try {
        const response = await requestConnectionChange(() => api.removeRecentConnection(id), connectionName(id),
            { changesActive: state.connections.active?.id === id, operation: 'remove' });
        if (!response) return null;
        await refreshConnectionsState();
        invalidateDatabaseCaches();
        pushToast(response.message || 'Recent connection removed.', 'muted');
        return response.data;
    } catch (error) {
        state.connections.error = normalizeError(error);
        emitChange();
        return null;
    } finally {
        state.connections.loading = false;
        emitChange();
    }
}

export async function createActiveConnectionBackup() {
    openCreateBackupModal();
    return null;
}

export function openCreateBackupModal(defaults = {}) {
    if (!state.connections.active) {
        pushToast('No active SQLite database selected for backup.', 'alert');
        return;
    }

    state.modal = {
        kind: 'create-backup',
        name: defaults.name ?? '',
        notes: defaults.notes ?? '',
        backupType: defaults.type ?? 'manual',
        error: null,
        submitting: false,
    };
    emitChange();
}

export async function submitCreateBackupConfirmation({ name = '', notes = '', type = 'manual' } = {}) {
    if (state.modal?.kind !== 'create-backup') {
        return null;
    }

    startModalSubmission();
    state.connections.backupLoading = true;
    state.backups.operationLoading = true;

    try {
        const response = await api.createBackup({ name, notes, type });
        state.backups.items = [
            response.data,
            ...state.backups.items.filter(item => item.id !== response.data.id),
        ];
        closeModalInternal();
        pushToast(response.message || 'Backup created.', 'success');
        if (state.route.name === 'backups') {
            await refreshBackupsState();
        }
        return response.data;
    } catch (error) {
        withModalError(error);
        return null;
    } finally {
        state.connections.backupLoading = false;
        state.backups.operationLoading = false;
        emitChange();
    }
}

export function openEditBackupModal(backupId) {
    const backup = state.backups.items.find(item => String(item.id) === String(backupId));

    if (!backup) {
        pushToast('The selected backup could not be loaded.', 'alert');
        return;
    }

    state.modal = {
        kind: 'edit-backup',
        backupId: backup.id,
        backupName: backup.name,
        notes: backup.notes ?? '',
        error: null,
        submitting: false,
    };
    emitChange();
}

export async function submitEditBackupConfirmation({ name = '', notes = '' } = {}) {
    if (state.modal?.kind !== 'edit-backup') {
        return null;
    }

    const backupId = state.modal.backupId;
    startModalSubmission();
    state.backups.operationLoading = true;

    try {
        const response = await api.updateBackup(backupId, { name, notes });
        state.backups.items = state.backups.items.map(item =>
            String(item.id) === String(response.data.id) ? response.data : item
        );
        closeModalInternal();
        pushToast(response.message || 'Backup updated.', 'success');
        return response.data;
    } catch (error) {
        withModalError(error);
        return null;
    } finally {
        state.backups.operationLoading = false;
        emitChange();
    }
}

export function openDeleteBackupModal(backupId) {
    const backup = state.backups.items.find(item => String(item.id) === String(backupId));

    if (!backup) {
        pushToast('The selected backup could not be loaded.', 'alert');
        return;
    }

    state.modal = {
        kind: 'delete-backup',
        backupId: backup.id,
        backupName: backup.name,
        fileName: backup.fileName,
        error: null,
        submitting: false,
    };
    emitChange();
}

export async function submitDeleteBackupConfirmation() {
    if (state.modal?.kind !== 'delete-backup') {
        return false;
    }

    const backupId = state.modal.backupId;
    startModalSubmission();
    state.backups.operationLoading = true;

    try {
        const response = await api.deleteBackup(backupId);
        state.backups.items = state.backups.items.filter(item => String(item.id) !== String(backupId));
        if (String(state.backups.diff.backupId ?? '') === String(backupId)) {
            resetBackupDiff();
        }
        closeModalInternal();
        pushToast(response.message || 'Backup deleted.', 'muted');
        return true;
    } catch (error) {
        withModalError(error);
        return false;
    } finally {
        state.backups.operationLoading = false;
        emitChange();
    }
}

export async function downloadBackup(backupId) {
    state.backups.operationLoading = true;
    emitChange();

    try {
        await api.downloadBackup(backupId);
        pushToast('Backup download started.', 'success');
        return true;
    } catch (error) {
        state.backups.error = normalizeError(error);
        pushToast(state.backups.error.message || 'Backup could not be downloaded.', 'alert');
        return false;
    } finally {
        state.backups.operationLoading = false;
        emitChange();
    }
}

export function openBackupDiffDrawer(backupId) {
    return loadBackupDiff(backupId, false);
}

export function previewRestoreBackup() {
    const modal = state.modal;
    if (modal?.kind !== 'backup-safety' || modal.operation !== 'restore' || modal.submitting ||
        modal.connectionId !== state.connections.active?.id || state.route.name !== 'backups') return;
    return loadBackupDiff(modal.backupId, true);
}

async function loadBackupDiff(backupId, preview) {
    const backup = state.backups.items.find(item => String(item.id) === String(backupId));
    const active = state.connections.active;
    if (!backup || !active) {
        pushToast('The selected backup could not be loaded.', 'alert');
        return null;
    }

    resetBackupDiff();
    if (preview) {
        state.modal = { kind: 'backup-restore-preview', backupId: backup.id, connectionId: active.id };
    }
    const controller = new AbortController();
    backupDiffController = controller;
    const diff = state.backups.diff;
    Object.assign(diff, {
        visible: !preview,
        backupId: backup.id,
        backupName: backup.name,
        backupCreatedAt: backup.createdAt,
        currentLabel: active.label ?? 'Current database',
        progress: { phase: 'checking' },
        loading: true,
    });
    state.backups.operationLoading = true;
    emitChange();

    try {
        const { data } = await api.getBackupDiff(backup.id, {
            connectionId: active.id,
            sessionId: state.connections.sessionId,
            signal: controller.signal,
            onProgress(progress) {
                if (controller !== backupDiffController) return;
                diff.progress = progress;
                emitChange('backup-diff-progress');
            },
        });
        if (controller !== backupDiffController) return null;
        diff.data = data;
        diff.backupName = data.backup?.name ?? diff.backupName;
        diff.backupCreatedAt = data.backup?.createdAt ?? diff.backupCreatedAt;
        diff.currentLabel = data.current?.label ?? diff.currentLabel;
        return data;
    } catch (error) {
        if (controller === backupDiffController) diff.error = normalizeError(error);
        return null;
    } finally {
        if (controller === backupDiffController) {
            backupDiffController = null;
            state.backups.operationLoading = false;
            diff.loading = false;
            diff.progress = null;
            emitChange();
        }
    }
}

export function setBackupDiffTab(tab) {
    if (!state.backups.diff.visible && state.modal?.kind !== 'backup-restore-preview') {
        return;
    }

    state.backups.diff.activeTab = tab === 'data' ? 'data' : 'schema';
    emitChange();
}

export function closeBackupDiffDrawer() {
    const { backupId } = state.backups.diff;
    resetBackupDiff();
    emitChange();
    return backupId;
}

function openBackupSafetyDialog(options) {
    const connectionId = state.connections.active?.id;
    const modal = {
        kind: 'backup-safety',
        ...options,
        connectionId,
        sessionId: state.connections.sessionId,
        backupStatus: connectionId ? 'loading' : 'error',
        latestVerifiedBackup: null,
        error: null,
        submitting: false,
    };
    state.modal = modal;
    emitChange();
    if (connectionId) void loadLatestVerifiedBackup(modal);
}

async function loadLatestVerifiedBackup(modal) {
    try {
        const { data } = await api.getLatestVerifiedBackup(modal.connectionId, modal.sessionId);
        modal.latestVerifiedBackup = data;
        modal.backupStatus = 'ready';
    } catch {
        modal.backupStatus = 'error';
    }
    if (state.modal === modal && state.connections.active?.id === modal.connectionId) emitChange();
}

export function openRestoreBackupModal(backupId, { fromPreview = false } = {}) {
    const backup = state.backups.items.find(item => String(item.id) === String(backupId));
    const active = state.connections.active;
    if (!active || active.readOnly || !backup?.fileExists || backup.status !== 'verified' || backup.connectionId !== active.id) {
        pushToast('The selected backup could not be loaded.', 'alert');
        return;
    }

    openBackupSafetyDialog({
        operation: 'restore',
        fromPreview,
        backupId: backup.id,
        backupName: backup.name,
        backupCreatedAt: backup.createdAt,
        backupSourcePath: backup.sourcePath,
        restoreTargetPath: active.path,
        backupType: 'pre_restore',
        backupNameBeforeOperation: `Before restore of ${backup.name}`,
        description: 'Restoring replaces the current database file with this backup.',
    });
}

async function restoreBackupById(backupId, sessionId) {
    state.backups.operationLoading = true;

    try {
        const response = await api.restoreBackup(backupId, sessionId);
        scheduleDatabaseStatusRefresh();
        pushToast(response.message || 'Backup restored.', 'success');
        await Promise.all([refreshConnectionsState(), refreshBackupsState()]);
        invalidateDatabaseCaches();
        return response.data;
    } finally {
        state.backups.operationLoading = false;
        emitChange();
    }
}

async function createSafetyBackupFromModal(modal) {
    const response = await api.createBackup({
        name: modal.backupNameBeforeOperation ?? modal.backupName,
        notes: modal.notes,
        type: modal.backupType,
    }, modal.sessionId);

    if (state.route.name === 'backups') {
        await refreshBackupsState();
    }

    return response.data;
}

export async function submitBackupSafetyChoice(choice) {
    const modal = state.modal;

    if (modal?.kind !== 'backup-safety' || modal.submitting || !['cancel', 'create', 'continue'].includes(choice)) {
        return false;
    }

    if (choice === 'cancel') {
        closeModalInternal();
        return false;
    }

    startModalSubmission();

    try {
        if (choice === 'create') {
            await createSafetyBackupFromModal(modal);
            if (state.modal !== modal) return false;
        }

        if (modal.operation === 'restore') {
            await restoreBackupById(modal.backupId, modal.sessionId);
        } else if (modal.operation === 'sql') {
            closeModalInternal();
            if (modal.sqlText !== state.editor.sqlText || modal.executionVersion !== editorExecutionVersion) {
                pushToast('The query or active database changed. Review it before running again.', 'alert');
                return false;
            }
            return executeCurrentQuery({ skipSafety: true });
        } else if (modal.operation === 'import') {
            await submitImportSql({
                ...(modal.importPayload ?? {}),
                skipSafety: true,
            });
        }

        if (state.modal === modal) closeModalInternal();
        return true;
    } catch (error) {
        if (state.modal === modal) withModalError(error);
        return false;
    }
}

export async function refreshBackups() {
    await refreshBackupsState();
}

export async function openOverviewInFinder() {
    try {
        const response = await api.openOverviewInFinder();
        pushToast(response.message || 'Database file revealed in Finder.', 'muted');
        return true;
    } catch (error) {
        pushToast(normalizeError(error)?.message || 'Finder could not be opened.', 'alert');
        return false;
    }
}

function persistEditorTabs(defer = false) {
    if (sqlTabSaveTimer !== null) clearTimeout(sqlTabSaveTimer);
    if (defer) {
        sqlTabSaveTimer = setTimeout(() => persistEditorTabs(), 150);
        return;
    }

    sqlTabSaveTimer = null;
    const failed = !tabStorage.save(state.connections.active, state.editor);
    if (failed !== state.editor.tabStorageError) {
        state.editor.tabStorageError = failed;
        emitChange();
    }
}

export function flushEditorTabs() {
    if (sqlTabSaveTimer !== null) persistEditorTabs();
    const retryingActive = tabStorage.needsRetry(state.connections.active);
    const saved = tabStorage.retryUnsaved();
    if (retryingActive && !tabStorage.needsRetry(state.connections.active)) {
        state.editor.tabStorageError = false;
        emitChange();
    }
    return saved;
}

function updateActiveQueryTab(updates = {}) {
    const activeId = state.editor.activeQueryTabId;

    state.editor.queryTabs = state.editor.queryTabs.map(tab =>
        tab.id === activeId ? { ...tab, ...updates } : tab
    );
}

function clearEditorExecutionState({ keepHistoryDetail = false } = {}) {
    editorExecutionVersion += 1;
    state.editor.executing = false;
    state.editor.result = null;
    state.editor.lastExecutedSql = '';
    resetEditorResultSort();
    state.editor.error = null;
    if (!keepHistoryDetail) clearQueryHistoryDetailState();
    state.editor.selectedRowIndex = null;
    state.editor.deleting = false;
    state.editor.saveError = null;
}

function createQueryTabId() {
    return globalThis.crypto?.randomUUID?.() ?? `query-${Date.now()}-${state.editor.queryTabs.length + 1}`;
}

function nextQueryTabTitle(preferredTitle) {
    const { queryTabs, lastClosedQueryTab } = state.editor;
    // Keep the last closed draft's name available for Reopen closed tab.
    const titles = queryTabs.map(tab => tab.title);
    if (lastClosedQueryTab) titles.push(lastClosedQueryTab.title);
    if (preferredTitle && !titles.includes(preferredTitle)) return preferredTitle;
    let next = queryTabs.length + 1;
    for (const title of titles) {
        const match = /^Query (\d+)$/.exec(title);
        if (!match) continue;
        const candidate = Number(match[1]) + 1;
        if (Number.isSafeInteger(candidate)) next = Math.max(next, candidate);
    }
    return `Query ${next}`;
}

export function setCurrentQuery(query, options = {}) {
    const nextQuery = String(query ?? '');
    const previousLineCount = Math.max(1, String(state.editor.sqlText || '').split('\n').length);
    const nextLineCount = Math.max(1, nextQuery.split('\n').length);

    state.editor.sqlText = nextQuery;
    updateActiveQueryTab({
        sqlText: nextQuery,
        ...(Object.hasOwn(options, 'origin') ? { origin: String(options.origin ?? '') } : {}),
        ...(Object.hasOwn(options, 'title') ? { title: String(options.title ?? '') } : {}),
    });
    persistEditorTabs(options.defer);

    if (previousLineCount !== nextLineCount) {
        emitChange();
    }
    // Single-line edits patch the indicator directly, without cloning the result grid.
    return isQueryModified(state.editor);
}

export function clearCurrentQuery() {
    const { queryTabs, activeQueryTabId } = state.editor;
    const index = queryTabs.findIndex(tab => tab.id === activeQueryTabId);
    const title = queryTabs[index]?.title;
    state.editor.sqlText = '';
    updateActiveQueryTab({
        sqlText: '',
        origin: '',
        title: /^Query \d+$/.test(title) ? title : nextQueryTabTitle(`Query ${index + 1}`),
    });
    clearEditorExecutionState();
    persistEditorTabs();
    emitChange();
}

export function createEditorQueryTab() {
    if (state.editor.executing || state.connections.resolvingTransaction) return false;
    openSqlInEditorTab('', { title: nextQueryTabTitle(), reuseEmpty: false });
    return true;
}

export function selectEditorQueryTab(tabId) {
    const selectedTab = state.editor.queryTabs.find(tab => tab.id === tabId);

    if (!selectedTab || selectedTab.id === state.editor.activeQueryTabId) {
        return false;
    }

    state.editor.activeQueryTabId = selectedTab.id;
    state.editor.sqlText = selectedTab.sqlText;
    clearEditorExecutionState();
    persistEditorTabs();
    emitChange();
    return true;
}

export function closeEditorQueryTab(tabId) {
    const editor = state.editor;
    const index = editor.queryTabs.findIndex(tab => tab.id === tabId);
    if (index < 0) return false;

    const active = editor.activeQueryTabId === tabId;
    if (active && (editor.executing || state.connections.resolvingTransaction)) return false;

    const closed = editor.queryTabs[index];
    if (closed.sqlText.trim()) editor.lastClosedQueryTab = closed;
    editor.queryTabs = editor.queryTabs.filter(tab => tab.id !== tabId);
    if (active) {
        if (!editor.queryTabs.length) {
            editor.queryTabs = [{ id: createQueryTabId(), title: 'Query 1', origin: '', sqlText: '' }];
        }
        const next = editor.queryTabs[index] ?? editor.queryTabs[index - 1];
        return selectEditorQueryTab(next.id);
    }

    persistEditorTabs();
    emitChange();
    return true;
}

export function reopenClosedEditorQueryTab() {
    const tab = state.editor.lastClosedQueryTab;
    if (!tab || state.editor.executing || state.connections.resolvingTransaction) return false;
    state.editor.lastClosedQueryTab = null;
    openSqlInEditorTab(tab.sqlText, tab);
    return true;
}

export function openSqlInEditorTab(sqlText, { title, origin = '', reuseEmpty = true }) {
    const tabs = state.editor.queryTabs;
    let emptyTabId;
    if (reuseEmpty) {
        emptyTabId = !state.editor.sqlText.trim()
            ? state.editor.activeQueryTabId
            : tabs.find(tab => !tab.sqlText.trim())?.id;
    }
    const tab = { id: emptyTabId ?? createQueryTabId(), title, origin, sqlText };
    state.editor.activeQueryTabId = tab.id;
    state.editor.sqlText = sqlText;
    if (emptyTabId) {
        updateActiveQueryTab(tab);
    } else {
        state.editor.queryTabs = [...tabs, tab];
    }
    state.editor.editorPanelVisible = true;
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.sqlEditorEditorVisible, true);
    clearEditorExecutionState();
    persistEditorTabs();
    emitChange();
}

export async function insertAdvisorQuery(sql, options = {}) {
    const normalizedSql = String(sql ?? '').trim();

    if (!normalizedSql) {
        pushToast('No advisor SQL is available.', 'alert');
        return false;
    }

    if (options.createBackup) {
        const connection = state.connections.active;
        if (!connection) {
            pushToast('No active SQLite database selected for backup.', 'alert');
            return false;
        }

        try {
            await api.createBackup({
                name: `Before Advisor fix: ${String(options.title ?? 'SQL change').slice(0, 80)}`,
                notes: 'Safety backup created before inserting an Advisor-generated query into the SQL Editor.',
                type: 'pre_schema_change',
            });
            if (getConnectionIdentity(connection) !== getConnectionIdentity(state.connections.active) ||
                connection.path !== state.connections.active?.path) {
                pushToast('The database changed while creating the backup. Advisor SQL was not inserted.', 'alert');
                return false;
            }
        } catch (error) {
            pushToast(normalizeError(error).message || 'Advisor safety backup could not be created.', 'alert');
            return false;
        }
    }

    const tabTitle = String(options.title ?? 'Advisor fix').trim().slice(0, 60) || 'Advisor fix';
    openSqlInEditorTab(normalizedSql, { title: tabTitle, origin: 'Generated by Advisor' });
    pushToast(
        options.createBackup
            ? 'Backup created. Advisor SQL inserted without execution.'
            : 'Advisor SQL inserted without execution.',
        'success',
    );
    return true;
}

export function clearEditorResults() {
    clearEditorExecutionState({ keepHistoryDetail: true });
    emitChange();
}

export function setEditorPanelVisibility(visible) {
    const nextValue = typeof visible === 'boolean' ? visible : !Boolean(state.editor.editorPanelVisible);

    if (state.editor.editorPanelVisible === nextValue) {
        return;
    }

    state.editor.editorPanelVisible = nextValue;
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.sqlEditorEditorVisible, nextValue);
    emitChange();
}

export function setEditorTab(tab) {
    if (!EDITOR_RESULT_TABS.has(tab)) {
        return;
    }

    state.editor.activeTab = tab;
    storeEditorActiveTab(tab);
    emitChange();
}

export async function executeCurrentQuery(options = {}) {
    if (state.editor.executing || state.connections.resolvingTransaction || finishTransactionSwitch) return false;

    const { sqlText, activeQueryTabId } = state.editor;
    const connectionId = getConnectionIdentity(state.connections.active);
    const riskyOperations = detectRiskySqlOperations(sqlText);

    if (!options.skipSafety && riskyOperations.length) {
        const context = buildRiskySqlBackupContext(riskyOperations);
        openBackupSafetyDialog({
            operation: 'sql',
            backupType: context.type,
            backupName: context.name,
            notes: sqlText.slice(0, 600),
            description: context.description,
            sqlText,
            executionVersion: editorExecutionVersion,
        });
        return false;
    }

    const version = ++editorExecutionVersion;
    const route = state.route;
    const isCurrent = () => version === editorExecutionVersion &&
        connectionId === getConnectionIdentity(state.connections.active) &&
        activeQueryTabId === state.editor.activeQueryTabId && sqlText === state.editor.sqlText;

    state.editor.executing = true;
    state.editor.lastExecutedSql = sqlText;
    state.editor.result = null;
    state.editor.error = null;
    state.editor.selectedRowIndex = null;
    state.editor.saveError = null;
    emitChange();

    try {
        const response = await api.executeSql(sqlText);
        // The transaction belongs to the connection even if the draft or tab changed.
        if (connectionId === getConnectionIdentity(state.connections.active)) {
            updateTransactionStatus(response.metadata?.transactionId);
            if (version !== editorExecutionVersion) emitChange();
        }
        if (!isCurrent()) return false;
        state.editor.result = response.data;
        state.editor.resultRevision++;
        trackResultNumbers(state.editor.result);
        resetEditorResultSort();
        state.editor.error = null;
        // A background completion must not clear drafts in the workspace the user opened.
        if (state.route === route && (route.name === 'editor' || route.name === 'editorResults')) {
            invalidateDatabaseCaches({ preserveDataBrowserState: true });
        }
        await refreshQueryHistoryState();
        if (!isCurrent()) return false;
        if (response.warnings?.length) {
            pushToast(response.warnings.join(' '), 'alert');
        } else {
            pushToast(response.message || `Executed ${response.data.statementCount} SQL statement(s).`, 'success');
        }
        return true;
    } catch (error) {
        if (connectionId === getConnectionIdentity(state.connections.active)) await refreshTransactionStatus();
        if (!isCurrent()) return false;
        state.editor.error = normalizeError(error);
        state.editor.activeTab = 'messages';
        storeEditorActiveTab('messages');
        await refreshQueryHistoryState();
        return false;
    } finally {
        if (connectionId === getConnectionIdentity(state.connections.active)) scheduleDatabaseStatusRefresh();
        if (version === editorExecutionVersion) {
            state.editor.executing = false;
            emitChange();
        }
    }
}

export async function setQueryHistoryTab(tab) {
    const normalizedTab = normalizeQueryHistoryTab(
        String(tab ?? '')
            .trim()
            .toLowerCase(),
    );

    if (state.editor.historyTab === normalizedTab) {
        return;
    }

    state.editor.historyTab = normalizedTab;
    storeQueryHistoryTab(normalizedTab);
    state.editor.historyActiveId = null;
    clearQueryHistoryDetailState();
    emitChange();
    await refreshQueryHistoryState();
}

export function setQueryHistoryCompact(compact) {
    if (state.editor.historyCompact === compact) return;
    state.editor.historyCompact = compact;
    state.editor.historyPanelVisible = !compact && desktopHistoryVisible;
    // Keep an open detail form mounted across resizes so unsaved notes survive.
    if (state.route.name === 'editor' || state.route.name === 'editorResults') emitChange();
}

function returnToCompactEditor() {
    state.editor.historyPanelVisible = false;
    state.editor.editorPanelVisible = true;
}

export function setQueryHistoryPanelVisibility(visible) {
    const nextValue = typeof visible === 'boolean' ? visible : !Boolean(state.editor.historyPanelVisible);

    if (state.editor.historyPanelVisible === nextValue) {
        return;
    }

    if (state.editor.historyCompact && !nextValue) {
        clearQueryHistoryDetailState();
        returnToCompactEditor();
    } else {
        state.editor.historyPanelVisible = nextValue;
    }
    if (!state.editor.historyCompact) {
        desktopHistoryVisible = nextValue;
        storeBoolean(UI_PREFERENCE_STORAGE_KEYS.sqlEditorHistoryVisible, nextValue);
    }
    emitChange();
}

export function setQueryHistorySearchInput(query) {
    state.editor.historySearchInput = String(query ?? '');
    emitChange();

    clearQueryHistorySearchTimer();
    queryHistorySearchTimer = window.setTimeout(() => {
        state.editor.historySearch = state.editor.historySearchInput.trim();
        state.editor.historyActiveId = null;
        clearQueryHistoryDetailState();
        emitChange();
        void refreshQueryHistoryState();
    }, 180);
}

export async function loadMoreQueryHistory() {
    if (state.editor.historyLoading || state.editor.historyLoadingMore || !state.editor.historyHasMore) {
        return;
    }

    await refreshQueryHistoryState({ append: true });
}

export async function selectQueryHistoryItem(historyId, options = {}) {
    const normalizedId = Number(historyId);

    if (!Number.isInteger(normalizedId) || normalizedId < 1) {
        return;
    }

    state.editor.historySelectedId = normalizedId;
    state.editor.historyDetail = null;
    state.editor.historyRuns = [];
    state.editor.historyDetailError = null;
    state.editor.historyDetailLoading = true;

    if (options.notify !== false) {
        emitChange();
    }

    await loadQueryHistoryDetail(normalizedId, options);
}

export function clearQueryHistorySelection(options = {}) {
    if (state.editor.historySelectedId === null && !state.editor.historyDetail) {
        return;
    }

    clearQueryHistoryDetailState();

    if (options.notify !== false) {
        emitChange();
    }
}

export function openQueryHistoryInEditor(historyId, options = {}) {
    const rawSql = resolveQueryHistorySql(historyId);

    if (!rawSql) {
        pushToast('The selected history query could not be loaded.', 'alert');
        return false;
    }

    setActiveQueryHistoryItem(historyId);
    clearQueryHistoryDetailState();
    if (state.editor.historyCompact) returnToCompactEditor();
    state.editor.sqlText = options.append ? [state.editor.sqlText.trim(), rawSql].filter(Boolean).join('\n\n') : rawSql;
    updateActiveQueryTab({
        sqlText: state.editor.sqlText,
        ...(!options.append ? { origin: '', title: 'History query' } : {}),
    });
    persistEditorTabs();
    if (options.notify !== false) {
        emitChange();
    }
    return true;
}

export async function runQueryHistoryItem(historyId) {
    if (state.editor.executing || state.connections.resolvingTransaction || finishTransactionSwitch) return false;
    const loaded = openQueryHistoryInEditor(historyId);

    if (!loaded) {
        return false;
    }

    return executeCurrentQuery();
}

export async function toggleQueryHistorySavedState(historyId, nextValue, options = {}) {
    try {
        const response = await api.toggleQueryHistorySaved(historyId, nextValue);
        syncQueryHistoryItem(response.data);
        if (options.toast !== false) {
            pushToast(response.message || 'Query save state updated.', 'muted');
        }
        if (options.notify !== false) {
            emitChange();
        }
        if (options.refresh !== false) {
            await refreshQueryHistoryState();
        }
        return true;
    } catch (error) {
        state.editor.historyDetailError = normalizeError(error);
        if (options.notify !== false) {
            emitChange();
        }
        return false;
    }
}

export async function saveQueryHistoryTitle(historyId, title) {
    try {
        const response = await api.renameQueryHistoryItem(historyId, title);
        syncQueryHistoryItem(response.data);
        pushToast(response.message || 'Query title updated.', 'success');
        state.editor.historyDetailError = null;
        return response.data ?? null;
    } catch (error) {
        state.editor.historyDetailError = normalizeError(error);
        emitChange();
        return null;
    }
}

export async function saveQueryHistoryNotes(historyId, notes) {
    try {
        const response = await api.updateQueryHistoryNotes(historyId, notes);
        syncQueryHistoryItem(response.data);
        pushToast(response.message || 'Query notes updated.', 'success');
        state.editor.historyDetailError = null;
        return response.data ?? null;
    } catch (error) {
        state.editor.historyDetailError = normalizeError(error);
        emitChange();
        return null;
    }
}

export async function selectStructureEntry(name) {
    state.structure.selectedName = name;
    emitChange();
    await loadStructureDetail(++routeLoadVersion);
}

export function clearStructureSelection() {
    const hadSelection = Boolean(state.structure.selectedName || state.structure.detail || state.structure.detailLoading);

    routeLoadVersion += 1;
    state.structure.selectedName = null;
    state.structure.detail = null;
    state.structure.detailLoading = false;

    if (hadSelection) {
        emitChange();
    }
}

function getDefaultTypeGenerationOptions(target = 'typescript') {
    const propertyNaming = target === 'rust' ? 'snake' : target === 'go' ? 'pascal' : 'camel';

    return {
        typeName: '',
        propertyNaming,
        nullableMode: 'native',
        includeComments: false,
        includeDefaultsAsComments: false,
        includeGeneratedColumns: true,
        includeHiddenColumns: false,
        exportDeclaration: true,
        jsonType: 'unknown',
    };
}

function normalizeTypeGenerationOptions(options = {}, target = 'typescript') {
    const defaults = getDefaultTypeGenerationOptions(target);
    const propertyNaming = TYPE_GENERATION_NAMING.has(options.propertyNaming)
        ? options.propertyNaming
        : defaults.propertyNaming;
    const nullableMode =
        TYPE_GENERATION_NULLABLE.has(options.nullableMode) && (target === 'typescript' || options.nullableMode !== 'optional')
            ? options.nullableMode
            : 'native';
    const jsonType = TYPE_GENERATION_JSON_TYPES.has(options.jsonType) ? options.jsonType : 'unknown';

    return {
        ...defaults,
        ...options,
        propertyNaming,
        nullableMode,
        jsonType,
        typeName: String(options.typeName ?? ''),
    };
}

function getStructureTableNames() {
    return (state.structure.data?.grouped?.tables ?? [])
        .filter(table => table?.type === 'table')
        .map(table => String(table.name ?? '').trim())
        .filter(Boolean);
}

function getTypeGenerationRequestOptions(modal) {
    const options = { ...modal.options };

    if (!String(options.typeName ?? '').trim()) {
        delete options.typeName;
    }

    if (modal.target !== 'typescript') {
        delete options.jsonType;
    }

    return options;
}

function combineGeneratedTypeFiles(files = []) {
    return files
        .map(file => [`// ${file.fileName}`, file.code].filter(Boolean).join('\n'))
        .join('\n\n');
}

async function refreshTypeGenerationPreview() {
    const modal = state.modal;

    if (modal?.kind !== 'generate-types') {
        return;
    }

    const requestId = (modal.previewRequestId ?? 0) + 1;
    modal.previewRequestId = requestId;
    modal.loading = true;
    modal.error = null;
    emitChange();

    try {
        const options = getTypeGenerationRequestOptions(modal);
        const isAllTables = modal.scope === 'all';
        const tableNames = isAllTables ? modal.tableNames : [modal.tableName];

        if (!tableNames.length) {
            throw new Error('No tables available for type generation.');
        }

        const responses = await Promise.all(
            tableNames.map(async tableName => {
                const response = await api.generateStructureTypes(tableName, {
                    target: modal.target,
                    options,
                });

                return {
                    ...response.data,
                    tableName,
                    warnings: response.warnings ?? [],
                    metadata: response.metadata ?? {},
                };
            }),
        );

        if (state.modal?.kind !== 'generate-types' || state.modal.previewRequestId !== requestId) {
            return;
        }

        if (isAllTables) {
            state.modal.result = {
                scope: 'all',
                target: modal.target,
                fileName: `${responses.length} files`,
                files: responses,
                code: combineGeneratedTypeFiles(responses),
            };
            state.modal.warnings = responses.flatMap(file =>
                (file.warnings ?? []).map(warning => `${file.tableName}: ${warning}`),
            );
            state.modal.metadata = {
                fileCount: responses.length,
                columnCount: responses.reduce((count, file) => count + Number(file.metadata?.columnCount ?? 0), 0),
            };
        } else {
            const [response] = responses;
            state.modal.result = response;
            state.modal.warnings = response.warnings ?? [];
            state.modal.metadata = response.metadata ?? {};
        }
    } catch (error) {
        if (state.modal?.kind !== 'generate-types' || state.modal.previewRequestId !== requestId) {
            return;
        }

        state.modal.error = normalizeError(error);
        state.modal.result = null;
        state.modal.warnings = error.warnings ?? [];
    } finally {
        if (state.modal?.kind === 'generate-types' && state.modal.previewRequestId === requestId) {
            state.modal.loading = false;
            emitChange();
        }
    }
}

export async function openGenerateTypesModal(tableName, target = 'typescript', scope = 'selected') {
    const normalizedTarget = TYPE_GENERATION_TARGETS.has(target) ? target : 'typescript';
    const normalizedScope = scope === 'all' ? 'all' : 'selected';
    const tableNames = getStructureTableNames();
    const normalizedTableName = String(tableName ?? state.structure.selectedName ?? '').trim();

    if (normalizedScope === 'all' && !tableNames.length) {
        pushToast('No tables available for type generation.', 'alert');
        return;
    }

    if (normalizedScope === 'selected' && !normalizedTableName) {
        pushToast('Select a table before generating types.', 'alert');
        return;
    }

    state.modal = {
        kind: 'generate-types',
        scope: normalizedScope,
        tableName: normalizedScope === 'all' ? '' : normalizedTableName,
        tableNames: normalizedScope === 'all' ? tableNames : [],
        target: normalizedTarget,
        options: getDefaultTypeGenerationOptions(normalizedTarget),
        result: null,
        warnings: [],
        metadata: {},
        loading: false,
        error: null,
        submitting: false,
    };
    emitChange();
    await refreshTypeGenerationPreview();
}

export async function updateGenerateTypesModal(field, value) {
    if (state.modal?.kind !== 'generate-types') {
        return;
    }

    if (field === 'target') {
        const target = TYPE_GENERATION_TARGETS.has(value) ? value : 'typescript';
        state.modal.target = target;
        state.modal.options = normalizeTypeGenerationOptions(
            {
                ...state.modal.options,
                propertyNaming: getDefaultTypeGenerationOptions(target).propertyNaming,
            },
            target,
        );
    } else if (field in state.modal.options) {
        const booleanFields = new Set([
            'includeComments',
            'includeDefaultsAsComments',
            'includeGeneratedColumns',
            'includeHiddenColumns',
            'exportDeclaration',
        ]);
        state.modal.options[field] = booleanFields.has(field) ? Boolean(value) : String(value ?? '');
        state.modal.options = normalizeTypeGenerationOptions(state.modal.options, state.modal.target);
    }

    emitChange();
    await refreshTypeGenerationPreview();
}

export function toggleStructureTablesPanel() {
    state.structure.tablesVisible = state.structure.tablesVisible === false;
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.structureTablesVisible, state.structure.tablesVisible);
    emitChange();
}

export function setTableDesignerSearchQuery(query) {
    state.tableDesigner.searchQuery = String(query ?? '');
    emitChange();
}

export function toggleTableDesignerTablesPanel() {
    state.tableDesigner.tablesVisible = state.tableDesigner.tablesVisible === false;
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.tableDesignerTablesVisible, state.tableDesigner.tablesVisible);
    emitChange();
}

export function setDataTableSearchQuery(query) {
    state.dataBrowser.tableSearchQuery = String(query ?? '');
    emitChange();
}

export function setStructureTableSearchQuery(query) {
    state.structure.tableSearchQuery = String(query ?? '');
    emitChange();
}

export function setDocumentsSearchQuery(query) {
    state.documents.searchQuery = String(query ?? '');
    emitChange();
}

export function toggleDocumentsPanel() {
    state.documents.documentsVisible = state.documents.documentsVisible === false;
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.documentsVisible, state.documents.documentsVisible);
    emitChange();
}

export function setTableDesignerSqlPreviewVisibility(visible) {
    const nextValue = typeof visible === 'boolean' ? visible : !Boolean(state.tableDesigner.sqlPreviewVisible);

    if (state.tableDesigner.sqlPreviewVisible === nextValue) {
        return;
    }

    state.tableDesigner.sqlPreviewVisible = nextValue;
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.tableDesignerSqlPreviewVisible, nextValue);
    emitChange();
}

export function updateCurrentTableDesignerField(field, value, options = {}) {
    if (!state.tableDesigner.draft) {
        return;
    }

    state.tableDesigner.draft = updateTableDesignerDraftField(
        state.tableDesigner.draft,
        field,
        value,
        getTableDesignerContext(),
    );
    rememberDesignerDraft();

    if (options.notify !== false) {
        emitChange();
    }
}

export function updateCurrentTableDesignerColumnField(columnId, field, value, options = {}) {
    if (!state.tableDesigner.draft) {
        return;
    }

    state.tableDesigner.draft = updateTableDesignerColumnField(
        state.tableDesigner.draft,
        columnId,
        field,
        value,
        getTableDesignerContext(),
    );

    if (field === 'name') {
        state.tableDesigner.draft = refreshTableDesignerPresetChecksForColumnRename(
            state.tableDesigner.draft,
            columnId,
        );
    }

    rememberDesignerDraft();

    if (options.notify !== false) {
        emitChange();
    }
}

export function updateCurrentTableDesignerConstraintField(constraintKind, constraintId, field, value, options = {}) {
    if (!state.tableDesigner.draft) {
        return;
    }

    state.tableDesigner.draft = updateTableDesignerConstraintField(
        state.tableDesigner.draft,
        constraintKind,
        constraintId,
        field,
        value,
        getTableDesignerContext(),
    );
    rememberDesignerDraft();

    if (options.notify !== false) {
        emitChange();
    }
}

function quoteSqlIdentifier(identifier) {
    return `"${String(identifier ?? '').replaceAll('"', '""')}"`;
}

function quoteSqlStringLiteral(value) {
    return `'${String(value ?? '').replaceAll("'", "''")}'`;
}

function getTableDesignerDrawerColumn() {
    const drawer = state.tableDesigner.constraintsDrawer ?? createClosedTableDesignerConstraintsDrawer();
    return (state.tableDesigner.draft?.columns ?? []).find(column => column.id === drawer.columnId) ?? null;
}

function getTableDesignerCheckPresetFields(seed = {}) {
    return {
        minLength: String(seed.minLength ?? '3'),
        maxLength: String(seed.maxLength ?? '255'),
        minValue: String(seed.minValue ?? '0'),
        maxValue: String(seed.maxValue ?? '100'),
        allowedValues: String(seed.allowedValues ?? 'draft\npublished\narchived'),
    };
}

export function buildTableDesignerCheckPresetExpression(presetId, column, fields = {}) {
    const columnSql = quoteSqlIdentifier(column?.name || 'column_name');
    const presetFields = getTableDesignerCheckPresetFields(fields);
    const allowedValues = presetFields.allowedValues
        .split(/\r?\n|,/)
        .map(value => value.trim())
        .filter(Boolean);

    switch (presetId) {
        case 'text-non-empty':
            return `length(trim(${columnSql})) > 0`;
        case 'text-min-length':
            return `length(${columnSql}) >= ${Number(presetFields.minLength) || 0}`;
        case 'text-max-length':
            return `length(${columnSql}) <= ${Number(presetFields.maxLength) || 0}`;
        case 'text-length-range':
            return `length(${columnSql}) BETWEEN ${Number(presetFields.minLength) || 0} AND ${Number(presetFields.maxLength) || 0}`;
        case 'text-allowed-values':
            return `${columnSql} IN (${allowedValues.map(quoteSqlStringLiteral).join(', ')})`;
        case 'numeric-positive':
            return `${columnSql} > 0`;
        case 'numeric-non-negative':
            return `${columnSql} >= 0`;
        case 'numeric-min-value':
            return `${columnSql} >= ${Number(presetFields.minValue) || 0}`;
        case 'numeric-max-value':
            return `${columnSql} <= ${Number(presetFields.maxValue) || 0}`;
        case 'numeric-range':
            return `${columnSql} BETWEEN ${Number(presetFields.minValue) || 0} AND ${Number(presetFields.maxValue) || 0}`;
        case 'numeric-non-zero':
            return `${columnSql} <> 0`;
        case 'boolean-integer':
            return `${columnSql} IN (0, 1)`;
        default:
            return '';
    }
}

function refreshTableDesignerPresetChecksForColumnRename(draft, columnId) {
    const column = (draft.columns ?? []).find(candidate => candidate.id === columnId);

    if (!column) {
        return draft;
    }

    let changed = false;
    const checkConstraints = (draft.checkConstraints ?? []).map(constraint => {
        if (
            constraint.deleted ||
            constraint.columnId !== columnId ||
            !constraint.presetId ||
            constraint.source !== 'preset'
        ) {
            return constraint;
        }

        const expression = buildTableDesignerCheckPresetExpression(
            constraint.presetId,
            column,
            constraint.presetFields,
        );

        if (!expression || expression === constraint.expression) {
            return constraint;
        }

        changed = true;
        return {
            ...constraint,
            columns: [{ name: column.name, allowedValues: constraint.columns?.[0]?.allowedValues ?? [] }],
            expression,
        };
    });

    return changed
        ? recalculateTableDesignerDraft(
              {
                  ...draft,
                  checkConstraints,
              },
              getTableDesignerContext(),
          )
        : draft;
}

function createTableDesignerCheckEditor(seed = {}) {
    return {
        expression: String(seed.expression ?? ''),
        presetId: String(seed.presetId ?? ''),
        presetFields: getTableDesignerCheckPresetFields(seed.presetFields),
        error: null,
        validating: false,
    };
}

export function openTableDesignerConstraintsDrawer(columnId = '', columnName = '') {
    const column = (state.tableDesigner.draft?.columns ?? []).find(candidate => candidate.id === columnId);

    state.tableDesigner.constraintsDrawer = {
        visible: true,
        columnId: String(columnId ?? ''),
        columnName: String(columnName || column?.name || ''),
        editingConstraintId: '',
        editor: null,
    };
    emitChange();
}

export function closeTableDesignerConstraintsDrawer() {
    state.tableDesigner.constraintsDrawer = createClosedTableDesignerConstraintsDrawer();
    emitChange();
}

export function startTableDesignerCheckEditor(constraintId = '') {
    const constraint = (state.tableDesigner.draft?.checkConstraints ?? []).find(item => item.id === constraintId);

    state.tableDesigner.constraintsDrawer = {
        ...(state.tableDesigner.constraintsDrawer ?? createClosedTableDesignerConstraintsDrawer()),
        visible: true,
        editingConstraintId: String(constraintId ?? ''),
        editor: createTableDesignerCheckEditor({
            expression: constraint?.expression ?? '',
            presetId: constraint?.presetId ?? '',
            presetFields: constraint?.presetFields ?? {},
        }),
    };
    emitChange();
}

export function cancelTableDesignerCheckEditor() {
    state.tableDesigner.constraintsDrawer = {
        ...(state.tableDesigner.constraintsDrawer ?? createClosedTableDesignerConstraintsDrawer()),
        editingConstraintId: '',
        editor: null,
    };
    emitChange();
}

export function applyTableDesignerCheckPreset(presetId) {
    const column = getTableDesignerDrawerColumn();
    const drawer = state.tableDesigner.constraintsDrawer ?? createClosedTableDesignerConstraintsDrawer();
    const editor = drawer.editor ?? createTableDesignerCheckEditor();
    const presetFields = getTableDesignerCheckPresetFields(editor.presetFields);
    const expression = buildTableDesignerCheckPresetExpression(presetId, column, presetFields);

    state.tableDesigner.constraintsDrawer = {
        ...drawer,
        editor: {
            ...editor,
            presetId,
            presetFields,
            expression,
            error: null,
        },
    };
    emitChange();
}

export function updateTableDesignerCheckEditorField(field, value, options = {}) {
    const drawer = state.tableDesigner.constraintsDrawer ?? createClosedTableDesignerConstraintsDrawer();
    const editor = drawer.editor ?? createTableDesignerCheckEditor();
    const nextEditor = { ...editor, error: null };

    if (field in getTableDesignerCheckPresetFields()) {
        nextEditor.presetFields = {
            ...getTableDesignerCheckPresetFields(editor.presetFields),
            [field]: String(value ?? ''),
        };

        if (editor.presetId) {
            nextEditor.expression = buildTableDesignerCheckPresetExpression(
                editor.presetId,
                getTableDesignerDrawerColumn(),
                nextEditor.presetFields,
            );
        }
    } else {
        nextEditor[field] = String(value ?? '');

        if (field === 'expression') {
            nextEditor.presetId = '';
        }
    }

    state.tableDesigner.constraintsDrawer = {
        ...drawer,
        editor: nextEditor,
    };

    if (options.notify !== false) {
        emitChange();
    }
}

export async function saveTableDesignerCheckEditor() {
    const draft = state.tableDesigner.draft;
    const drawer = state.tableDesigner.constraintsDrawer ?? createClosedTableDesignerConstraintsDrawer();
    const editor = drawer.editor ?? createTableDesignerCheckEditor();
    const expression = String(editor.expression ?? '').trim();
    const column = getTableDesignerDrawerColumn();

    if (!draft) {
        return false;
    }

    if (!expression) {
        state.tableDesigner.constraintsDrawer = {
            ...drawer,
            editor: {
                ...editor,
                error: { code: 'CHECK_EXPRESSION_REQUIRED', message: 'CHECK expression is required.' },
            },
        };
        emitChange();
        return false;
    }

    state.tableDesigner.constraintsDrawer = {
        ...drawer,
        editor: {
            ...editor,
            validating: true,
            error: null,
        },
    };
    const pendingDrawer = state.tableDesigner.constraintsDrawer;
    emitChange();

    try {
        await api.validateTableDesignerCheck({ draft, expression });
        if (state.tableDesigner.draft !== draft || state.tableDesigner.constraintsDrawer !== pendingDrawer) return false;

        const seed = {
            expression,
            columnId: drawer.columnId,
            columns: column ? [{ name: column.name, allowedValues: [] }] : [],
            source: editor.presetId ? 'preset' : 'user',
            presetId: editor.presetId,
            presetFields: editor.presetFields,
        };

        state.tableDesigner.draft = drawer.editingConstraintId
            ? updateTableDesignerConstraintField(
                  draft,
                  'check',
                  drawer.editingConstraintId,
                  'expression',
                  expression,
                  getTableDesignerContext(),
              )
            : addTableDesignerCheckConstraint(draft, seed, getTableDesignerContext());

        if (drawer.editingConstraintId) {
            state.tableDesigner.draft = updateTableDesignerConstraintField(
                state.tableDesigner.draft,
                'check',
                drawer.editingConstraintId,
                'presetId',
                editor.presetId,
                getTableDesignerContext(),
            );
            state.tableDesigner.draft = updateTableDesignerConstraintField(
                state.tableDesigner.draft,
                'check',
                drawer.editingConstraintId,
                'presetFields',
                editor.presetFields,
                getTableDesignerContext(),
            );
            state.tableDesigner.draft = updateTableDesignerConstraintField(
                state.tableDesigner.draft,
                'check',
                drawer.editingConstraintId,
                'source',
                editor.presetId ? 'preset' : 'user',
                getTableDesignerContext(),
            );
        }

        rememberDesignerDraft();
        state.tableDesigner.constraintsDrawer = {
            ...drawer,
            editingConstraintId: '',
            editor: null,
        };
        emitChange();
        return true;
    } catch (error) {
        if (state.tableDesigner.draft !== draft || state.tableDesigner.constraintsDrawer !== pendingDrawer) return false;
        state.tableDesigner.constraintsDrawer = {
            ...drawer,
            editor: {
                ...editor,
                validating: false,
                error: normalizeError(error),
            },
        };
        emitChange();
        return false;
    }
}

export function removeCurrentTableDesignerCheckConstraint(constraintId) {
    if (!state.tableDesigner.draft) {
        return;
    }

    state.tableDesigner.draft = removeTableDesignerCheckConstraint(
        state.tableDesigner.draft,
        constraintId,
        getTableDesignerContext(),
    );
    rememberDesignerDraft();
    emitChange();
}

export function addCurrentTableDesignerColumn() {
    if (!state.tableDesigner.draft) {
        return null;
    }

    const previousColumnIds = new Set(state.tableDesigner.draft.columns.map(column => column.id));
    state.tableDesigner.draft = addTableDesignerColumn(state.tableDesigner.draft, getTableDesignerContext());
    rememberDesignerDraft();
    emitChange();

    const nextColumn = state.tableDesigner.draft.columns.find(column => !previousColumnIds.has(column.id));

    return nextColumn?.id ?? null;
}

function confirmTableDraftDiscard(workspace, name, replacementName = '') {
    const entry = workspace.drafts.get(name);
    if (!entry || finishDiscardTableDraft || workspace.saving) return false;
    const previousModal = state.modal;
    const version = routeLoadVersion;
    return new Promise(resolve => {
        finishDiscardTableDraft = discard => {
            finishDiscardTableDraft = null;
            state.modal = previousModal;
            const confirmed = discard && version === routeLoadVersion && workspace === designerWorkspace() &&
                workspace.drafts.get(name) === entry;
            emitChange();
            resolve(confirmed);
        };
        openModal('discard-table-draft', {
            tableName: entry.draft.tableName || name,
            importRowCount: entry.draft.importRows?.length ?? 0,
            replacementName,
        });
    });
}

export function confirmDiscardTableDraft() {
    if (state.modal?.kind === 'discard-table-draft') finishDiscardTableDraft?.(true);
}

export async function discardCurrentTableDraft() {
    if (!activeDesignerDraft) return;
    const { workspace, name } = activeDesignerDraft;
    if (!await confirmTableDraftDiscard(workspace, name)) return;
    workspace.drafts.delete(name);
    await refreshCurrentRoute();
}

async function queueTableDesignerDraft(imported) {
    const workspace = designerWorkspace();
    if (!workspace || workspace.saving) return null;
    if (workspace.drafts.has(null) &&
        !await confirmTableDraftDiscard(workspace, null, imported.draft.tableName || imported.draft.importSourceFileName)) {
        return null;
    }
    workspace.drafts.set(null, { draft: imported.draft });
    workspace.selected = null;
    return imported;
}

function queueTableDuplicate(result, fileName, sourceName) {
    const context = getTableDesignerContext();
    if (!context.catalogTables.length) context.catalogTables = state.dataBrowser.tables;
    const imported = createTableDesignerDraftFromDuplicate({ result, fileName, sourceName }, context);
    return queueTableDesignerDraft(imported);
}

export async function queueTableDesignerImport(fileName, text, options = {}) {
    const format = String(options.format ?? '').trim().toLowerCase();

    try {
        const imported = createTableDesignerDraftFromImport(
            { fileName, text, format },
            {
                ...getTableDesignerContext(),
                ...(options.context ?? {}),
            },
        );

        return queueTableDesignerDraft(imported);
    } catch (error) {
        if (options.throwOnError) {
            throw error;
        }

        pushToast(error?.message || 'Data import failed.', 'alert');
        return null;
    }
}

export function queueTableDesignerCsvImport(fileName, csvText, options = {}) {
    return queueTableDesignerImport(fileName, csvText, { ...options, format: 'csv' });
}

export function removeCurrentTableDesignerColumn(columnId) {
    if (!state.tableDesigner.draft) {
        return;
    }

    state.tableDesigner.draft = removeTableDesignerColumn(
        state.tableDesigner.draft,
        columnId,
        getTableDesignerContext(),
    );
    rememberDesignerDraft();
    emitChange();
}

export async function saveCurrentTableDesignerDraft() {
    const active = activeDesignerDraft;
    const { draft } = state.tableDesigner;
    if (!active || active.workspace !== designerWorkspace() || active.workspace.saving ||
        active.conflict || !draft?.canSave || state.connections.loading) return null;

    const { workspace, name } = active;
    const submitted = workspace.drafts.get(name);
    const isCurrent = () => active === activeDesignerDraft && workspace === designerWorkspace() &&
        draft === state.tableDesigner.draft;
    state.tableDesigner.saving = true;
    state.tableDesigner.saveError = null;
    workspace.saving = api.saveTableDesignerDraft({ draft, databaseKey: state.connections.active.id });
    emitChange();

    try {
        const response = await workspace.saving;
        scheduleDatabaseStatusRefresh();
        const savedName = response.data?.savedTableName;
        if (!savedName) throw new Error('The server did not confirm the table save.');
        if (submitted !== workspace.drafts.get(name)) return null;
        workspace.drafts.delete(name);
        if (workspace.selected === name) workspace.selected = savedName;
        if (!isCurrent()) return null;
        state.tableDesigner.tables = response.data?.tables ?? state.tableDesigner.tables;
        showDesignerDraft(workspace, savedName, response.data.draft);
        pushToast(response.message || 'Table schema saved.', 'success');
        return savedName;
    } catch (error) {
        if (isCurrent()) state.tableDesigner.saveError = normalizeError(error);
        return null;
    } finally {
        workspace.saving = null;
        if (workspace === designerWorkspace()) state.tableDesigner.saving = false;
        emitChange();
    }
}

export function updateCurrentMediaTaggingField(field, value) {
    const nextDraft = normalizeMediaTaggingDraft(state.mediaTagging.draft ?? createEmptyMediaTaggingDraft());
    const normalizedField = String(field ?? '').trim();

    if (!normalizedField || !Object.prototype.hasOwnProperty.call(nextDraft, normalizedField)) {
        return;
    }

    nextDraft[normalizedField] =
        normalizedField === 'untaggedQuery' || normalizedField === 'taggedQuery'
            ? String(value ?? '')
            : String(value ?? '').trim();

    if (['tagTable', 'mediaTable', 'pathColumn', 'taggedColumn', 'mappingTable'].includes(normalizedField)) {
        state.mediaTagging.skippedMediaKeys = [];
    }

    if (normalizedField === 'mediaTable') {
        const table = state.mediaTagging.schemaTables.find(candidate => candidate.name === nextDraft.mediaTable);
        nextDraft.pathColumn = table?.pathCandidates?.length === 1 ? table.pathCandidates[0] : '';
        nextDraft.taggedColumn = table?.booleanCandidates?.length === 1 ? table.booleanCandidates[0] : '';
    }

    if (['mediaTable', 'pathColumn', 'taggedColumn'].includes(normalizedField)) {
        nextDraft.untaggedQuery = '';
        nextDraft.taggedQuery = '';
        state.mediaTagging.selectedTagKeys = [];
    }

    if (normalizedField === 'tagTable') {
        state.mediaTagging.selectedTagKeys = [];
        state.mediaTagging.tagFormValues = {};
    }

    if (normalizedField === 'mappingTable') {
        state.mediaTagging.selectedTagKeys = [];
    }

    state.mediaTagging.draft = nextDraft;
    state.mediaTagging.error = null;
    emitChange();
}

export function updateCurrentMediaTaggingTagFormField(field, value) {
    const normalizedField = String(field ?? '').trim();

    if (!normalizedField) {
        return;
    }

    const nextValues = {
        ...state.mediaTagging.tagFormValues,
        [normalizedField]: value,
    };

    if (normalizedField === 'isParentTag' && value) {
        nextValues.parentTagId = '';
    }

    state.mediaTagging.tagFormValues = nextValues;
    state.mediaTagging.error = null;
    emitChange();
}

export function toggleCurrentMediaTagSelection(tagKey, value, options = {}) {
    const normalizedKey = String(tagKey ?? '');

    if (!normalizedKey) {
        return;
    }

    const selectedSet = new Set(state.mediaTagging.selectedTagKeys);

    if (value) {
        selectedSet.add(normalizedKey);
    } else {
        selectedSet.delete(normalizedKey);
    }

    state.mediaTagging.selectedTagKeys = Array.from(selectedSet);

    if (options.notify !== false) {
        emitChange();
    }
}

export function setMediaTaggingWorkflowMediaDetailsVisible(value, options = {}) {
    const nextValue = Boolean(value);

    if (state.mediaTagging.workflowMediaDetailsVisible === nextValue) {
        return;
    }

    state.mediaTagging.workflowMediaDetailsVisible = nextValue;
    storeBoolean(UI_PREFERENCE_STORAGE_KEYS.mediaTaggingViewerVisible, nextValue);

    if (options.notify !== false) {
        emitChange();
    }
}

export function setMediaTaggingWorkflowMediaRotationDegrees(value, options = {}) {
    const nextValue = normalizeMediaTaggingRotationDegrees(value);

    if (state.mediaTagging.workflowMediaRotationDegrees === nextValue) {
        return;
    }

    state.mediaTagging.workflowMediaRotationDegrees = nextValue;

    if (options.notify !== false) {
        emitChange();
    }
}

export async function refreshMediaTaggingPreview() {
    return previewMediaTaggingDraft({
        keepSelectedTags: true,
    });
}

export async function resetMediaTaggingQueriesToDefault() {
    state.mediaTagging.draft = {
        ...normalizeMediaTaggingDraft(state.mediaTagging.draft ?? createEmptyMediaTaggingDraft()),
        untaggedQuery: '',
        taggedQuery: '',
    };
    emitChange();

    return previewMediaTaggingDraft({
        keepSelectedTags: false,
    });
}

export async function saveCurrentMediaTaggingConfig() {
    state.mediaTagging.saving = true;
    state.mediaTagging.error = null;
    emitChange();

    try {
        const response = await api.saveMediaTaggingConfig({
            config: state.mediaTagging.draft ?? createEmptyMediaTaggingDraft(),
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });

        applyMediaTaggingResponse(response.data ?? null, {
            keepSelectedTags: true,
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        pushToast(response.message || 'Media tagging configuration saved.', 'success');
        return response.data ?? null;
    } catch (error) {
        state.mediaTagging.error = normalizeError(error);
        syncDismissedMediaTaggingIssues();
        emitChange();
        return null;
    } finally {
        state.mediaTagging.saving = false;
        emitChange();
    }
}

export async function submitCreateMediaTaggingTagTable() {
    if (state.modal?.kind !== 'create-media-tagging-tag-table') {
        return null;
    }

    startModalSubmission();

    try {
        const response = await api.createMediaTaggingTagTable({
            config: state.mediaTagging.draft ?? createEmptyMediaTaggingDraft(),
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        scheduleDatabaseStatusRefresh();

        applyMediaTaggingResponse(response.data ?? null, {
            keepSelectedTags: true,
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        invalidateDatabaseCaches({ preserveMediaTaggingState: true });
        closeModalInternal();
        pushToast(response.message || 'Tag table created.', 'success');
        emitChange();
        return response.data ?? null;
    } catch (error) {
        withModalError(error);
        return null;
    }
}

export async function submitCreateMediaTaggingMappingTable() {
    if (state.modal?.kind !== 'create-media-tagging-mapping-table' || state.mediaTagging.mappingSelection?.defaultSqlWarning) {
        return null;
    }

    startModalSubmission();

    try {
        const response = await api.createMediaTaggingMappingTable({
            config: state.mediaTagging.draft ?? createEmptyMediaTaggingDraft(),
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        scheduleDatabaseStatusRefresh();

        applyMediaTaggingResponse(response.data ?? null, {
            keepSelectedTags: true,
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        invalidateDatabaseCaches({ preserveMediaTaggingState: true });
        closeModalInternal();
        pushToast(response.message || 'Mapping table created.', 'success');
        emitChange();
        return response.data ?? null;
    } catch (error) {
        withModalError(error);
        return null;
    }
}

export async function createCurrentMediaTag() {
    state.mediaTagging.creatingTag = true;
    state.mediaTagging.error = null;
    emitChange();

    try {
        const response = await api.createMediaTag({
            config: state.mediaTagging.draft ?? createEmptyMediaTaggingDraft(),
            values: state.mediaTagging.tagFormValues ?? {},
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        scheduleDatabaseStatusRefresh();

        applyMediaTaggingResponse(response.data ?? null, {
            resetTagForm: true,
            keepSelectedTags: true,
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        pushToast(response.message || 'Tag created.', 'success');
        return response.data ?? null;
    } catch (error) {
        state.mediaTagging.error = normalizeError(error);
        syncDismissedMediaTaggingIssues();
        emitChange();
        return null;
    } finally {
        state.mediaTagging.creatingTag = false;
        emitChange();
    }
}

export async function removeCurrentMediaTag(tagKey) {
    const normalizedTagKey = String(tagKey ?? '');

    if (!normalizedTagKey) {
        return null;
    }

    state.mediaTagging.removingTagKey = normalizedTagKey;
    state.mediaTagging.error = null;
    emitChange();

    try {
        const response = await api.deleteMediaTag({
            config: state.mediaTagging.draft ?? createEmptyMediaTaggingDraft(),
            tagKey: normalizedTagKey,
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        scheduleDatabaseStatusRefresh();

        applyMediaTaggingResponse(response.data ?? null, {
            keepSelectedTags: true,
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        pushToast(response.message || 'Tag removed.', 'success');
        return response.data ?? null;
    } catch (error) {
        state.mediaTagging.error = normalizeError(error);
        syncDismissedMediaTaggingIssues();
        emitChange();
        return null;
    } finally {
        if (state.mediaTagging.removingTagKey === normalizedTagKey) {
            state.mediaTagging.removingTagKey = null;
        }
        emitChange();
    }
}

export async function skipCurrentMediaTaggingItem() {
    const currentItem = state.mediaTagging.workflow?.currentItem ?? null;

    if (!currentItem) {
        return null;
    }

    state.mediaTagging.applying = true;
    state.mediaTagging.error = null;
    emitChange();

    try {
        const response = await api.skipMediaTagging({
            config: state.mediaTagging.draft ?? createEmptyMediaTaggingDraft(),
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
            currentItemKey: currentItem.key,
        });

        state.mediaTagging.selectedTagKeys = [];
        applyMediaTaggingResponse(response.data ?? null, {
            keepSelectedTags: false,
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        pushToast(response.message || 'Media item skipped and marked tagged.', 'success');
        return response.data ?? null;
    } catch (error) {
        state.mediaTagging.error = normalizeError(error);
        syncDismissedMediaTaggingIssues();
        emitChange();
        return null;
    } finally {
        state.mediaTagging.applying = false;
        emitChange();
    }
}

export async function resetSkippedMediaTaggingItems() {
    state.mediaTagging.skippedMediaKeys = [];
    state.mediaTagging.selectedTagKeys = [];
    emitChange();

    return previewMediaTaggingDraft({
        keepSelectedTags: false,
        resetSkippedMediaKeys: true,
    });
}

export async function applyCurrentMediaTaggingSelection() {
    const currentItem = state.mediaTagging.workflow?.currentItem ?? null;

    if (!currentItem) {
        pushToast('No current media item is loaded.', 'alert');
        return null;
    }

    state.mediaTagging.applying = true;
    state.mediaTagging.error = null;
    emitChange();

    try {
        const response = await api.applyMediaTagging({
            config: state.mediaTagging.draft ?? createEmptyMediaTaggingDraft(),
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
            currentItemKey: currentItem.key,
            selectedTagKeys: state.mediaTagging.selectedTagKeys,
            markTagged: true,
        });
        scheduleDatabaseStatusRefresh();

        applyMediaTaggingResponse(response.data ?? null, {
            keepSelectedTags: false,
            skippedMediaKeys: state.mediaTagging.skippedMediaKeys,
        });
        pushToast(response.message || 'Media item tagged.', 'success');
        return response.data ?? null;
    } catch (error) {
        state.mediaTagging.error = normalizeError(error);
        syncDismissedMediaTaggingIssues();
        emitChange();
        return null;
    } finally {
        state.mediaTagging.applying = false;
        emitChange();
    }
}

export function dismissMediaTaggingIssue(issueKey) {
    const normalizedKey = String(issueKey ?? '').trim();

    if (!normalizedKey) {
        return;
    }

    if ((state.mediaTagging.dismissedIssueKeys ?? []).includes(normalizedKey)) {
        return;
    }

    state.mediaTagging.dismissedIssueKeys = [...(state.mediaTagging.dismissedIssueKeys ?? []), normalizedKey];
    emitChange();
}

function resetDataPanels(mode) {
    const browser = state.dataBrowser;
    if (mode !== browser.mode) browser.newSheetRow = null;
    browser.mode = mode;
    browser.tablesVisible = !browser.compact && browser.tablesVisibleByMode[mode] !== false;
    browser.filterVisible = false;
}

export function setDataBrowserCompact(compact) {
    const browser = state.dataBrowser;
    if (browser.compact === compact) return;
    browser.compact = compact;
    resetDataPanels(browser.mode);
    if (state.route.name === 'data') emitChange();
}

export function setDataMode(mode) {
    if (!['browse', 'sheets'].includes(mode) || state.dataBrowser.mode === mode) return;
    resetDataPanels(mode);
    state.dataBrowser.editingCell = null;
    clearDataBrowserRowSelectionState();
    state.dataBrowser.saveError = null;
    emitChange();
}

export async function selectDataTable(tableName) {
    const browser = state.dataBrowser;

    if (!tableName || !browser.tables.some(table => table.name === tableName)) {
        return false;
    }

    const closeList = browser.compact && browser.tablesVisible;
    if (closeList) browser.tablesVisible = false;
    if (browser.selectedTable === tableName && browser.table?.name === tableName) {
        if (closeList) emitChange();
        return true;
    }

    browser.filterVisible = false;
    rememberDataTable(tableName);
    browser.error = null;
    browser.loading = false;
    browser.pendingOpenRow = null;
    browser.page = 1;
    browser.editingCell = null;
    resetDataBrowserSort();
    resetDataBrowserSearch();
    clearDataBrowserRowSelectionState();
    browser.saveError = null;
    emitChange();
    await loadDataTable(++routeLoadVersion);
    return browser.table?.name === tableName;
}

function createDataCellDraft(row, rowIndex, columnName) {
    return {
        // A draft may outlive its cached page, including during PATCH.
        originalRow: row,
        rowIndex,
        columnName,
        identity: row.__identity,
        value: String(row[columnName] ?? ''),
        edited: false,
    };
}

export function startDataCellEdit(rowIndex, columnName) {
    const browser = state.dataBrowser;
    const index = Number(rowIndex);
    const row = sheetRow(browser.table, index);
    if (browser.mode !== 'sheets' || sheetRowActions(state).busy ||
        !Number.isInteger(index) || !row || getDataCellReadonlyReason(state, row, columnName)) return false;
    if (hasPendingSheetEdit()) return false;
    browser.editingCell = createDataCellDraft(row, index, columnName);
    emitChange();
    return true;
}

export function updateDataCellDraft(value) {
    const { editingCell, savingCell } = state.dataBrowser;
    if (!editingCell || savingCell) return;
    const nextValue = String(value);
    if (nextValue === editingCell.value) return;
    editingCell.value = nextValue;
    editingCell.edited = true;
}

export function cancelDataCellEdit() {
    if (state.dataBrowser.savingCell) return;
    state.dataBrowser.editingCell = null;
    emitChange();
}

export async function commitDataCellEdit(direction = 0, { setNull = false } = {}) {
    const browser = state.dataBrowser;
    const cell = browser.editingCell;
    const table = browser.table;
    const row = cell?.originalRow;
    if (!cell || !table || browser.savingCell || browser.mode !== 'sheets' || browser.tableLoading ||
        getDataCellReadonlyReason(state, row, cell.columnName) ||
        (setNull && !isNullableDataColumn(table, cell.columnName))) return false;
    const version = routeLoadVersion;
    const connectionId = state.connections.active?.id;
    const tableName = browser.selectedTable;
    const isCurrent = () => version === routeLoadVersion && browser.table === table &&
        browser.selectedTable === tableName && state.connections.active?.id === connectionId;
    const step = Math.sign(direction);
    // Tab can reach a page boundary before scroll prefetch completes, or
    // originate in a draft whose original page has already been evicted.
    if (step && table.rowCount > SHEET_BATCH_SIZE && !getAdjacentDataCell(state, cell, step)) {
        browser.savingCell = { rowIndex: cell.rowIndex, columnName: cell.columnName, navigating: true };
        try {
            if (!sheetRow(table, cell.rowIndex)) await loadMoreDataSheets(cell.rowIndex);
            if (!isCurrent() || browser.editingCell !== cell) return false;
            const neighbor = cell.rowIndex + step;
            if (!getAdjacentDataCell(state, cell, step) && neighbor >= 0 && neighbor < table.rowCount &&
                !sheetRow(table, neighbor)) await loadMoreDataSheets(neighbor);
            if (!isCurrent() || browser.editingCell !== cell) return false;
        } finally {
            browser.savingCell = null;
        }
    }
    const advance = () => {
        if (browser.editingCell !== cell) return;
        const next = step && areRowIdentitiesEqual(sheetRow(table, cell.rowIndex)?.__identity, cell.identity)
            ? getAdjacentDataCell(state, cell, step) : null;
        browser.editingCell = next ? createDataCellDraft(sheetRow(table, next.rowIndex), next.rowIndex, next.columnName) : null;
    };
    // NULL starts with an empty input. Only an explicit edit can turn it into empty text.
    const current = row[cell.columnName];
    const unchanged = setNull ? current === null : !cell.edited || (current !== null && String(current) === cell.value);
    if (unchanged) {
        advance();
        emitChange();
        return true;
    }
    browser.savingCell = { rowIndex: cell.rowIndex, columnName: cell.columnName };
    emitChange();
    try {
        const response = await api.updateDataTableRow(tableName, {
            connectionId,
            identity: cell.identity,
            values: { [cell.columnName]: setNull ? null : cell.value },
        });
        scheduleDatabaseStatusRefresh();
        if (!isCurrent()) return false;
        const updated = response.data.row;
        const affectsSelection = [table.filter?.column, table.sort?.column]
            .some(column => column && row[column] !== updated[column]);
        // An older read must never overwrite the newly committed value.
        if (sheetRequest?.table === table) stopSheetRequest();
        const local = findDataBrowserRowIndexByIdentity(table.rows, cell.identity);
        if (local >= 0) table.rows[local] = updated;
        browser.sheetRevision++;
        advance();
        if (affectsSelection) {
            // SQLite decides membership and ordering, including generated values and collations.
            const next = browser.editingCell;
            const refresh = ++routeLoadVersion;
            await loadDataTable(refresh, { sheetOffset: table.offset, sheetRange: table.rows.length });
            if (refresh !== routeLoadVersion || !browser.table || browser.mode !== 'sheets') return true;
            if (table.filter && browser.table.rowCount < table.rowCount) {
                pushToast('Row saved. It no longer matches the filter.', 'muted');
            }
            if (next) {
                const index = findDataBrowserRowIndexByIdentity(browser.table.rows, next.identity);
                if (index >= 0) browser.editingCell = createDataCellDraft(
                    browser.table.rows[index], browser.table.offset + index, next.columnName,
                );
            }
        }
        return true;
    } catch (error) {
        // No optimistic mutation: a rejected update keeps the original SQLite row intact.
        if (isCurrent() && browser.editingCell === cell) browser.editingCell = null;
        pushToast(normalizeError(error).message, 'alert');
        return false;
    } finally {
        browser.savingCell = null;
        emitChange();
    }
}

export function selectDataRow(index, options = {}) {
    if (state.dataBrowser.mode === 'sheets' || state.dataBrowser.tableLoading) return;
    const numericIndex = Number(index);

    if (!Number.isInteger(numericIndex) || numericIndex < 0) {
        return;
    }

    state.dataBrowser.selectedRowIndex = numericIndex;
    state.dataBrowser.selectedRow = null;
    state.dataBrowser.saveError = null;

    if (options.notify !== false) {
        emitChange();
    }
}

export function openDataRowByIdentity(tableName, identity) {
    const normalizedTableName = String(tableName ?? '').trim();

    if (!normalizedTableName || !identity) {
        return false;
    }

    state.dataBrowser.mode = 'browse';
    state.dataBrowser.editingCell = null;
    state.dataBrowser.pendingOpenRow = {
        tableName: normalizedTableName,
        identity,
    };
    clearDataBrowserRowSelectionState();
    state.dataBrowser.saveError = null;
    return true;
}

export function preserveCurrentDataRowSelectionForReload() {
    const tableName = state.dataBrowser.selectedTable ?? state.dataBrowser.table?.name ?? '';
    const row = getSelectedDataBrowserRow();
    const rowIndex = typeof state.dataBrowser.selectedRowIndex === 'number' ? state.dataBrowser.selectedRowIndex : null;

    if (!tableName || !row) {
        return false;
    }

    state.dataBrowser.pendingOpenRow = {
        tableName,
        identity: row.__identity ?? null,
        rowIndex,
    };
    clearDataBrowserRowSelectionState();
    state.dataBrowser.saveError = null;
    return true;
}

export function selectEditorRow(index) {
    const numericIndex = Number(index);

    if (!Number.isInteger(numericIndex) || numericIndex < 0 || !canEditQueryResult()) {
        return;
    }

    state.editor.selectedRowIndex = numericIndex;
    state.editor.saveError = null;
    emitChange();
}

export function clearEditorRowSelection() {
    if (state.editor.selectedRowIndex === null) {
        return;
    }

    state.editor.selectedRowIndex = null;
    state.editor.saveError = null;
    emitChange();
}

export function clearDataRowSelection(options = {}) {
    if (state.dataBrowser.selectedRowIndex === null && !state.dataBrowser.selectedRow) {
        return;
    }

    clearDataBrowserRowSelectionState();
    state.dataBrowser.saveError = null;

    if (options.notify !== false) {
        emitChange();
    }
}

async function reloadDataTableForFilterChange() {
    if (state.route.name === 'data' && state.dataBrowser.selectedTable) {
        await loadDataTable(++routeLoadVersion);
    }
}

function hasPendingSheetEdit() {
    if (!state.dataBrowser.editingCell?.edited) return false;
    pushToast('Save the cell with Enter or cancel with Escape first.', 'alert');
    return true;
}

export async function clearDataFilter() {
    const browser = state.dataBrowser;
    if (!browser.table?.filter || browser.tableLoading || browser.savingCell ||
        (browser.mode === 'sheets' && sheetRowActions(state).busy) || hasPendingSheetEdit()) return false;
    const tableName = browser.selectedTable;
    await setDataSearchQuery('');
    return state.route.name === 'data' && browser.table?.name === tableName && !browser.table.filter;
}

export async function setDataSearchQuery(query, { debounce = false } = {}) {
    const nextQuery = String(query ?? '');
    const browser = state.dataBrowser;

    if (browser.searchQuery === nextQuery && (debounce || dataSearchTimer === null)) {
        return;
    }

    const waiting = dataSearchTimer !== null;
    stopBrowseRequest();
    browser.searchQuery = nextQuery;
    browser.page = 1;
    clearDataBrowserRowSelectionState();
    browser.saveError = null;
    if (debounce && nextQuery.trim() && state.route.name === 'data' && browser.mode === 'browse') {
        // Invalidate even a response already queued by fetch during the typing pause.
        const version = ++routeLoadVersion;
        browser.loading = false;
        browser.tableLoading = true;
        dataSearchTimer = setTimeout(() => {
            dataSearchTimer = null;
            if (version === routeLoadVersion) void reloadDataTableForFilterChange();
        }, 200);
        if (!waiting) emitChange();
        return;
    }
    await reloadDataTableForFilterChange();
}

export async function setDataSearchColumn(columnName) {
    const nextColumnName = String(columnName ?? '');

    if (state.dataBrowser.searchColumn === nextColumnName) {
        return;
    }

    state.dataBrowser.searchColumn = nextColumnName;
    state.dataBrowser.filterOperator = normalizeDataFilterOperatorForColumn(
        state.dataBrowser.filterOperator,
        nextColumnName,
    );
    if (!state.dataBrowser.searchQuery.trim() && !state.dataBrowser.table?.filter) {
        emitChange();
        return;
    }
    state.dataBrowser.page = 1;
    clearDataBrowserRowSelectionState();
    state.dataBrowser.saveError = null;
    emitChange();
    await reloadDataTableForFilterChange();
}

export async function setDataFilterOperator(operator) {
    const nextOperator = String(operator ?? '=').trim();

    if (!DATA_FILTER_OPERATORS.has(nextOperator) || state.dataBrowser.filterOperator === nextOperator) {
        return;
    }

    state.dataBrowser.filterOperator = nextOperator;
    if (!state.dataBrowser.searchQuery.trim() && !state.dataBrowser.table?.filter) {
        emitChange();
        return;
    }
    state.dataBrowser.page = 1;
    clearDataBrowserRowSelectionState();
    state.dataBrowser.saveError = null;
    emitChange();
    await reloadDataTableForFilterChange();
}

export function toggleDataTablesPanel() {
    const browser = state.dataBrowser;
    browser.tablesVisible = !browser.tablesVisible;
    // The compact table chooser is temporary. Keep the two desktop preferences intact.
    if (browser.compact) {
        emitChange();
        return;
    }
    const mode = browser.mode === 'sheets' ? 'sheets' : 'browse';
    const storageKey = mode === 'sheets'
        ? UI_PREFERENCE_STORAGE_KEYS.dataSheetsTablesVisible
        : UI_PREFERENCE_STORAGE_KEYS.dataTablesVisible;
    browser.tablesVisibleByMode[mode] = browser.tablesVisible;
    storeBoolean(storageKey, browser.tablesVisible);
    emitChange();
}

export function toggleDataFilter() {
    const browser = state.dataBrowser;
    if (!browser.compact || browser.mode !== 'browse' || !browser.table) return;
    browser.filterVisible = !browser.filterVisible;
    emitChange();
}

export async function setDataPage(page) {
    if (state.dataBrowser.tableLoading) return;
    const numericPage = Number(page);

    if (!Number.isInteger(numericPage) || numericPage < 1) {
        return;
    }

    if (numericPage === state.dataBrowser.page) {
        return;
    }

    state.dataBrowser.page = numericPage;
    clearDataBrowserRowSelectionState();
    state.dataBrowser.saveError = null;
    emitChange();

    if (state.route.name === 'data' && state.dataBrowser.selectedTable) {
        await loadDataTable(++routeLoadVersion);
    }
}

export async function loadMoreDataSheets(index, { onError } = {}) {
    const browser = state.dataBrowser;
    const table = browser.table;
    if (state.route.name !== 'data' || browser.mode !== 'sheets' || !table ||
        browser.tableLoading || browser.sheetInsertingRow || browser.selectedTable !== table.name) return false;

    const target = index ?? (table.offset + table.rows.length);
    if (!Number.isInteger(target) || target < 0 || target >= table.rowCount || sheetRow(table, target)) return false;
    const offset = sheetPageStart(target);
    if (sheetRequest?.table === table && sheetRequest.offset === offset) return sheetRequest.pending;
    sheetRequest?.controller.abort();

    const controller = new AbortController();
    const version = routeLoadVersion;
    const connectionId = state.connections.active?.id;
    const current = () => !controller.signal.aborted && version === routeLoadVersion &&
        state.route.name === 'data' && browser.mode === 'sheets' && browser.table === table &&
        browser.selectedTable === table.name && state.connections.active?.id === connectionId;
    const readPage = start => api.getDataTable(table.name, {
        connectionId,
        limit: SHEET_BATCH_SIZE,
        offset: start,
        sortColumn: table.sort?.column,
        sortDirection: table.sort?.direction,
        filterColumn: table.filter?.column,
        filterOperator: table.filter?.operator,
        filterValue: table.filter?.value,
        signal: controller.signal,
    });

    async function fetchPage() {
        try {
            let { data } = await readPage(offset);
            if (!current()) return false;
            if (offset && !data.rows.length) {
                data = (await readPage(sheetPageStart(data.rowCount - 1))).data;
                if (!current()) return false;
            }
            // Keep the table object stable for a concurrent cell save.
            Object.assign(table, applyDataSheetLayout(mergeSheetPage(table, data)));
            browser.sheetsHasMore = table.offset + table.rows.length < table.rowCount;
            browser.sheetRevision++;
            return true;
        } catch (error) {
            if (current()) {
                onError?.();
                pushToast(normalizeError(error).message, 'alert');
            }
            return false;
        } finally {
            if (sheetRequest?.controller === controller) {
                sheetRequest = null;
                browser.sheetsLoadingMore = false;
                if (current()) emitChange();
            }
        }
    }

    browser.sheetsLoadingMore = true;
    const pending = fetchPage();
    sheetRequest = { table, offset, controller, pending };
    emitChange();
    return pending;
}

export async function sortDataTableByColumn(columnName) {
    const normalizedColumn = String(columnName ?? '').trim();
    if (state.dataBrowser.mode === 'sheets' && (sheetRowActions(state).busy || hasPendingSheetEdit())) return;

    if (!normalizedColumn || !state.dataBrowser.table?.columns?.includes(normalizedColumn)) {
        return;
    }

    state.dataBrowser.sortDirection = getNextSortDirection(
        state.dataBrowser.sortColumn,
        state.dataBrowser.sortDirection,
        normalizedColumn,
    );
    state.dataBrowser.sortColumn = normalizedColumn;
    state.dataBrowser.page = 1;
    clearDataBrowserRowSelectionState();
    state.dataBrowser.saveError = null;
    emitChange();

    if (state.route.name === 'data' && state.dataBrowser.selectedTable) {
        await loadDataTable(++routeLoadVersion);
    }
}

export function setDataSheetColumnWidth(columnName, width) {
    const browser = state.dataBrowser;
    const table = browser.table;
    const normalizedColumn = String(columnName ?? '').trim();
    if (browser.mode !== 'sheets' || !table?.columns?.includes(normalizedColumn)) return false;
    const normalizedWidth = normalizeDataSheetColumnWidth(width);
    const layout = readDataSheetLayout(table.name, table.columns);
    layout.widths[normalizedColumn] = normalizedWidth;
    browser.sheetColumnWidths = layout.widths;
    storeDataSheetLayout(table.name, layout);
    return normalizedWidth;
}

function getNextDataSheetColumnName(columns = []) {
    const names = new Set(columns.map(column => String(column).toLowerCase()));
    let index = 1;
    while (names.has(`column_${index}`)) index += 1;
    return `column_${index}`;
}

export async function insertDataSheetColumn(columnName, direction = 'right') {
    const browser = state.dataBrowser;
    const table = browser.table;
    const targetColumn = String(columnName ?? '').trim();
    if (browser.mode !== 'sheets' || !table || sheetRowActions(state).busy ||
        !table.columns?.includes(targetColumn) || state.connections.active?.readOnly || table.isShadow) return false;
    const newColumnName = getNextDataSheetColumnName(table.columns);
    browser.sheetSchemaChanging = true;
    emitChange();
    try {
        const response = await api.addDataTableColumn(table.name, { name: newColumnName });
        scheduleDatabaseStatusRefresh();
        const savedName = response.data?.columnName ?? newColumnName;
        const layout = readDataSheetLayout(table.name, table.columns);
        const targetIndex = Math.max(0, layout.order.indexOf(targetColumn));
        layout.order.splice(targetIndex + (direction === 'left' ? 0 : 1), 0, savedName);
        layout.widths[savedName] = DATA_SHEET_DEFAULT_COLUMN_WIDTH;
        storeDataSheetLayout(table.name, layout);
        pushToast(response.message || `Column ${savedName} added.`, 'success');
        await loadDataTable(++routeLoadVersion);
        return true;
    } catch (error) {
        pushToast(normalizeError(error).message, 'alert');
        return false;
    } finally {
        browser.sheetSchemaChanging = false;
        emitChange();
    }
}

export function openRenameDataSheetColumnModal(columnName) {
    const table = state.dataBrowser.table;
    const normalizedColumn = String(columnName ?? '').trim();
    if (state.dataBrowser.mode !== 'sheets' || sheetRowActions(state).busy || !table?.columns?.includes(normalizedColumn)) return;
    state.modal = {
        kind: 'rename-data-sheet-column',
        tableName: table.name,
        columnName: normalizedColumn,
        newColumnName: normalizedColumn,
        error: null,
        submitting: false,
    };
    emitChange();
}

export function openDeleteDataSheetColumnModal(columnName) {
    const table = state.dataBrowser.table;
    const normalizedColumn = String(columnName ?? '').trim();
    if (state.dataBrowser.mode !== 'sheets' || sheetRowActions(state).busy || !table?.columns?.includes(normalizedColumn)) return;
    state.modal = {
        kind: 'delete-data-sheet-column',
        tableName: table.name,
        columnName: normalizedColumn,
        error: null,
        submitting: false,
    };
    emitChange();
}

export async function submitRenameDataSheetColumn(newColumnName) {
    const modal = state.modal;
    if (modal?.kind !== 'rename-data-sheet-column') return false;
    const nextName = String(newColumnName ?? '').trim();
    if (!nextName) {
        modal.error = { message: 'Column name is required.' };
        emitChange();
        return false;
    }
    startModalSubmission();
    try {
        const response = await api.renameDataTableColumn(modal.tableName, modal.columnName, { name: nextName });
        scheduleDatabaseStatusRefresh();
        const layout = readDataSheetLayout(modal.tableName, state.dataBrowser.table?.columns ?? []);
        layout.order = layout.order.map(column => column === modal.columnName ? nextName : column);
        layout.widths[nextName] = layout.widths[modal.columnName] ?? DATA_SHEET_DEFAULT_COLUMN_WIDTH;
        delete layout.widths[modal.columnName];
        storeDataSheetLayout(modal.tableName, layout);
        if (state.dataBrowser.searchColumn === modal.columnName) state.dataBrowser.searchColumn = nextName;
        if (state.dataBrowser.sortColumn === modal.columnName) state.dataBrowser.sortColumn = nextName;
        if (state.dataBrowser.newSheetRow?.identity.columns?.includes(modal.columnName)) state.dataBrowser.newSheetRow = null;
        closeModalInternal();
        pushToast(response.message || `Column renamed to ${nextName}.`, 'success');
        await loadDataTable(++routeLoadVersion);
        return true;
    } catch (error) {
        withModalError(error);
        return false;
    }
}

export async function submitDeleteDataSheetColumn() {
    const modal = state.modal;
    if (modal?.kind !== 'delete-data-sheet-column') return false;
    startModalSubmission();
    try {
        const response = await api.deleteDataTableColumn(modal.tableName, modal.columnName);
        scheduleDatabaseStatusRefresh();
        const layout = readDataSheetLayout(modal.tableName, state.dataBrowser.table?.columns ?? []);
        layout.order = layout.order.filter(column => column !== modal.columnName);
        delete layout.widths[modal.columnName];
        storeDataSheetLayout(modal.tableName, layout);
        if (state.dataBrowser.searchColumn === modal.columnName) {
            resetDataBrowserSearch();
            state.dataBrowser.page = 1;
        }
        if (state.dataBrowser.sortColumn === modal.columnName) resetDataBrowserSort();
        closeModalInternal();
        pushToast(response.message || `Column ${modal.columnName} deleted.`, 'success');
        await loadDataTable(++routeLoadVersion);
        return true;
    } catch (error) {
        withModalError(error);
        return false;
    }
}

function currentSheetRange() {
    const { mode, table } = state.dataBrowser;
    return mode === 'sheets' && table ? { sheetOffset: table.offset, sheetRange: table.rows.length } : {};
}

function activeSheet(table, connectionId, version) {
    const browser = state.dataBrowser;
    return version === routeLoadVersion && state.route.name === 'data' && browser.mode === 'sheets' &&
        state.connections.active?.id === connectionId && browser.selectedTable === table.name;
}

export async function insertDataSheetRow() {
    const browser = state.dataBrowser;
    const table = browser.table;
    const version = routeLoadVersion;
    const connectionId = state.connections.active?.id;
    const { busy, insertReason } = sheetRowActions(state);
    if (!table || !connectionId || busy || insertReason || !activeSheet(table, connectionId, version) ||
        hasPendingSheetEdit()) return false;
    stopSheetRequest();
    browser.editingCell = null;
    browser.sheetInsertingRow = true;
    emitChange();
    try {
        const response = await api.insertDataTableRow(table.name, { connectionId });
        scheduleDatabaseStatusRefresh();
        if (browser.table !== table || !activeSheet(table, connectionId, version)) return false;

        // A default key may sort anywhere, including outside the cached pages.
        const identity = response.data?.row?.__identity;
        const keys = Object.values(identity?.values ?? {});
        const usable = keys.length && keys.every(value => typeof value === 'string' ||
            (Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))));
        browser.newSheetRow = usable
            ? { tableName: table.name, connectionId, identity } : null;
        const refresh = ++routeLoadVersion;
        await loadDataTable(refresh, currentSheetRange());
        if (!activeSheet(table, connectionId, refresh)) return false;
        if (!browser.table) {
            pushToast('Row added, but the table could not be refreshed.', 'alert');
        } else if (!browser.newSheetRow) {
            pushToast('Row added without a usable key. It cannot be opened directly.', 'muted');
        } else if (table.filter && browser.table.rowCount === table.rowCount) {
            pushToast('Row added outside the filter. Choose Show new row to open it.', 'muted');
        } else {
            pushToast(response.message || 'Row added.', 'success');
        }
        return true;
    } catch (error) {
        if (activeSheet(table, connectionId, version)) pushToast(normalizeError(error).message, 'alert');
        return false;
    } finally {
        browser.sheetInsertingRow = false;
        emitChange();
    }
}

export async function showNewSheetRow() {
    const browser = state.dataBrowser;
    const table = browser.table;
    const version = routeLoadVersion;
    const connectionId = state.connections.active?.id;
    const { identity, busy } = sheetRowActions(state);
    const current = () => browser.table === table && browser.newSheetRow?.identity === identity &&
        activeSheet(table, connectionId, version);
    if (!table || !identity || busy || !current() || hasPendingSheetEdit()) return false;
    browser.editingCell = null;
    browser.sheetOpeningRow = true;
    emitChange();
    try {
        const response = await api.getDataTableRow(table.name, { connectionId, identity });
        if (!current()) return false;
        const row = response.data?.row;
        if (!areRowIdentitiesEqual(row?.__identity, identity)) {
            browser.newSheetRow = null;
            pushToast('The new row could no longer be identified.', 'alert');
            return false;
        }
        browser.selectedRowIndex = null;
        browser.selectedRow = row;
        browser.saveError = null;
        return true;
    } catch (error) {
        if (current()) {
            if (error.status === 404) browser.newSheetRow = null;
            pushToast(normalizeError(error).message, 'alert');
        }
        return false;
    } finally {
        browser.sheetOpeningRow = false;
        emitChange();
    }
}

export async function setDataPageSize(pageSize) {
    const normalizedPageSize = normalizeDataPageSize(pageSize, state.dataBrowser.pageSize);

    if (normalizedPageSize === state.dataBrowser.pageSize) {
        return;
    }

    state.dataBrowser.pageSize = normalizedPageSize;
    storeDataPageSize(normalizedPageSize);
    state.dataBrowser.page = 1;
    clearDataBrowserRowSelectionState();
    state.dataBrowser.saveError = null;
    emitChange();

    if (state.route.name === 'data' && state.dataBrowser.selectedTable) {
        await loadDataTable(++routeLoadVersion);
    }
}

export async function submitDataRowDelete(rowIndex, options = {}) {
    const tableName = state.dataBrowser.selectedTable;
    const selected = resolveDataBrowserRowSelection(rowIndex, options.identity ?? null);
    const reportErrorToModal = Boolean(options.reportErrorToModal);

    if (!tableName || !selected.identity) {
        pushToast('The selected row could not be loaded.', 'alert');
        return null;
    }

    if (state.dataBrowser.table?.isShadow) {
        pushToast('Shadow tables are read-only in Tables.', 'alert');
        return null;
    }

    const shouldStepBackPage =
        selected.rowIndex !== null && (state.dataBrowser.table?.rows?.length ?? 0) <= 1 && state.dataBrowser.page > 1;

    state.dataBrowser.deleting = true;
    state.dataBrowser.saveError = null;
    emitChange();

    try {
        const response = await api.deleteDataTableRow(tableName, {
            connectionId: state.connections.active?.id,
            identity: selected.identity,
        });
        scheduleDatabaseStatusRefresh();

        if (shouldStepBackPage) {
            state.dataBrowser.page -= 1;
        }

        pushToast(response.message || 'Table row deleted.', 'success');
        if (tableName === state.dataBrowser.selectedTable && areRowIdentitiesEqual(sheetRowActions(state).identity, selected.identity)) {
            state.dataBrowser.newSheetRow = null;
        }
        await loadDataTable(++routeLoadVersion, currentSheetRange());
        clearDataBrowserRowSelectionState();
        return response.data;
    } catch (error) {
        if (reportErrorToModal) {
            withModalError(error);
        } else {
            state.dataBrowser.saveError = normalizeError(error);
            emitChange();
        }
        return null;
    } finally {
        state.dataBrowser.deleting = false;
        emitChange();
    }
}

export async function submitEditorRowDelete(rowIndex, options = {}) {
    const numericIndex = Number(rowIndex);
    const result = state.editor.result;
    const row = result?.rows?.[numericIndex];
    const tableName = result?.editing?.tableName ?? null;
    const reportErrorToModal = Boolean(options.reportErrorToModal);

    if (!tableName || !row?.__identity || !canEditQueryResult()) {
        pushToast('The selected query result row could not be loaded.', 'alert');
        return null;
    }

    state.editor.deleting = true;
    state.editor.saveError = null;
    emitChange();

    try {
        const response = await api.deleteDataTableRow(tableName, {
            connectionId: state.connections.active?.id,
            identity: row.__identity,
        });
        scheduleDatabaseStatusRefresh();
        const nextRows = [...(result.rows ?? [])];

        nextRows.splice(numericIndex, 1);
        state.editor.resultRevision++;
        state.editor.result = {
            ...result,
            rows: nextRows,
        };
        state.editor.selectedRowIndex = null;
        invalidateDatabaseCaches();
        pushToast(response.message || 'Query result row deleted.', 'success');
        emitChange();
        return response.data;
    } catch (error) {
        if (reportErrorToModal) {
            withModalError(error);
        } else {
            state.editor.saveError = normalizeError(error);
            emitChange();
        }
        return null;
    } finally {
        state.editor.deleting = false;
        emitChange();
    }
}

export async function submitDeleteRowConfirmation() {
    const modal = state.modal;

    if (modal?.kind !== 'delete-row' || modal.submitting) {
        return null;
    }
    if (modal.target === 'data' && !isCurrentRowReview(modal)) {
        withModalError(new Error('The table selection changed. Select the row again before deleting it.'));
        return null;
    }

    startModalSubmission();

    const result =
        modal.target === 'editor'
            ? await submitEditorRowDelete(modal.rowIndex, { reportErrorToModal: true })
            : await submitDataRowDelete(modal.rowIndex, {
                  reportErrorToModal: true,
                  identity: modal.identity ?? null,
              });

    if (result) {
        closeModalInternal();
    }

    return result;
}

function applyReviewedEditorRow(rowIndex, updatedRow) {
    const { result, resultSortColumn, resultSortDirection } = state.editor;
    const rows = [...result.rows];
    rows[rowIndex] = buildUpdatedEditorResultRow(rows[rowIndex], updatedRow, result.editing.columns ?? []);
    state.editor.resultRevision++;
    state.editor.result = {
        ...result,
        rows: sortEditorResultRows(rows, resultSortColumn, resultSortDirection),
    };
    state.editor.selectedRowIndex = null;
    invalidateDatabaseCaches();
}

export async function submitRowUpdatePreviewConfirmation() {
    const modal = state.modal;
    if (modal?.kind !== 'row-update-preview' || !modal.preview || modal.loading || modal.submitting) return null;
    if (!isCurrentRowReview(modal)) {
        closeModalInternal();
        pushToast('The selected row changed. Review it again before applying changes.', 'alert');
        return null;
    }

    startModalSubmission();
    try {
        const response = await api.updateDataTableRow(modal.tableName, {
            connectionId: modal.connectionId,
            identity: modal.identity,
            values: modal.values,
        });
        scheduleDatabaseStatusRefresh();
        if (isCurrentRowReview(modal)) {
            if (modal.target === 'editor') {
                applyReviewedEditorRow(modal.rowIndex, response.data.row);
            } else {
                clearDataBrowserRowSelectionState();
                await loadDataTable(++routeLoadVersion, currentSheetRange());
            }
        }
        if (state.modal === modal) closeModalInternal();
        pushToast(response.message || 'Row updated.', 'success');
        return response.data;
    } catch (error) {
        if (state.modal === modal) withModalError(error);
        return null;
    }
}

export async function saveCurrentQueryChartDraft() {
    if (state.modal?.kind !== 'chart-editor' || !state.modal.draft) {
        return null;
    }

    const analysis = getChartsResultAnalysis();

    if (!analysis) {
        state.modal.error = {
            code: 'RESULT_SET_REQUIRED',
            message: 'Reload the query result before saving a chart.',
        };
        emitChange();
        return null;
    }

    const validation = validateQueryChartConfig(state.modal.draft.chartType, state.modal.draft.config, analysis);

    if (!validation.valid) {
        state.modal.error = {
            code: 'VALIDATION_ERROR',
            message: validation.errors.join(' '),
        };
        emitChange();
        return null;
    }

    startModalSubmission();
    const draftMode = state.modal.draft.mode;

    const payload = {
        queryHistoryId: state.modal.draft.queryHistoryId,
        name: state.modal.draft.name,
        chartType: state.modal.draft.chartType,
        config: state.modal.draft.config,
        resultColumns: buildQueryChartResultColumns(analysis),
        tableVisible: state.modal.draft.tableVisible,
    };

    try {
        const response =
            state.modal.draft.mode === 'edit'
                ? await api.updateQueryHistoryChart(state.modal.draft.chartId, payload)
                : await api.createQueryHistoryChart(payload);
        const chart = response.data ?? null;

        if (chart) {
            upsertChartDetailItem(chart);
            closeModalInternal();
            pushToast(response.message || (draftMode === 'edit' ? 'Chart updated.' : 'Chart created.'), 'success');
            return chart;
        }

        closeModalInternal();
        return null;
    } catch (error) {
        withModalError(error);
        return null;
    }
}

export async function toggleQueryChartTableVisibility(chartId) {
    const chart = state.charts.detail?.charts?.find(entry => entry.id === Number(chartId)) ?? null;

    if (!chart) {
        pushToast('The selected chart could not be loaded.', 'alert');
        return null;
    }

    try {
        const response = await api.updateQueryHistoryChart(chart.id, {
            tableVisible: !chart.tableVisible,
        });

        upsertChartDetailItem(response.data ?? null);
        emitChange();
        return response.data ?? null;
    } catch (error) {
        pushToast(normalizeError(error)?.message || 'Chart update failed.', 'alert');
        return null;
    }
}

async function submitChartDeletion(kind) {
    const modal = state.modal;
    if (modal?.kind !== kind || modal.submitting || !modal.impact?.token) return false;
    if (state.connections.active?.id !== modal.databaseKey) {
        modal.impact = null;
        withModalError(new Error('The active database changed. Reload the page before deleting.'));
        return false;
    }

    startModalSubmission();
    try {
        const response = await chartDeletionTarget(modal).remove(modal.impact.token);
        if (state.connections.active?.id !== modal.databaseKey) return true;

        if (kind === 'delete-chart') {
            removeChartDetailItem(modal.chartId);
        } else {
            if (kind === 'clear-query-history') {
                resetQueryHistoryState({ preserveSearch: false });
                resetChartsState();
            } else {
                const id = Number(modal.historyId);
                if (state.editor.historyActiveId === id) state.editor.historyActiveId = null;
                if (state.editor.historySelectedId === id) clearQueryHistoryDetailState();
                if (state.charts.selectedHistoryId === id) resetChartsState();
                else state.charts.queries = state.charts.queries.filter(query => query.id !== id);
            }
            await refreshQueryHistoryState();
        }
        if (state.modal === modal) closeModalInternal();
        pushToast(response.message || 'Deletion complete.', 'muted');
        return true;
    } catch (error) {
        if (state.modal !== modal) return false;
        if (error.code === 'CHART_IMPACT_CHANGED') {
            await loadChartDeletionImpact(modal, error);
        } else {
            withModalError(error);
        }
        return false;
    }
}

export function submitDeleteChartConfirmation() {
    return submitChartDeletion('delete-chart');
}

export function submitDeleteQueryHistoryConfirmation() {
    return submitChartDeletion('delete-query-history');
}

export function submitClearQueryHistoryConfirmation() {
    return submitChartDeletion('clear-query-history');
}

function beginCurrentQueryExport(format, filename) {
    const { editor, connections } = state;
    if (editor.exportLoading || editor.executing || connections.resolvingTransaction) return null;
    const modal = state.modal?.kind === 'query-export' ? state.modal : null;
    const source = modal?.source ?? defaultQueryExportSource();
    if (!canUseQueryExportSource(source)) {
        reportCurrentQueryExportError(new Error('The selected export source is unavailable. Choose another source.'));
        return null;
    }

    const exportFilename = getCurrentQueryExportFilename(format, filename || modal?.filename, source);
    editor.exportLoading = true;
    if (modal) {
        modal.filename = exportFilename;
        modal.source = source;
        modal.submitting = true;
        modal.error = null;
    }
    emitChange();
    return { source, exportFilename, result: editor.result, sql: editor.sqlText, modal };
}

function reportCurrentQueryExportError(error) {
    if (state.modal?.kind === 'query-export') {
        withModalError(error);
        return;
    }

    state.editor.error = normalizeError(error);
    emitChange();
}

function finishCurrentQueryExport() {
    state.editor.exportLoading = false;
    if (state.modal?.kind === 'query-export') {
        state.modal.submitting = false;
    }
    emitChange();
}

export async function exportCurrentQueryFormat(format = 'csv', filename = '') {
    const normalizedFormat = String(format ?? 'csv').toLowerCase();
    const label = TEXT_EXPORT_FORMAT_LABELS[normalizedFormat] ?? TEXT_EXPORT_FORMAT_LABELS.csv;
    const request = beginCurrentQueryExport(normalizedFormat, filename);
    if (!request) return false;
    const { source, exportFilename, sql, result, modal } = request;

    try {
        if (source === 'run') {
            await api.downloadQueryExport(sql, normalizedFormat, { filename: exportFilename });
        } else if (normalizedFormat === 'parquet') {
            await api.downloadDisplayedParquet(displayedParquetPayload(result), exportFilename);
        } else {
            const file = displayedTextExport(result, normalizedFormat, state.settings.data.csvDelimiter);
            downloadTextFile({ ...file, filename: exportFilename });
        }
        if (modal && modal === state.modal) closeModalInternal();
        pushToast(`${label} export started.`, 'success');
        return true;
    } catch (error) {
        reportCurrentQueryExportError(error);
        return false;
    } finally {
        finishCurrentQueryExport();
    }
}

export async function duplicateCurrentQueryAsTable(filename = '') {
    const request = beginCurrentQueryExport('csv', filename);
    if (!request) return null;
    const { source, exportFilename, sql, result, modal } = request;

    try {
        const workspace = designerWorkspace();
        const version = routeLoadVersion;
        const displayed = source === 'displayed';
        const rows = displayed ? result : (await api.getQueryDuplicate(sql)).data;
        if (version !== routeLoadVersion || workspace !== designerWorkspace() || (modal && modal !== state.modal)) return null;
        const imported = await queueTableDuplicate(rows, exportFilename, displayed ? 'Displayed rows' : 'SQL query');
        if (!imported) return null;

        if (modal && modal === state.modal) closeModalInternal();
        pushToast(
            `Table draft created from ${imported.importedRowCount} row${imported.importedRowCount === 1 ? '' : 's'}.`,
            'success',
        );
        return imported;
    } catch (error) {
        reportCurrentQueryExportError(error);
        return null;
    } finally {
        finishCurrentQueryExport();
    }
}

export async function exportCurrentQueryCsv() {
    try {
        return await exportCurrentQueryFormat('csv');
    } catch (error) {
        state.editor.error = normalizeError(error);
        emitChange();
        return false;
    }
}

function getCurrentDataTableExportOptions({ filter, sort }, format = 'csv') {
    return {
        sortColumn: sort?.column,
        sortDirection: sort?.direction,
        filterColumn: filter?.column,
        filterOperator: filter?.operator,
        filterValue: filter?.value,
        format,
    };
}

function beginCurrentDataTableExport() {
    state.dataBrowser.exportLoading = true;
    if (state.modal?.kind === 'data-export') {
        state.modal.submitting = true;
        state.modal.error = null;
    }
    emitChange();
}

function reportCurrentDataTableExportError(error) {
    if (state.modal?.kind === 'data-export') {
        withModalError(error);
        return;
    }

    state.dataBrowser.error = normalizeError(error);
    emitChange();
}

function finishCurrentDataTableExport() {
    state.dataBrowser.exportLoading = false;
    if (state.modal?.kind === 'data-export') {
        state.modal.submitting = false;
    }
    emitChange();
}

export async function exportCurrentDataTableFormat(format = 'csv', filename = '') {
    const table = getExportableDataTable();
    if (!table) return false;
    const tableName = table.name;

    const normalizedFormat = String(format ?? 'csv').toLowerCase();
    const label = TEXT_EXPORT_FORMAT_LABELS[normalizedFormat] ?? TEXT_EXPORT_FORMAT_LABELS.csv;
    const exportFilename = getCurrentDataTableExportFilename(normalizedFormat, filename || state.modal?.filename);

    if (state.modal?.kind === 'data-export') {
        state.modal.filename = exportFilename;
    }

    beginCurrentDataTableExport();

    try {
        await api.downloadTableExport(tableName, {
            ...getCurrentDataTableExportOptions(table, normalizedFormat),
            filename: exportFilename,
        });
        closeModalInternal();
        pushToast(`${label} export started for ${tableName}.`, 'success');
        return true;
    } catch (error) {
        reportCurrentDataTableExportError(error);
        return false;
    } finally {
        finishCurrentDataTableExport();
    }
}

export async function duplicateCurrentDataTableAsTable(filename = '') {
    const table = getExportableDataTable();
    if (!table) return null;
    const tableName = table.name;

    const exportFilename = getCurrentDataTableExportFilename('csv', filename || state.modal?.filename);

    if (state.modal?.kind === 'data-export') {
        state.modal.filename = exportFilename;
    }

    beginCurrentDataTableExport();

    try {
        const workspace = designerWorkspace();
        const version = routeLoadVersion;
        const modal = state.modal;
        const response = await api.getTableDuplicate(tableName, getCurrentDataTableExportOptions(table));
        if (version !== routeLoadVersion || workspace !== designerWorkspace() || modal !== state.modal) return null;
        const imported = await queueTableDuplicate(response.data, exportFilename, tableName);
        if (!imported) return null;

        closeModalInternal();
        pushToast(
            `Table draft created from ${imported.importedRowCount} row${imported.importedRowCount === 1 ? '' : 's'}.`,
            'success',
        );
        return imported;
    } catch (error) {
        reportCurrentDataTableExportError(error);
        return null;
    } finally {
        finishCurrentDataTableExport();
    }
}

export async function exportCurrentDataTableCsv() {
    return exportCurrentDataTableFormat('csv');
}

export function sortEditorResultsByColumn(columnName) {
    const normalizedColumn = String(columnName ?? '').trim();
    const result = state.editor.result;

    if (!normalizedColumn || !result?.columns?.includes(normalizedColumn)) {
        return;
    }

    const nextDirection = getNextSortDirection(
        state.editor.resultSortColumn,
        state.editor.resultSortDirection,
        normalizedColumn,
    );

    state.editor.resultRevision++;
    state.editor.result = {
        ...result,
        rows: sortEditorResultRows(result.rows ?? [], normalizedColumn, nextDirection),
    };
    state.editor.resultSortColumn = normalizedColumn;
    state.editor.resultSortDirection = nextDirection;
    state.editor.selectedRowIndex = null;
    state.editor.saveError = null;
    emitChange();
}

export async function refreshCurrentRoute() {
    const pending = prepareDocumentNavigation();
    if (pending && !await pending) return;
    if (state.ready && state.route.name !== 'overview') void refreshDatabaseStatus();
    await loadRouteData(state.route, { force: true });
}

export function showToast(message, tone = 'muted') {
    pushToast(message, tone);
}

// Keep the input separate so an edit never has to serialize the pasted text.
// The source object also identifies the only response allowed to update the UI.
let textToStructSource = null;

function conversionSource({ input, ...settings }) {
    return { input, settings: JSON.stringify(settings) };
}

function textToStructEdited() {
    const workspace = state.textToStruct;
    workspace.error = null;
    if (!textToStructSource) return;

    // Both input and change can fire for a single edit. Compare the effective
    // request so repeated events and inactive options leave a valid result alone.
    if (workspace.input === textToStructSource.input) {
        const { payload } = buildCurrentTextToStructPayload();
        if (payload && conversionSource(payload).settings === textToStructSource.settings) return;
    }

    textToStructSource = null;
    workspace.converting = false;
    workspace.result.stale = Boolean(workspace.result.metadata);
}

export function getCurrentTextToStructControls() {
    return getTextToStructControls(state.textToStruct);
}

function syncTextToStructDeduplicateFields() {
    const availableFields = new Set(getTextToStructFieldNames(state.textToStruct.fields));
    state.textToStruct.deduplicateFields = state.textToStruct.deduplicateFields.filter(field =>
        availableFields.has(field),
    );
}

function getTextToStructField(fieldId) {
    return state.textToStruct.fields.find(field => field.id === fieldId) ?? null;
}

export function setTextToStructInput(input, options = {}) {
    state.textToStruct.input = String(input ?? '');
    textToStructEdited();

    if (options.notify !== false) {
        emitChange();
    }
}

export function setTextToStructParserType(type) {
    if (!TEXT_TO_STRUCT_PARSERS.has(type)) {
        return false;
    }

    state.textToStruct.parser.type = type;
    textToStructEdited();
    emitChange();
    return true;
}

export function updateTextToStructParser(field, value, options = {}) {
    if (!['delimiter', 'separator', 'header'].includes(field)) {
        return false;
    }

    state.textToStruct.parser[field] = field === 'header' ? Boolean(value) : String(value ?? '');
    textToStructEdited();

    if (options.notify !== false) {
        emitChange();
    }
    return true;
}

export function addTextToStructField() {
    const field = createTextToStructField();
    state.textToStruct.fields.push(field);
    textToStructEdited();
    emitChange();
    return field.id;
}

export function updateTextToStructField(fieldId, property, value, options = {}) {
    const field = getTextToStructField(fieldId);

    if (!field || !['name', 'type', 'required', 'trim', 'separator', 'primaryKey', 'autoIncrement', 'unique'].includes(property)) {
        return false;
    }

    if (property === 'type') {
        if (!TEXT_TO_STRUCT_FIELD_TYPES.has(value)) {
            return false;
        }
        field.type = value;
        if (value !== 'integer') {
            field.autoIncrement = false;
        }
    } else if (['required', 'trim', 'primaryKey', 'autoIncrement', 'unique'].includes(property)) {
        field[property] = Boolean(value);
    } else {
        field[property] = String(value ?? '');
    }

    if (property === 'primaryKey' && !field.primaryKey) {
        field.autoIncrement = false;
    }

    if (property === 'autoIncrement' && field.autoIncrement && (field.type !== 'integer' || !field.primaryKey)) {
        field.autoIncrement = false;
    }

    syncTextToStructDeduplicateFields();
    textToStructEdited();

    if (options.notify !== false) {
        emitChange();
    }
    return true;
}

export function removeTextToStructField(fieldId) {
    const fieldIndex = state.textToStruct.fields.findIndex(field => field.id === fieldId);

    if (fieldIndex < 0) {
        return false;
    }

    if (state.textToStruct.fields.length === 1) {
        state.textToStruct.fields = [createTextToStructField()];
    } else {
        state.textToStruct.fields.splice(fieldIndex, 1);
    }

    syncTextToStructDeduplicateFields();
    textToStructEdited();
    emitChange();
    return true;
}

export function setTextToStructDeduplicate(enabled) {
    state.textToStruct.deduplicate = Boolean(enabled);
    if (!state.textToStruct.deduplicate) {
        state.textToStruct.deduplicateFields = [];
    }
    textToStructEdited();
    emitChange();
}

export function toggleTextToStructDeduplicateField(fieldName, selected) {
    const normalizedName = String(fieldName ?? '').trim();
    const availableFields = new Set(getTextToStructFieldNames(state.textToStruct.fields));

    if (!availableFields.has(normalizedName)) {
        return false;
    }

    const selection = new Set(state.textToStruct.deduplicateFields);
    if (selected) {
        selection.add(normalizedName);
    } else {
        selection.delete(normalizedName);
    }
    state.textToStruct.deduplicateFields = [...selection];
    textToStructEdited();
    emitChange();
    return true;
}

export function clearTextToStructDeduplicateFields() {
    state.textToStruct.deduplicateFields = [];
    textToStructEdited();
    emitChange();
}

export function setTextToStructErrorMode(mode) {
    if (!TEXT_TO_STRUCT_ERROR_MODES.has(mode)) {
        return false;
    }
    state.textToStruct.errors = mode;
    textToStructEdited();
    emitChange();
    return true;
}

export function setTextToStructOutput(output) {
    if (!TEXT_TO_STRUCT_OUTPUTS.has(output)) {
        return false;
    }
    state.textToStruct.output = output;
    textToStructEdited();
    emitChange();
    return true;
}

export function updateTextToStructOutputOptions(field, value, options = {}) {
    if (!['table', 'createTable'].includes(field)) {
        return false;
    }

    state.textToStruct.outputOptions[field] = field === 'createTable' ? Boolean(value) : String(value ?? '');
    textToStructEdited();

    if (options.notify !== false) {
        emitChange();
    }
    return true;
}

function buildCurrentTextToStructPayload() {
    const textToStruct = state.textToStruct;
    const validation = validateTextToStructFields(textToStruct.fields);

    if (!validation.valid) {
        return { error: validation.message };
    }

    if (!textToStruct.input.trim()) {
        return { error: 'INPUT REQUIRED' };
    }

    const schema = Object.fromEntries(
        textToStruct.fields.map(field => {
            const definition = {
                type: field.type,
                required: Boolean(field.required),
                trim: field.trim !== false,
                ...(field.type === 'array' ? { separator: field.separator || ',' } : {}),
                ...(textToStruct.output === 'sqlite'
                    ? {
                          primaryKey: Boolean(field.primaryKey),
                          autoIncrement: Boolean(field.autoIncrement && field.primaryKey && field.type === 'integer'),
                          unique: Boolean(field.unique),
                      }
                    : {}),
            };

            return [String(field.name).trim(), definition];
        }),
    );
    const parser = { type: textToStruct.parser.type };

    if (parser.type === 'delimiter') {
        parser.delimiter = textToStruct.parser.delimiter;
    } else if (parser.type === 'key-value') {
        parser.separator = textToStruct.parser.separator;
    } else if (parser.type === 'csv' || parser.type === 'tsv') {
        parser.header = Boolean(textToStruct.parser.header);
    }

    return {
        payload: {
            input: textToStruct.input,
            schema,
            parser,
            deduplicate: textToStruct.deduplicate
                ? textToStruct.deduplicateFields.length
                    ? [...textToStruct.deduplicateFields]
                    : true
                : false,
            errors: textToStruct.errors,
            output: textToStruct.output,
            outputOptions:
                textToStruct.output === 'sqlite'
                    ? {
                          table: String(textToStruct.outputOptions.table ?? '').trim(),
                          createTable: Boolean(textToStruct.outputOptions.createTable),
                      }
                    : {},
        },
    };
}

export async function convertCurrentTextToStruct() {
    if (state.textToStruct.converting) {
        return false;
    }

    const request = buildCurrentTextToStructPayload();

    if (request.error) {
        state.textToStruct.error = {
            code: 'TEXT_TO_STRUCT_SCHEMA_INVALID',
            message: request.error,
        };
        emitChange();
        return false;
    }

    const source = conversionSource(request.payload);
    textToStructSource = source;
    state.textToStruct.converting = true;
    state.textToStruct.error = null;
    emitChange();

    try {
        const response = await api.convertTextToStruct(request.payload);
        if (textToStructSource !== source) return false;
        state.textToStruct.result = {
            output: String(response.data?.output ?? ''),
            table: request.payload.outputOptions.table ?? '',
            stale: false,
            records: response.data?.records ?? [],
            errors: response.data?.errors ?? [],
            metadata: response.metadata ?? null,
        };
        return true;
    } catch (error) {
        if (textToStructSource !== source) return false;
        state.textToStruct.error = normalizeError(error);
        return false;
    } finally {
        if (textToStructSource === source) {
            state.textToStruct.converting = false;
            emitChange();
        }
    }
}

export function clearTextToStruct() {
    textToStructSource = null;
    state.textToStruct.converting = false;
    state.textToStruct.input = '';
    state.textToStruct.result = createEmptyTextToStructResult();
    state.textToStruct.error = null;
    emitChange();
}

export function transferTextToStructSqlToEditor() {
    if (!getCurrentTextToStructControls().canTransfer) return false;

    const { output, table } = state.textToStruct.result;
    setCurrentQuery(output, {
        origin: 'Generated by Text2Struct',
        title: table || 'Text2Struct SQL',
    });
    return true;
}

export function getCurrentConnection(snapshot = state) {
    return snapshot.connections.active;
}

export function getQueryMessages(snapshot = state) {
    const queryText = snapshot.editor.result?.sql ?? (snapshot.editor.error ? snapshot.editor.lastExecutedSql : '');
    const queryMessages = queryText
        ? [
              {
                  tone: 'muted',
                  label: 'QUERY',
                  value: queryText,
                  kind: 'query',
              },
          ]
        : [];

    const error = snapshot.editor.error;
    if (error) {
        const { statementIndex, statementCount, hint, requestId } = error.diagnostics ?? {};
        const label = [error.code];
        if (Number.isInteger(statementIndex) && statementIndex > 0) {
            const total = Number.isInteger(statementCount) && statementCount >= statementIndex
                ? ` of ${statementCount}` : '';
            label.unshift(`Statement ${statementIndex}${total}`);
        }
        if (error.sqliteCode && error.sqliteCode !== error.code) label.push(error.sqliteCode);
        const reference = [];
        if (error.status >= 400) reference.push(`HTTP ${error.status}`);
        if (typeof requestId === 'string' && requestId) reference.push(`Request ID ${requestId}`);

        return [
            {
                tone: 'alert',
                label: label.join(' · '),
                value: error.message,
                hint: typeof hint === 'string' ? hint : '',
                reference: reference.join(' · '),
            },
            ...(error.warnings ?? [])
                .filter(warning => typeof warning === 'string' && warning.trim())
                .map(value => ({ tone: 'warning', label: 'WARNING', value })),
            ...queryMessages,
        ];
    }

    if (!snapshot.editor.result) {
        return [
            {
                tone: 'muted',
                label: 'IDLE',
                value: 'No SQL statements have been executed yet.',
            },
        ];
    }

    return [
        ...snapshot.editor.result.statements.map(statement => ({
            tone:
                statement.kind === 'resultSet' && statement.truncated
                    ? 'warning'
                    : statement.kind === 'resultSet'
                      ? 'success'
                      : inferStatusTone(statement.keyword),
            label: `${statement.keyword} #${statement.index + 1}`,
            value:
                statement.kind === 'resultSet'
                    ? statement.truncated
                        ? `Showing the first ${statement.rowCount} row(s); the result was limited to ${statement.rowLimit}.`
                        : `${statement.rowCount} row(s) returned.`
                    : `${statement.changes} row(s) affected.`,
        })),
        ...queryMessages,
    ];
}

export function getQueryPerformance(snapshot = state) {
    const result = snapshot.editor.result;

    if (!result) {
        return {
            timingMs: null,
            memoryBytes: 0,
            statementCount: 0,
            rowCount: 0,
            affectedRowCount: 0,
        };
    }

    return {
        timingMs: result.timingMs ?? 0,
        memoryBytes: result.memoryBytes ?? 0,
        statementCount: result.statementCount ?? result.statements?.length ?? 0,
        rowCount: result.rows?.length ?? 0,
        affectedRowCount: result.affectedRowCount ?? 0,
    };
}

export function getCurrentStructureEntryDetail(snapshot = state) {
    const entry = getCurrentStructureEntry(snapshot);
    return entry ? snapshot.structure.detail : null;
}
