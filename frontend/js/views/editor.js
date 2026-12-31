import { renderStatusBadge } from '../components/badges.js';
import { renderBottomTabs } from '../components/bottomTabs.js';
import { renderQueryEditor } from '../components/queryEditor.js';
import { renderQueryHistoryDetail } from '../components/queryHistoryDetail.js';
import { renderQueryHistoryPanel } from '../components/queryHistoryPanel.js';
import { renderRowEditorPanel } from '../components/rowEditorPanel.js';
import { renderQueryResultsPane } from '../components/queryResults.js';
import { getQueryMessages, getQueryPerformance, normalizeEditorResultTab } from '../store.js';
import { escapeHtml, formatCellValue, isBlobPreview } from '../utils/format.js';
import { isQueryModified } from '../utils/queryExport.js';

function renderMissingDatabase() {
    return `
    <div class="flex flex-1 flex-col items-center justify-center bg-surface-container-lowest px-8 text-center">
      <span class="material-symbols-outlined mb-3 text-5xl text-on-surface-variant/25">database_off</span>
      <p class="font-body text-xl font-black uppercase tracking-tight text-primary-container">
        No Active SQLite Database
      </p>
      <p class="mt-3 max-w-xl text-sm leading-7 text-on-surface-variant/65">
        Open a local SQLite database before executing statements or exporting query results.
      </p>
    </div>
  `;
}

function renderMessagesPane(items) {
    return `
    <div class="custom-scrollbar h-full overflow-auto bg-surface-container-lowest px-6 py-6">
      <div class="space-y-4">
        ${items
            .map(
                item => {
                    const valueClass =
                        item.kind === 'query'
                            ? 'mt-2 whitespace-pre-wrap break-words font-mono text-xs leading-6 text-on-surface'
                            : 'mt-2 break-words text-sm text-on-surface';

                    return `
              <div class="border border-outline-variant/10 bg-surface-container-low px-4 py-4" ${item.tone === 'alert' ? 'role="alert"' : ''}>
                <div class="break-words text-[10px] font-mono uppercase tracking-[0.2em] ${
                    item.tone === 'alert' ? 'text-error' : 'text-primary-container'
                }">
                  ${escapeHtml(item.label)}
                </div>
                <div class="${valueClass}">${escapeHtml(item.value)}</div>
                ${item.hint ? `<p class="mt-2 break-words text-sm text-on-surface-variant">${escapeHtml(item.hint)}</p>` : ''}
                ${item.reference ? `<p class="mt-2 break-words font-mono text-xs text-on-surface-variant">${escapeHtml(item.reference)}</p>` : ''}
              </div>
            `;
                },
            )
            .join('')}
      </div>
    </div>
  `;
}

function getResultEditingState(state) {
    const editing = state.editor.result?.editing;

    if (!editing) {
        return {
            enabled: false,
            message: '',
        };
    }

    if (state.connections.active?.readOnly) {
        return {
            enabled: false,
            message: 'The active database is opened read-only, so query result editing is disabled.',
        };
    }

    if (!editing.enabled) {
        return {
            enabled: false,
            message: editing.reason || 'Only direct single-table SELECT results can be edited here.',
        };
    }

    return {
        enabled: true,
        message: `Click a row to edit it in ${editing.tableName}.`,
    };
}

function getUniqueResultColumns(columns = []) {
    const uniqueColumns = [];
    const seen = new Set();

    columns.forEach(column => {
        if (!column?.sourceColumn || seen.has(column.sourceColumn)) {
            return;
        }

        seen.add(column.sourceColumn);
        uniqueColumns.push(column);
    });

    return uniqueColumns;
}

function getEditorColumnTypeBadge(column) {
    if (column.sourceColumn === 'rowid') {
        return 'ROWID';
    }

    return String(column.declaredType || column.affinity || 'BLOB')
        .trim()
        .toUpperCase();
}

function getEditorColumnBadges(column) {
    const badges = [{ label: getEditorColumnTypeBadge(column), tone: 'type' }];

    if (Number(column.primaryKeyPosition ?? 0) > 0) {
        badges.push({
            label: Number(column.primaryKeyPosition) > 1 ? `PK ${column.primaryKeyPosition}` : 'PK',
            tone: 'primary-key',
        });
    } else if (column.identity && column.sourceColumn === 'rowid') {
        badges.push({ label: 'ROWID', tone: 'primary-key' });
    }

    if (column.foreignKey) {
        badges.push({ label: 'FK', tone: 'foreign-key' });
    }

    return badges;
}

function renderEditorRowPanel(state) {
    const result = state.editor.result;
    const rowIndex = state.editor.selectedRowIndex;
    const row = typeof rowIndex === 'number' ? (result?.rows?.[rowIndex] ?? null) : null;

    if (!result || !row || typeof rowIndex !== 'number') {
        return '';
    }

    const uniqueColumns = getUniqueResultColumns(result.editing?.columns ?? []);
    const tableMeta =
        result.editing?.tableMeta ?? {
            columns: uniqueColumns.map(column => ({
                name: column.sourceColumn,
                primaryKeyPosition: Number(column.primaryKeyPosition ?? 0),
                foreignKey: Boolean(column.foreignKey),
            })),
            foreignKeys: [],
        };
    const editableColumns = uniqueColumns.filter(column => {
        if (column.identity || column.generated || !column.visible) {
            return false;
        }

        const value = row[column.resultName];
        if (isBlobPreview(value) || (value && typeof value === 'object')) {
            return false;
        }

        return true;
    });
    const readonlyColumns = uniqueColumns.filter(column => {
        if (!column.visible) {
            return false;
        }

        if (column.identity || column.generated) {
            return true;
        }

        const value = row[column.resultName];
        return isBlobPreview(value) || (value && typeof value === 'object');
    });
    const editingState = getResultEditingState(state);

    return renderRowEditorPanel({
        title: result.editing?.tableName ?? 'Query Result',
        sectionLabel: 'Row Editor',
        subtitle: `query row ${rowIndex + 1}`,
        closeAction: 'clear-editor-row-selection',
        formName: 'save-editor-row',
        hiddenFields: [{ name: 'rowIndex', value: String(rowIndex) }],
        disabledMessage: editingState.enabled ? '' : editingState.message,
        editableFields: editableColumns.map(column => {
            const value = row[column.resultName];

            return {
                name: column.sourceColumn,
                label: column.sourceColumn,
                badges: getEditorColumnBadges(column),
                allowedValues: column.allowedValues ?? [],
                notNull: Boolean(column.notNull),
                rawValue: value,
                value: value === null || value === undefined ? '' : String(value),
            };
        }),
        readonlyFields: readonlyColumns.map(column => ({
            name: column.sourceColumn,
            label: {
                label: column.sourceColumn,
                badges: getEditorColumnBadges(column),
            },
            rawValue: row[column.resultName],
            value: formatCellValue(row[column.resultName]),
        })),
        tableMeta,
        saveError: state.editor.saveError,
        deleting: state.editor.deleting,
        deleteAction: 'delete-editor-row',
        deleteRowIndex: rowIndex,
        deleteEnabled: editingState.enabled && Boolean(row.__identity),
        jsonActionsEnabled: true,
    });
}

function renderResultsSurface(state) {
    if (!state.connections.active && !state.editor.error) return renderMissingDatabase();
    if (!state.editor.result && !state.editor.error) {
        return `
          <div class="editor-run-status" role="status">
            ${state.editor.executing ? 'Running query…' : 'No query run yet'}
          </div>
        `;
    }

    const activeTab = normalizeEditorResultTab(state.editor.activeTab);
    const messages = getQueryMessages(state);
    const counts = {
        resultRows: state.editor.result?.rows?.length ?? 0,
        messages: messages.length,
    };

    let content;
    if (activeTab === 'messages') {
        content = renderMessagesPane(messages);
    } else {
        const editingState = getResultEditingState(state);

        content = renderQueryResultsPane(state.editor.result, {
            selectedRowIndex: state.editor.selectedRowIndex,
            editable: editingState.enabled,
            sortColumn: state.editor.resultSortColumn,
            sortDirection: state.editor.resultSortDirection,
            resultScope: 'editor',
            revision: state.editor.resultRevision,
            sortAction: 'sort-editor-results-column',
            scrollKey: `editor:${state.editor.result?.historyId ?? 'current'}`,
        });
    }

    return `
    ${state.editor.editorPanelVisible ? `
      <div class="editor-splitter" role="separator" tabindex="0" aria-label="SQL editor height"
           aria-controls="sql-editor-input" aria-orientation="horizontal"
           aria-valuemin="0" aria-valuemax="100" aria-valuenow="45"
           title="Drag or use the up and down arrow keys to resize"></div>
    ` : ''}
    <div class="editor-results-surface flex min-h-0 min-w-0 flex-col overflow-hidden bg-surface-container-lowest">
      ${renderBottomTabs(activeTab, counts, isQueryModified(state.editor), getQueryPerformance(state))}
      <div class="min-h-0 flex-1">${content}</div>
    </div>
  `;
}

function renderTransactionStatus(busy) {
    const disabled = busy ? 'disabled' : '';

    return `
    <div class="query-transaction-status flex shrink-0 flex-wrap items-center gap-2 border-b border-outline-variant/10 bg-surface-container-low px-4 py-2"
         data-transaction-status role="group" aria-label="Transaction actions" aria-busy="${busy}">
      <span role="status">${renderStatusBadge('Transaction open', 'attention')}</span>
      <div class="flex flex-wrap gap-2">
        <button class="standard-button" data-action="resolve-transaction" data-resolution="commit"
                title="Save all changes in this transaction" type="button" ${disabled}>COMMIT</button>
        <button class="standard-button" data-action="resolve-transaction" data-resolution="rollback"
                title="Discard all changes in this transaction" type="button" ${disabled}>ROLLBACK</button>
      </div>
    </div>
  `;
}

function renderEditorWorkspace(state) {
    if (state.editor.historyCompact && state.editor.historyPanelVisible) return '';

    return `
        <div class="editor-workspace custom-scrollbar flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
            ${renderQueryEditor({
                query: state.editor.sqlText,
                queryTabs: state.editor.queryTabs,
                activeQueryTabId: state.editor.activeQueryTabId,
                canReopenTab: Boolean(state.editor.lastClosedQueryTab),
                executing: state.editor.executing,
                resolvingTransaction: state.connections.resolvingTransaction,
                exporting: state.editor.exportLoading,
                editorVisible: state.editor.editorPanelVisible,
                historyVisible: state.editor.historyPanelVisible,
                output: renderResultsSurface(state),
            })}
        </div>
    `;
}

export function renderEditorView(state, { isResultsRoute = false } = {}) {
    const busy = Boolean(state.editor.executing || state.connections.resolvingTransaction);

    return {
        main: `
    <section class="view-surface flex h-full min-h-0 flex-col overflow-hidden">
      ${state.connections.transactionId ? renderTransactionStatus(busy) : ''}
      ${state.editor.tabStorageError ? `
        <p class="shrink-0 border-b border-primary-container/25 bg-primary-container/10 px-4 py-2 text-sm text-primary-container"
           data-tab-storage-error role="status">
          Your browser couldn’t save your SQL tabs. Copy your SQL before reloading or closing this page.
        </p>
      ` : ''}
      <div class="flex min-h-0 flex-1 flex-col overflow-hidden xl:flex-row">
        ${renderEditorWorkspace(state)}
        ${
            state.editor.historyPanelVisible
                ? renderQueryHistoryPanel({
                      items: state.editor.history,
                      compact: state.editor.historyCompact,
                      executing: busy,
                      loading: state.editor.historyLoading,
                      loadingMore: state.editor.historyLoadingMore,
                      error: state.editor.historyError,
                      activeTab: state.editor.historyTab,
                      search: state.editor.historySearchInput,
                      committedSearch: state.editor.historySearch,
                      total: state.editor.historyTotal,
                      hasMore: state.editor.historyHasMore,
                      activeHistoryId: state.editor.historyActiveId,
                      selectedHistoryId: state.editor.historySelectedId,
                  })
                : ''
        }
      </div>
    </section>
    `,
        panel:
            isResultsRoute && state.editor.selectedRowIndex !== null
                ? renderEditorRowPanel(state)
                : state.editor.historySelectedId
                  ? renderQueryHistoryDetail({
                        item: state.editor.historyDetail,
                        executing: busy,
                        runs: state.editor.historyRuns,
                        loading: state.editor.historyDetailLoading,
                        error: state.editor.historyDetailError,
                    })
                  : '',
    };
}
