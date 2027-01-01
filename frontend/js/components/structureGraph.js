import { clearStructureSelection, showToast } from '../store.js';
import { dataTablePath } from '../router.js';
import { replaceChildrenFromRenderedMarkup } from '../utils/dom.js';
import { escapeHtml, formatNumber } from '../utils/format.js';

let cytoscapeFactory = null;
let currentGraph = null;
let mountVersion = 0;
let persistedGraphState = null;
const STRUCTURE_INSPECTOR_VISIBLE_STORAGE_KEY = 'sqlite_hub_structure_inspector_visible';
const STRUCTURE_GRAPH_STATE_STORAGE_PREFIX = 'sqlite_hub_structure_graph_state';
const STRUCTURE_GRAPH_STATE_STORAGE_VERSION = 1;

function getHash(input) {
    let hash = 2166136261;
    const text = String(input ?? '');

    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }

    return (hash >>> 0).toString(36);
}

function getGraphStateStorageKey(schemaSignature) {
    return `${STRUCTURE_GRAPH_STATE_STORAGE_PREFIX}:${getHash(schemaSignature)}`;
}

function readStoredInspectorHidden() {
    try {
        const value = globalThis.localStorage?.getItem(STRUCTURE_INSPECTOR_VISIBLE_STORAGE_KEY);

        if (value === 'true') {
            return false;
        }

        if (value === 'false') {
            return true;
        }

        return false;
    } catch {
        return false;
    }
}

function storeInspectorHidden(hidden) {
    try {
        globalThis.localStorage?.setItem(STRUCTURE_INSPECTOR_VISIBLE_STORAGE_KEY, String(!hidden));
    } catch {
        // Ignore unavailable browser storage; the in-memory setting still applies.
    }
}

function getTableId(tableName) {
    return `table:${tableName}`;
}

function isShadowRelationship(edgeData) {
    return edgeData?.relationshipKind === 'shadow';
}

function resolveShadowOwnerTableName(shadowTable, tables, tableMap) {
    if (!shadowTable?.isShadow) {
        return '';
    }

    const explicitOwnerName = String(shadowTable.shadowOwnerTable ?? '');
    const explicitOwner = tableMap.get(tableKey(explicitOwnerName));

    if (explicitOwner?.isVirtual) {
        return explicitOwner.name;
    }

    return (
        tables
            .filter(table => table.isVirtual && shadowTable.name.startsWith(`${table.name}_`))
            .sort((left, right) => right.name.length - left.name.length)[0]?.name ?? ''
    );
}

function unquoteSqlIdentifier(identifier) {
    const value = String(identifier ?? '').trim();

    if (value.length >= 2 && value[0] === '"' && value.at(-1) === '"') {
        return value.slice(1, -1).replaceAll('""', '"');
    }

    if (value.length >= 2 && value[0] === '`' && value.at(-1) === '`') {
        return value.slice(1, -1).replaceAll('``', '`');
    }

    if (value.length >= 2 && value[0] === '[' && value.at(-1) === ']') {
        return value.slice(1, -1);
    }

    return value;
}

function extractVirtualTableModule(ddl = '') {
    const match = String(ddl ?? '').match(
        /\bUSING\s+("[^"]+(?:""[^"]*)*"|`[^`]+(?:``[^`]*)*`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)/i,
    );

    return match ? unquoteSqlIdentifier(match[1]) : '';
}

function resolveVirtualTableModule(table) {
    if (!table?.isVirtual) {
        return '';
    }

    return String(table.virtualModule ?? '').trim() || extractVirtualTableModule(table.ddl);
}

function getSchemaSignature(schema) {
    return JSON.stringify(
        (schema?.tables ?? []).map(table => ({
            name: table.name,
            virtualModule: table.virtualModule ?? null,
            columns: (table.columns ?? []).map(column => column.name),
            foreignKeys: (table.foreignKeys ?? []).map(foreignKey => ({
                referencedTable: foreignKey.referencedTable,
                mappings: (foreignKey.mappings ?? []).map(
                    mapping => `${mapping.from || '?'}->${mapping.to || 'rowid'}`,
                ),
            })),
        })),
    );
}

function normalizeGraphNodePositions(nodePositions) {
    if (!nodePositions || typeof nodePositions !== 'object') {
        return null;
    }

    const normalized = {};

    Object.entries(nodePositions).forEach(([nodeId, position]) => {
        if (!position || typeof position !== 'object') {
            return;
        }

        const x = Number(position.x);
        const y = Number(position.y);

        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return;
        }

        normalized[nodeId] = { x, y };
    });

    return Object.keys(normalized).length ? normalized : null;
}

function normalizeGraphStatePayload(payload, schemaSignature) {
    if (
        !payload ||
        typeof payload !== 'object' ||
        payload.version !== STRUCTURE_GRAPH_STATE_STORAGE_VERSION ||
        payload.schemaSignature !== schemaSignature
    ) {
        return null;
    }

    const nodePositions = normalizeGraphNodePositions(payload.nodePositions);

    if (!nodePositions) {
        return null;
    }

    const zoom = Number(payload.zoom);
    const panX = Number(payload.pan?.x);
    const panY = Number(payload.pan?.y);

    return {
        schemaSignature,
        nodePositions,
        pan: Number.isFinite(panX) && Number.isFinite(panY) ? { x: panX, y: panY } : null,
        zoom: Number.isFinite(zoom) ? zoom : null,
        inspectorHidden: Boolean(payload.inspectorHidden),
        selectedTableName: typeof payload.selectedTableName === 'string' ? payload.selectedTableName : null,
        layoutVariant: Number.isFinite(Number(payload.layoutVariant)) ? Number(payload.layoutVariant) : 0,
    };
}

function readStoredGraphState(schemaSignature) {
    try {
        const rawValue = globalThis.localStorage?.getItem(getGraphStateStorageKey(schemaSignature));

        if (!rawValue) {
            return null;
        }

        return normalizeGraphStatePayload(JSON.parse(rawValue), schemaSignature);
    } catch {
        return null;
    }
}

function writeStoredGraphState(graphState) {
    if (!graphState?.schemaSignature || !graphState.nodePositions) {
        return false;
    }

    try {
        globalThis.localStorage?.setItem(
            getGraphStateStorageKey(graphState.schemaSignature),
            JSON.stringify({
                version: STRUCTURE_GRAPH_STATE_STORAGE_VERSION,
                schemaSignature: graphState.schemaSignature,
                nodePositions: graphState.nodePositions,
                pan: graphState.pan ?? null,
                zoom: graphState.zoom ?? null,
                inspectorHidden: Boolean(graphState.inspectorHidden),
                selectedTableName: graphState.selectedTableName ?? null,
                layoutVariant: Number.isFinite(Number(graphState.layoutVariant)) ? Number(graphState.layoutVariant) : 0,
                savedAt: new Date().toISOString(),
            }),
        );
        return true;
    } catch {
        return false;
    }
}

function getPersistedGraphState(schema) {
    const schemaSignature = getSchemaSignature(schema);

    if (persistedGraphState?.schemaSignature === schemaSignature) {
        return {
            schemaSignature,
            state: persistedGraphState,
        };
    }

    const storedState = readStoredGraphState(schemaSignature);
    persistedGraphState = storedState;

    return {
        schemaSignature,
        state: storedState,
    };
}

function collectForeignKeyColumns(tableData) {
    const columns = new Set();

    (tableData?.foreignKeys ?? []).forEach(foreignKey => {
        (foreignKey.mappings ?? []).forEach(mapping => {
            if (mapping.from) {
                columns.add(mapping.from);
            }
        });
    });

    return columns;
}

function getVisibleColumns(tableData) {
    return (tableData?.columns ?? []).filter(column => column.visible !== false);
}

function tableKey(name) {
    // SQLite folds ASCII case in identifiers, but preserves non-ASCII characters.
    return String(name).replace(/[A-Z]/g, letter => letter.toLowerCase());
}

function countIncomingReferences(table, tables) {
    const target = tableKey(table.name);
    let count = 0;
    for (const source of tables) {
        for (const key of source.foreignKeys ?? []) {
            if (tableKey(key.referencedTable) === target) count += 1;
        }
    }
    return count;
}

function createSummaryCard(label, value) {
    return `
    <div class="structure-graph__summary-card">
      <div class="structure-graph__summary-label">${escapeHtml(label)}</div>
      <div class="structure-graph__summary-value">${escapeHtml(String(value))}</div>
    </div>
  `;
}

function createColumnFlags(column, foreignKeyColumns) {
    const flags = [];

    if (column.primaryKeyPosition > 0) {
        flags.push(
            `<span class="structure-graph__flag is-key">PK${
                column.primaryKeyPosition > 1 ? ` ${escapeHtml(String(column.primaryKeyPosition))}` : ''
            }</span>`,
        );
    }

    if (foreignKeyColumns.has(column.name)) {
        flags.push('<span class="structure-graph__flag is-link">FK</span>');
    }

    flags.push(`<span class="structure-graph__flag is-nullable">${column.notNull ? 'NOT NULL' : 'NULLABLE'}</span>`);

    return flags.join('');
}

function renderTableKindFlag(tableData) {
    if (tableData?.isVirtual) {
        return '<span class="structure-graph__flag is-virtual" title="Virtual table">Virtual</span>';
    }

    if (tableData?.isShadow) {
        return '<span class="structure-graph__flag is-shadow" title="Shadow table">Shadow</span>';
    }

    return '';
}

function quoteSqlIdentifier(identifier) {
    return `"${String(identifier ?? '').replaceAll('"', '""')}"`;
}

function qualifySqlIdentifier(tableName, columnName) {
    return `${quoteSqlIdentifier(tableName)}.${quoteSqlIdentifier(columnName)}`;
}

function buildJoinSql(edgeData) {
    const { sourceTable, targetTable, joinConditions: conditions } = edgeData;

    if (!conditions.length || conditions.some(pair => !pair.sourceColumn || !pair.targetColumn)) {
        return '-- Join preview is unavailable for this relationship.';
    }

    const selfJoin = sourceTable === targetTable;
    const joinLines = conditions.map((condition, index) => {
        const prefix = index === 0 ? '  ON ' : ' AND ';

        return [
            prefix,
            qualifySqlIdentifier(selfJoin ? 'source' : sourceTable, condition.sourceColumn),
            ' = ',
            qualifySqlIdentifier(selfJoin ? 'target' : targetTable, condition.targetColumn),
        ].join('');
    });

    return [
        'SELECT *',
        `FROM ${quoteSqlIdentifier(sourceTable)}${selfJoin ? ' AS "source"' : ''}`,
        `JOIN ${quoteSqlIdentifier(targetTable)}${selfJoin ? ' AS "target"' : ''}`,
        `${joinLines.join('\n')};`,
    ].join('\n');
}

function renderJoinInspector(edgeData) {
    if (isShadowRelationship(edgeData)) {
        const sourceTable = edgeData?.sourceTable || '';
        const targetTable = edgeData?.targetTable || '';

        return `
    <div class="structure-graph__panel">
      <div class="space-y-3">
        <div class="structure-graph__panel-heading">
          <div class="structure-graph__eyebrow">Shadow Link</div>
          <button
            class="query-history-icon-button"
            data-structure-graph-action="toggle-inspector"
            type="button"
            aria-label="Hide inspector"
          >
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>
        <div class="structure-graph__title">${escapeHtml(sourceTable)} → ${escapeHtml(targetTable)}</div>
        <div class="structure-graph__subtitle">Shadow table relationship</div>
      </div>

      <section class="structure-graph__section">
        <div class="structure-graph__section-title">Relationship</div>
        <div class="structure-graph__join-flow">
          <div class="structure-graph__join-table">${escapeHtml(sourceTable)}</div>
          <span class="material-symbols-outlined structure-graph__join-arrow" aria-hidden="true">arrow_forward</span>
          <div class="structure-graph__join-table">${escapeHtml(targetTable)}</div>
        </div>
        <div class="structure-graph__join-condition-list">
          <div class="structure-graph__join-condition">
            <span>Virtual table</span>
            <span aria-hidden="true">→</span>
            <span>Shadow table</span>
          </div>
        </div>
      </section>
    </div>
  `;
    }

    const sourceTable = edgeData?.sourceTable || '';
    const targetTable = edgeData?.targetTable || '';
    const conditions = edgeData.joinConditions;
    const joinSql = buildJoinSql(edgeData);

    return `
    <div class="structure-graph__panel">
      <div class="space-y-3">
        <div class="structure-graph__panel-heading">
          <div class="structure-graph__eyebrow">Join Preview</div>
          <button
            class="query-history-icon-button"
            data-structure-graph-action="toggle-inspector"
            type="button"
            aria-label="Hide inspector"
          >
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>
        <div class="structure-graph__title structure-graph__join-title">
          <span>${escapeHtml(sourceTable)}</span> → <span>${escapeHtml(targetTable)}</span>
        </div>
      </div>

      <section class="structure-graph__section">
        <div class="structure-graph__section-title">Foreign key</div>
        <div class="structure-graph__join-condition-list">
          ${
              conditions.length
                  ? conditions
                        .map(
                            condition => `
                  <div class="structure-graph__join-condition">
                    <span>${escapeHtml(condition.sourceColumn)}</span>
                    <span aria-hidden="true">→</span>
                    <span>${escapeHtml(condition.targetColumn ?? '?')}</span>
                  </div>
                `,
                        )
                        .join('')
                  : '<div class="text-sm text-on-surface-variant/45">No join columns found for this relationship.</div>'
          }
        </div>
      </section>

      <section class="structure-graph__section">
        <div class="structure-graph__section-header">
          <div class="structure-graph__section-title">SQL</div>
          <button
            class="standard-button"
            data-structure-graph-action="copy-join-sql"
            type="button"
          >
            <span class="material-symbols-outlined text-sm">content_copy</span>
            Copy join
          </button>
        </div>
        <pre class="structure-graph__ddl structure-graph__join-sql custom-scrollbar" data-structure-graph-join-sql>${escapeHtml(
            joinSql,
        )}</pre>
      </section>
    </div>
  `;
}

export function renderDdlSection(ddl, emptyLabel = 'No DDL available.') {
    const ddlText = typeof ddl === 'string' ? ddl : '';
    const hasDdl = Boolean(ddlText.trim());

    return `
    <section class="structure-graph__section">
      <div class="structure-graph__section-header">
        <div class="structure-graph__section-title">DDL</div>
        <button
          class="standard-button"
          data-structure-graph-action="copy-ddl"
          ${hasDdl ? '' : 'disabled'}
          type="button"
        >
          <span class="material-symbols-outlined text-sm">content_copy</span>
          Copy to clipboard
        </button>
      </div>
      <pre class="structure-graph__ddl custom-scrollbar" data-structure-graph-ddl>${escapeHtml(
          hasDdl ? ddlText : emptyLabel,
      )}</pre>
    </section>
  `;
}

export function clearInspector() {
    return `
    <div class="structure-graph__panel is-empty">
      <span class="material-symbols-outlined structure-graph__empty-icon">hub</span>
      <div class="structure-graph__title">Graph Ready</div>
      <p class="text-sm leading-7 text-on-surface-variant/55">
        Select a table node to inspect its columns, key markers, and foreign-key links.
      </p>
    </div>
  `;
}

export function renderInspector(tableData, tables = [tableData]) {
    if (!tableData || tableData.type !== 'table') {
        return clearInspector();
    }

    const visibleColumns = getVisibleColumns(tableData);
    const foreignKeyColumns = collectForeignKeyColumns(tableData);
    const primaryKeyCount = visibleColumns.filter(column => column.primaryKeyPosition > 0).length;
    const nullableCount = visibleColumns.filter(column => !column.notNull).length;

    return `
    <div class="structure-graph__panel">
      <div class="space-y-3">
        <div class="structure-graph__panel-heading">
          <div class="structure-graph__eyebrow">Table Inspector</div>
          <button
            class="query-history-icon-button"
            data-structure-graph-action="toggle-inspector"
            type="button"
            aria-label="Hide inspector"
          >
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <div class="structure-graph__title min-w-0">${escapeHtml(tableData.name)}</div>
          ${renderTableKindFlag(tableData)}
        </div>
      </div>

      <div class="structure-graph__summary">
        ${createSummaryCard('Columns', formatNumber(visibleColumns.length))}
        ${createSummaryCard('Primary key columns', formatNumber(primaryKeyCount))}
        ${createSummaryCard('References', formatNumber(tableData.foreignKeys?.length ?? 0))}
        ${createSummaryCard('Referenced by', formatNumber(countIncomingReferences(tableData, tables)))}
      </div>

      <section class="structure-graph__section">
        <div class="structure-graph__section-header">
          <div class="structure-graph__section-title">Columns</div>
          <span class="structure-graph__summary-label">${escapeHtml(formatNumber(nullableCount))} nullable</span>
        </div>
        <div class="structure-graph__column-list">
          ${
              visibleColumns.length
                  ? visibleColumns
                        .map(
                            column => `
                      <div class="structure-graph__column-row">
                        <div class="min-w-0 space-y-1">
                          <div class="structure-graph__column-name">${escapeHtml(column.name)}</div>
                          <div class="structure-graph__column-type">${escapeHtml(
                              column.declaredType || column.affinity || 'BLOB',
                          )}</div>
                        </div>
                        <div class="structure-graph__column-flags">
                          ${createColumnFlags(column, foreignKeyColumns)}
                        </div>
                      </div>
                    `,
                        )
                        .join('')
                  : '<div class="text-sm text-on-surface-variant/45">No visible columns found.</div>'
          }
        </div>
      </section>

      ${renderDdlSection(tableData.ddl)}
    </div>
  `;
}

export function buildGraphElements(schema) {
    const tables = schema?.tables ?? [];
    const tableMap = new Map(tables.map(table => [tableKey(table.name), table]));
    const nodes = tables.map(table => {
        const isVirtual = Boolean(table.isVirtual);
        const isShadow = Boolean(table.isShadow);
        const virtualModule = resolveVirtualTableModule(table);
        const moduleWidth = virtualModule ? virtualModule.length * 8 + 72 : 0;

        return {
            group: 'nodes',
            classes: [isVirtual ? 'virtual-table' : '', isShadow ? 'shadow-table' : ''].filter(Boolean).join(' '),
            data: {
                id: getTableId(table.name),
                label: table.name,
                tableName: table.name,
                tableKind: table.tableKind ?? 'table',
                isVirtual,
                isShadow,
                virtualModule,
                width: Math.max(isVirtual ? 208 : 184, table.name.length * 9 + 64, moduleWidth),
                height: isVirtual ? (virtualModule ? 82 : 70) : 56,
                table,
            },
        };
    });
    const edges = [];

    tables.forEach(table => {
        const shadowOwnerTableName = resolveShadowOwnerTableName(table, tables, tableMap);

        if (!shadowOwnerTableName) {
            return;
        }

        edges.push({
            group: 'edges',
            classes: 'shadow-link',
            data: {
                source: getTableId(shadowOwnerTableName),
                target: getTableId(table.name),
                sourceTable: shadowOwnerTableName,
                targetTable: table.name,
                relationshipKind: 'shadow',
            },
        });
    });

    tables.forEach(table => {
        (table.foreignKeys ?? []).forEach((foreignKey, index) => {
            const target = tableMap.get(tableKey(foreignKey.referencedTable));
            if (!target || !foreignKey.mappings?.length) return;

            // REFERENCES parent without a column list uses the parent's primary key in key order.
            const joinConditions = foreignKey.mappings.map((mapping, position) => ({
                sourceTable: table.name,
                targetTable: target.name,
                sourceColumn: mapping.from,
                targetColumn: mapping.to ?? target.columns?.find(
                    column => column.primaryKeyPosition === (mapping.sequence ?? position) + 1,
                )?.name,
            }));

            edges.push({
                group: 'edges',
                data: {
                    id: `edge:${table.name}:${index}`,
                    source: getTableId(table.name),
                    target: getTableId(target.name),
                    label: joinConditions.length > 3
                        ? `${joinConditions.length} column pairs`
                        : joinConditions.map(pair => `${pair.sourceColumn} → ${pair.targetColumn ?? '?'}`).join('\n'),
                    sourceTable: table.name,
                    targetTable: target.name,
                    joinConditions,
                },
            });
        });
    });

    return [...nodes, ...edges];
}

function getReadableLayoutGeometry(variant = 0) {
    return {
        isolatedSpacing: 300,
        rankSpacing: 440,
        rowSpacing: 168,
        variant,
    };
}

export function createCytoscapeInstance(container, elements) {
    if (!cytoscapeFactory) {
        throw new Error('Cytoscape runtime has not been initialized.');
    }

    return cytoscapeFactory({
        container,
        elements,
        layout: { name: 'preset' },
        minZoom: 0.2,
        maxZoom: 2.5,
        wheelSensitivity: 0.18,
        motionBlur: false,
        textureOnViewport: true,
        boxSelectionEnabled: false,
        style: [
            {
                selector: 'node',
                style: {
                    shape: 'roundrectangle',
                    width: 'data(width)',
                    height: 'data(height)',
                    label: 'data(label)',
                    'background-color': '#302b12',
                    'border-color': '#c0a31d',
                    'border-width': 1.8,
                    color: '#fff8dc',
                    'font-family': 'Roboto Mono, monospace',
                    'font-size': 15,
                    'font-weight': 700,
                    'text-wrap': 'ellipsis',
                    'text-max-width': 'data(width)',
                    'text-halign': 'center',
                    'text-valign': 'center',
                    'text-outline-color': '#11100b',
                    'text-outline-width': 1.5,
                    'overlay-opacity': 0,
                    'transition-property': 'background-color, border-color, opacity, color, width',
                    'transition-duration': '140ms',
                },
            },
            {
                selector: 'node.virtual-table',
                style: {
                    'background-color': '#3d1238',
                    'border-color': '#ff4fa3',
                    'border-width': 2.4,
                    color: '#ffe8f4',
                    'font-size': 12.5,
                    'text-wrap': 'wrap',
                    'text-max-width': 174,
                },
            },
            {
                selector: 'node.shadow-table',
                style: {
                    'background-color': '#221f1a',
                    'border-color': '#8f8a75',
                    'border-style': 'dashed',
                    color: '#f3ecd0',
                },
            },
            {
                selector: 'node.selected',
                style: {
                    'background-color': '#5a4e00',
                    'border-color': '#ffea00',
                    'border-width': 3.2,
                    color: '#fffbd3',
                },
            },
            {
                selector: 'node.related',
                style: {
                    'background-color': '#06454a',
                    'border-color': '#1ef6ff',
                    'border-width': 2.8,
                    color: '#edfeff',
                },
            },
            {
                selector: 'node.dimmed',
                style: {
                    opacity: 0.46,
                },
            },
            {
                selector: 'edge',
                style: {
                    width: 2.2,
                    label: 'data(label)',
                    color: '#fff5b8',
                    'font-family': 'Roboto Mono, monospace',
                    'font-size': 13,
                    'font-weight': 700,
                    'text-background-color': '#050706',
                    'text-background-opacity': 0.98,
                    'text-background-padding': 5,
                    'text-background-shape': 'roundrectangle',
                    'text-border-color': '#3d3510',
                    'text-border-opacity': 0.9,
                    'text-border-width': 1,
                    'text-outline-color': '#050706',
                    'text-outline-width': 1.8,
                    'text-wrap': 'wrap',
                    'text-max-width': 220,
                    'text-events': 'yes',
                    'text-margin-y': -7,
                    'line-color': '#c8a81d',
                    'target-arrow-color': '#c8a81d',
                    'arrow-scale': 1.18,
                    'target-arrow-shape': 'triangle',
                    'curve-style': 'bezier',
                    'control-point-step-size': 82,
                    'loop-direction': '45deg',
                    'loop-sweep': '90deg',
                    'source-endpoint': 'outside-to-node',
                    'target-endpoint': 'outside-to-node',
                    'overlay-opacity': 0,
                    'z-index': 1,
                    'transition-property': 'line-color, target-arrow-color, opacity, color, width',
                    'transition-duration': '120ms',
                },
            },
            {
                selector: 'edge.shadow-link',
                style: {
                    width: 1.8,
                    label: '',
                    'line-color': '#8f8a75',
                    'line-style': 'dashed',
                    'target-arrow-color': '#8f8a75',
                    'target-arrow-shape': 'vee',
                    'arrow-scale': 0.9,
                    'text-background-opacity': 0,
                    'text-border-opacity': 0,
                    'text-outline-width': 0,
                    'z-index': 0,
                },
            },
            {
                selector: 'edge.related',
                style: {
                    'line-color': '#1ef6ff',
                    'target-arrow-color': '#1ef6ff',
                    color: '#edfeff',
                    'text-border-color': '#1ef6ff',
                    width: 3.1,
                    'z-index': 24,
                },
            },
            {
                selector: 'edge.hovered',
                style: {
                    'line-color': '#ffea00',
                    'target-arrow-color': '#ffea00',
                    'arrow-scale': 1.35,
                    color: '#fffbd3',
                    'text-border-color': '#ffea00',
                    'font-size': 15,
                    width: 4,
                    'z-index': 32,
                },
            },
            {
                selector: 'edge.dimmed',
                style: {
                    opacity: 0.36,
                },
            },
        ],
    });
}

export function resetHighlights(cy) {
    if (!cy) {
        return;
    }

    cy.elements().removeClass('selected related hovered dimmed');
}

function formatQualifiedEdgeColumn(tableName, columnName) {
    const safeTableName = String(tableName || '?');
    const safeColumnName = String(columnName ?? '?');

    return `${safeTableName}.${safeColumnName}`;
}

function createEdgeReadoutPath(source, target) {
    const path = document.createElement('div');
    const from = document.createElement('span');
    const to = document.createElement('span');

    path.className = 'structure-graph__edge-readout-path';
    from.textContent = source;
    to.textContent = target;
    path.append(from, ' → ', to);
    return path;
}

function highlightRelationship(edge) {
    const { cy, edgeReadout } = currentGraph;
    const data = edge.data();
    highlightConnectedElements(cy, edge);
    syncEntryHighlights([data.targetTable], [data.sourceTable]);

    if (!edgeReadout) return;
    if (isShadowRelationship(data)) {
        const label = document.createElement('div');
        label.className = 'structure-graph__edge-readout-meta';
        label.textContent = 'Shadow table';
        edgeReadout.replaceChildren(label, createEdgeReadoutPath(data.sourceTable, data.targetTable));
    } else {
        edgeReadout.replaceChildren(...data.joinConditions.map(pair => createEdgeReadoutPath(
            formatQualifiedEdgeColumn(pair.sourceTable, pair.sourceColumn),
            formatQualifiedEdgeColumn(pair.targetTable, pair.targetColumn),
        )));
    }
    edgeReadout.hidden = false;
    edgeReadout.classList.toggle('is-selected', currentGraph.selectedEdgeId === edge.id());
    edgeReadout.scrollTop = 0;
    positionEdgeReadout(edge);
}

function positionEdgeReadout(edge) {
    const readout = currentGraph?.edgeReadout;
    if (!readout || readout.hidden || !edge?.length) return;

    readout.classList.toggle('is-below', edge.renderedMidpoint().y < currentGraph.cy.height() * 0.4);
}

function hideEdgeReadout() {
    if (!currentGraph?.edgeReadout) {
        return;
    }

    currentGraph.edgeReadout.setAttribute('hidden', 'hidden');
}

function clearVirtualModuleBadges(graph = currentGraph) {
    if (!graph?.virtualModuleBadges) {
        return;
    }

    graph.virtualModuleBadges.forEach(badge => badge.remove());
    graph.virtualModuleBadges.clear();
}

function syncVirtualModuleBadges(graph = currentGraph) {
    if (!graph?.cy || !graph.canvasShell || !graph.virtualModuleBadges) {
        return;
    }

    const activeNodeIds = new Set();

    graph.cy.nodes('.virtual-table').forEach(node => {
        const moduleName = String(node.data('virtualModule') ?? '').trim();

        if (!moduleName) {
            return;
        }

        const nodeId = node.id();
        activeNodeIds.add(nodeId);

        let badge = graph.virtualModuleBadges.get(nodeId);

        if (!badge) {
            badge = document.createElement('div');
            badge.className = 'structure-graph__virtual-module-badge';
            badge.dataset.structureVirtualModuleBadge = node.data('tableName') || '';
            graph.canvasShell.appendChild(badge);
            graph.virtualModuleBadges.set(nodeId, badge);
        }

        badge.textContent = moduleName;
        badge.classList.toggle('is-dimmed', node.hasClass('dimmed'));
        badge.classList.toggle('is-related', node.hasClass('related'));
        badge.classList.toggle('is-selected', node.hasClass('selected'));

        const position = node.renderedPosition();
        const renderedHeight = Number(node.renderedHeight?.() ?? 0);
        const yOffset = Math.max(12, Math.min(22, renderedHeight * 0.24));
        const scale = Math.max(0.72, Math.min(1, graph.cy.zoom()));

        badge.style.left = `${position.x}px`;
        badge.style.top = `${position.y + yOffset}px`;
        badge.style.transform = `translate(-50%, -50%) scale(${scale})`;
    });

    graph.virtualModuleBadges.forEach((badge, nodeId) => {
        if (!activeNodeIds.has(nodeId)) {
            badge.remove();
            graph.virtualModuleBadges.delete(nodeId);
        }
    });
}

function createGraphStateSnapshot(graph = currentGraph) {
    if (!graph?.cy) {
        return null;
    }

    const nodePositions = {};

    graph.cy.nodes().forEach(node => {
        const x = node.position('x');
        const y = node.position('y');

        if (Number.isFinite(x) && Number.isFinite(y)) {
            nodePositions[node.id()] = { x, y };
        }
    });

    if (!Object.keys(nodePositions).length) {
        return null;
    }

    return {
        schemaSignature: getSchemaSignature(graph.schema),
        nodePositions,
        pan: graph.cy.pan(),
        zoom: graph.cy.zoom(),
        inspectorHidden: graph.inspectorHidden,
        selectedTableName: graph.selectedTableName,
        layoutVariant: graph.layoutVariant ?? 0,
    };
}

function persistCurrentGraphState({ persistToStorage = true } = {}) {
    const graphState = createGraphStateSnapshot();

    if (!graphState) {
        return false;
    }

    persistedGraphState = graphState;

    if (persistToStorage) {
        writeStoredGraphState(graphState);
    }

    return true;
}

function scheduleGraphStatePersist(delay = 180) {
    if (!currentGraph || currentGraph.persistStateOnDestroy === false) {
        return;
    }

    if (currentGraph.persistTimer) {
        window.clearTimeout(currentGraph.persistTimer);
    }

    currentGraph.persistTimer = window.setTimeout(() => {
        if (!currentGraph || currentGraph.persistStateOnDestroy === false) {
            return;
        }

        currentGraph.persistTimer = null;
        persistCurrentGraphState();
    }, delay);
}

export function highlightConnectedElements(cy, element) {
    if (!cy || !element) {
        return;
    }

    resetHighlights(cy);
    const allElements = cy.elements();

    if (element.isNode()) {
        const connectedEdges = element.connectedEdges();
        const relatedNodes = connectedEdges.connectedNodes().union(element);
        const highlighted = relatedNodes.union(connectedEdges);

        allElements.difference(highlighted).addClass('dimmed');
        element.addClass('selected');
        relatedNodes.difference(element).addClass('related');
        connectedEdges.addClass('related');
        return;
    }

    const source = element.source();
    const target = element.target();
    const highlighted = source.union(target).union(element);

    allElements.difference(highlighted).addClass('dimmed');
    source.difference(target).addClass('related');
    target.addClass('selected');
    element.addClass('hovered');
}

function destroyCurrentGraph() {
    if (!currentGraph) {
        return;
    }

    if (currentGraph.cy && currentGraph.persistStateOnDestroy !== false) {
        persistCurrentGraphState();
    }

    currentGraph.cleanup.forEach(cleanup => cleanup());
    currentGraph.cleanup = [];

    if (currentGraph.persistTimer) {
        window.clearTimeout(currentGraph.persistTimer);
        currentGraph.persistTimer = null;
    }

    if (currentGraph.resizeObserver) {
        currentGraph.resizeObserver.disconnect();
    }

    clearVirtualModuleBadges(currentGraph);

    if (currentGraph.resizeHandler) {
        window.removeEventListener('resize', currentGraph.resizeHandler);
    }

    if (currentGraph.cy) {
        currentGraph.cy.destroy();
    }

    currentGraph = null;
}

export function resetPersistedStructureGraphState() {
    if (currentGraph?.persistStateOnDestroy !== false) {
        persistCurrentGraphState();
    }

    persistedGraphState = null;

    if (currentGraph) {
        currentGraph.persistStateOnDestroy = false;
    }
}

function syncEntryHighlights(selectedNames = [], relatedNames = []) {
    if (!currentGraph?.root) {
        return;
    }

    const selectedSet = new Set(selectedNames);
    const relatedSet = new Set(relatedNames);
    const scope = currentGraph.root.closest('.view-frame') ?? document;

    scope.querySelectorAll('[data-structure-entry-name]').forEach(node => {
        const tableName = node.dataset.structureEntryName ?? '';
        node.classList.toggle('structure-entry--graph-active', selectedSet.has(tableName));
        node.classList.toggle('structure-entry--graph-related', relatedSet.has(tableName));
    });
}

function getDefaultInspectorMarkup() {
    if (!currentGraph) {
        return clearInspector();
    }

    return currentGraph.initialSelectedTableName
        ? clearInspector()
        : currentGraph.initialInspectorMarkup || clearInspector();
}

function updateOpenDataButton() {
    if (!currentGraph?.openDataButton) {
        return;
    }

    const isEnabled = Boolean(currentGraph.selectedTableName);
    currentGraph.openDataButton.disabled = !isEnabled;
    currentGraph.openDataButton.classList.toggle('is-disabled', !isEnabled);
}

async function copyInspectorDdl(button) {
    const ddlNode = button?.closest('.structure-graph__section')?.querySelector('[data-structure-graph-ddl]');
    const ddl = ddlNode?.textContent ?? '';

    if (!ddl.trim()) {
        showToast('No DDL available to copy.', 'alert');
        return;
    }

    try {
        await navigator.clipboard.writeText(ddl);
        showToast('DDL copied.', 'success');
    } catch (error) {
        showToast('Clipboard access failed.', 'alert');
    }
}

async function copyJoinSql(button) {
    const sqlNode = button?.closest('.structure-graph__section')?.querySelector('[data-structure-graph-join-sql]');
    const sql = sqlNode?.textContent ?? '';

    if (!sql.trim()) {
        showToast('No join SQL available to copy.', 'alert');
        return;
    }

    try {
        await navigator.clipboard.writeText(sql);
        showToast('Join SQL copied.', 'success');
    } catch (error) {
        showToast('Clipboard access failed.', 'alert');
    }
}

function syncInspectorLayout() {
    if (!currentGraph?.root) {
        return;
    }

    currentGraph.root.classList.toggle('is-inspector-hidden', currentGraph.inspectorHidden);
    currentGraph.cy?.resize();
}

function updateInspectorToggleButton() {
    if (!currentGraph?.inspectorToggleButton) {
        return;
    }

    currentGraph.inspectorToggleButton.classList.toggle('is-active', currentGraph.inspectorHidden);
    currentGraph.inspectorToggleButton.setAttribute('aria-pressed', currentGraph.inspectorHidden ? 'true' : 'false');
    const icon = document.createElement('span');
    const label = currentGraph.inspectorHidden ? 'Show Inspector' : 'Hide Inspector';

    icon.className = 'material-symbols-outlined text-sm';
    icon.textContent = currentGraph.inspectorHidden ? 'right_panel_open' : 'right_panel_close';
    currentGraph.inspectorToggleButton.replaceChildren(icon, document.createTextNode(` ${label}`));
}

function clearSelection() {
    if (!currentGraph) {
        return;
    }

    hideEdgeReadout();
    currentGraph.selectedTableName = null;
    currentGraph.selectedEdgeId = null;
    resetHighlights(currentGraph.cy);
    syncEntryHighlights();
    replaceChildrenFromRenderedMarkup(currentGraph.inspector, getDefaultInspectorMarkup());
    updateOpenDataButton();
    syncVirtualModuleBadges();
    clearStructureSelection();
}

function applyTableSelection(node, { focus = true } = {}) {
    if (!currentGraph || !node) {
        return null;
    }

    hideEdgeReadout();
    const tableData = node.data('table');
    currentGraph.selectedEdgeId = null;
    currentGraph.selectedTableName = tableData.name;
    replaceChildrenFromRenderedMarkup(currentGraph.inspector, renderInspector(tableData, currentGraph.schema.tables));
    currentGraph.inspector.scrollTop = 0;
    highlightConnectedElements(currentGraph.cy, node);
    syncEntryHighlights([tableData.name]);
    updateOpenDataButton();
    syncVirtualModuleBadges();

    if (focus) {
        currentGraph.cy.animate(
            {
                fit: {
                    eles: node.closedNeighborhood(),
                    padding: 120,
                },
                duration: 240,
            },
            {
                queue: false,
            },
        );
    }

    return node;
}

function applyEdgeSelection(edge) {
    if (!currentGraph || !edge) {
        return null;
    }

    currentGraph.selectedTableName = null;
    currentGraph.selectedEdgeId = edge.id();
    replaceChildrenFromRenderedMarkup(currentGraph.inspector, renderJoinInspector(edge.data()));
    currentGraph.inspector.scrollTop = 0;
    highlightRelationship(edge);
    updateOpenDataButton();
    syncVirtualModuleBadges();
    return edge;
}

function restoreGraphState() {
    if (!currentGraph) {
        return;
    }

    if (currentGraph.selectedTableName) {
        const selectedNode = currentGraph.cy.getElementById(getTableId(currentGraph.selectedTableName));

        if (selectedNode.nonempty()) {
            highlightConnectedElements(currentGraph.cy, selectedNode);
            syncEntryHighlights([currentGraph.selectedTableName]);
            return;
        }
    }

    if (currentGraph.selectedEdgeId) {
        const selectedEdge = currentGraph.cy.getElementById(currentGraph.selectedEdgeId);

        if (selectedEdge.nonempty()) {
            highlightRelationship(selectedEdge);
            return;
        }
    }

    resetHighlights(currentGraph.cy);
    syncEntryHighlights();
    updateOpenDataButton();
}

function getSortedGraphNodes(nodes) {
    return nodes
        .toArray()
        .sort((left, right) => String(left.data('tableName')).localeCompare(String(right.data('tableName'))));
}

function getIncomingAverageY(node) {
    const incomingY = [];

    node.incomers('edge').forEach(edge => {
        const y = edge.source().position('y');

        if (Number.isFinite(y)) {
            incomingY.push(y);
        }
    });

    if (!incomingY.length) {
        return null;
    }

    return incomingY.reduce((sum, value) => sum + value, 0) / incomingY.length;
}

function getLayoutVariantOffset(variant, rank, index, axis) {
    if (!variant) {
        return 0;
    }

    const factor = axis === 'x' ? 28 : 46;
    const wave = axis === 'x' ? Math.cos : Math.sin;

    return wave((variant + 1) * (rank + 1.7) * (index + 2.3)) * factor;
}

function applyReadableLayoutPositions(cy, { variant = 0 } = {}) {
    const nodes = getSortedGraphNodes(cy.nodes());

    if (!nodes.length) {
        return;
    }

    const geometry = getReadableLayoutGeometry(variant);
    const rankById = new Map(nodes.map(node => [node.id(), 0]));
    const incoming = new Map(nodes.map(node => [node.id(), node.indegree(false)]));
    const remaining = new Map(nodes.map(node => [node.id(), node]));
    const ready = nodes.filter(node => incoming.get(node.id()) === 0);

    // Place each node once. If only cycles remain, start at a stable node and ignore back edges.
    while (remaining.size) {
        const source = ready.pop() ?? remaining.values().next().value;
        remaining.delete(source.id());
        source.outgoers('edge').forEach(edge => {
            const id = edge.target().id();
            const target = remaining.get(id);
            if (!target) return;
            rankById.set(id, Math.max(rankById.get(id), rankById.get(source.id()) + 1));
            incoming.set(id, incoming.get(id) - 1);
            if (incoming.get(id) === 0) ready.push(target);
        });
    }

    const connectedNodes = nodes.filter(node => node.connectedEdges().nonempty());
    const isolatedNodes = nodes.filter(node => node.connectedEdges().empty());
    const nodesByRank = new Map();

    connectedNodes.forEach(node => {
        const rank = rankById.get(node.id()) ?? 0;
        const group = nodesByRank.get(rank) ?? [];

        group.push(node);
        nodesByRank.set(rank, group);
    });

    const ranks = [...nodesByRank.keys()].sort((left, right) => left - right);
    const maxRank = ranks.at(-1) ?? 0;
    const connectedBaseX = -(maxRank * geometry.rankSpacing) / 2;
    const rows = Math.max(1, ...ranks.map(rank => nodesByRank.get(rank).length));
    const isolatedY = -((rows + 1) / 2) * geometry.rowSpacing;

    ranks.forEach(rank => {
        const group = (nodesByRank.get(rank) ?? []).sort((left, right) => {
            const leftAverageY = getIncomingAverageY(left);
            const rightAverageY = getIncomingAverageY(right);

            if (leftAverageY !== null && rightAverageY !== null && leftAverageY !== rightAverageY) {
                return leftAverageY - rightAverageY;
            }

            const degreeDelta = right.degree(false) - left.degree(false);

            if (degreeDelta !== 0) {
                return degreeDelta;
            }

            return String(left.data('tableName')).localeCompare(String(right.data('tableName')));
        });

        group.forEach((node, index) => {
            node.position({
                x:
                    connectedBaseX +
                    rank * geometry.rankSpacing +
                    getLayoutVariantOffset(geometry.variant, rank, index, 'x'),
                y:
                    (index - (group.length - 1) / 2) * geometry.rowSpacing +
                    (rank % 2 === 0 ? 0 : 58) +
                    getLayoutVariantOffset(geometry.variant, rank, index, 'y'),
            });
        });
    });

    isolatedNodes.forEach((node, index) => {
        node.position({
            x:
                (index - (isolatedNodes.length - 1) / 2) * geometry.isolatedSpacing +
                getLayoutVariantOffset(geometry.variant, -1, index, 'x'),
            y: isolatedY + getLayoutVariantOffset(geometry.variant, -1, index, 'y'),
        });
    });
}

function runLayout(cy, onStop, { randomize = false } = {}) {
    if (currentGraph) {
        currentGraph.layoutVariant = randomize ? (currentGraph.layoutVariant ?? 0) + 1 : 0;
    }

    applyReadableLayoutPositions(cy, { variant: currentGraph?.layoutVariant ?? 0 });
    cy.fit(cy.elements(), 36);
    syncVirtualModuleBadges();

    if (typeof onStop === 'function') {
        onStop();
    }

    persistCurrentGraphState();
}

function restorePersistedViewport(cy, persistedState) {
    if (!persistedState?.nodePositions) {
        return false;
    }

    cy.batch(() => {
        cy.nodes().forEach(node => {
            const nextPosition = persistedState.nodePositions[node.id()];

            if (!nextPosition) {
                return;
            }

            node.position(nextPosition);
        });
    });

    if (typeof persistedState.zoom === 'number') {
        cy.zoom(persistedState.zoom);
    }

    if (persistedState.pan) {
        cy.pan(persistedState.pan);
    }

    syncVirtualModuleBadges();

    return true;
}

export function setupToolbar(cy) {
    if (!currentGraph) {
        return () => {};
    }

    const { root } = currentGraph;
    const openDataButton = root.querySelector('[data-structure-graph-action="open-data"]');
    const inspectorToggleButton = root.querySelector('[data-structure-graph-action="toggle-inspector"]');

    currentGraph.openDataButton = openDataButton;
    currentGraph.inspectorToggleButton = inspectorToggleButton;
    updateOpenDataButton();
    updateInspectorToggleButton();
    syncInspectorLayout();

    const onToolbarClick = async event => {
        const button = event.target.closest('[data-structure-graph-action]');

        if (!button) {
            return;
        }

        switch (button.dataset.structureGraphAction) {
            case 'fit':
                cy.fit(cy.elements(), 60);
                scheduleGraphStatePersist();
                break;
            case 'relayout':
                runLayout(cy, () => {
                    if (currentGraph?.selectedTableName) {
                        const selectedNode = cy.getElementById(getTableId(currentGraph.selectedTableName));
                        if (selectedNode.nonempty()) {
                            applyTableSelection(selectedNode, { focus: false });
                        }
                    }
                }, { randomize: true });
                break;
            case 'clear':
                clearSelection();
                break;
            case 'open-data':
                if (currentGraph?.selectedTableName) {
                    window.location.hash = dataTablePath('browse', currentGraph.selectedTableName, currentGraph.connectionId);
                }
                break;
            case 'toggle-inspector':
                currentGraph.inspectorHidden = !currentGraph.inspectorHidden;
                storeInspectorHidden(currentGraph.inspectorHidden);
                updateInspectorToggleButton();
                syncInspectorLayout();
                scheduleGraphStatePersist();
                break;
            case 'copy-ddl':
                await copyInspectorDdl(button);
                break;
            case 'copy-join-sql':
                await copyJoinSql(button);
                break;
            default:
        }
    };

    root.addEventListener('click', onToolbarClick);

    return () => {
        root.removeEventListener('click', onToolbarClick);
    };
}

export function teardownStructureGraph() {
    mountVersion += 1;
    destroyCurrentGraph();
}

export async function mountStructureGraph(snapshot) {
    const root = document.querySelector('[data-structure-graph-root]');

    if (!root) {
        teardownStructureGraph();
        return;
    }

    const version = ++mountVersion;
    destroyCurrentGraph();

    const canvas = root.querySelector('[data-structure-graph-canvas]');
    const inspector = root.querySelector('[data-structure-graph-inspector]');
    const empty = root.querySelector('[data-structure-graph-empty]');
    const canvasShell = canvas?.closest('.structure-graph__canvas-shell');
    const edgeReadout = root.querySelector('[data-structure-graph-edge-readout]');
    const schema = snapshot.structure.data?.graph ?? { tables: [] };

    if (!(canvas instanceof HTMLElement) || !(inspector instanceof HTMLElement)) {
        return;
    }

    canvas.querySelector('[data-structure-graph-error]')?.remove();
    if (!schema.tables?.length) {
        empty?.removeAttribute('hidden');
        replaceChildrenFromRenderedMarkup(inspector, clearInspector());
        return;
    }

    empty?.setAttribute('hidden', 'hidden');
    const isCurrent = () => version === mountVersion && root.isConnected &&
        root.contains(canvas) && root.contains(inspector);
    let cy;
    try {
        const { default: cytoscape } = await import('/vendor/cytoscape/dist/cytoscape.esm.min.mjs');
        if (!isCurrent()) return;
        cytoscapeFactory = cytoscape;
        cy = createCytoscapeInstance(canvas, buildGraphElements(schema));
    } catch (error) {
        if (!isCurrent()) return;
        replaceChildrenFromRenderedMarkup(canvas, `
          <div class="structure-graph__empty" role="alert" data-structure-graph-error>
            <div class="structure-graph__title">Graph unavailable</div>
            <p>Reload the page to try again.</p>
          </div>
        `);
        throw error;
    }

    const { schemaSignature, state: cachedState } = getPersistedGraphState(schema);

    currentGraph = {
        connectionId: snapshot.connections?.active?.id,
        root,
        canvas,
        canvasShell: canvasShell instanceof HTMLElement ? canvasShell : null,
        edgeReadout: edgeReadout instanceof HTMLElement ? edgeReadout : null,
        inspector,
        initialInspectorMarkup: inspector.innerHTML,
        initialSelectedTableName: null,
        schemaSignature,
        schema,
        cy,
        cleanup: [],
        resizeObserver: null,
        resizeHandler: null,
        openDataButton: null,
        inspectorToggleButton: null,
        inspectorHidden: cachedState?.inspectorHidden ?? readStoredInspectorHidden(),
        layoutVariant: cachedState?.layoutVariant ?? 0,
        persistStateOnDestroy: true,
        selectedEdgeId: null,
        selectedTableName: null,
        virtualModuleBadges: new Map(),
    };

    currentGraph.cleanup.push(setupToolbar(cy));

    const persistBeforeUnload = () => {
        persistCurrentGraphState();
    };

    window.addEventListener('beforeunload', persistBeforeUnload);
    currentGraph.cleanup.push(() => {
        window.removeEventListener('beforeunload', persistBeforeUnload);
    });

    cy.on('tap', 'node', event => {
        applyTableSelection(event.target, { focus: false });
        scheduleGraphStatePersist();
    });

    cy.on('tap', event => {
        if (event.target === cy) {
            clearSelection();
        }
    });

    cy.on('tap', 'edge', event => {
        applyEdgeSelection(event.target);
        scheduleGraphStatePersist();
    });

    cy.on('dragfree', 'node', () => {
        syncVirtualModuleBadges();
        scheduleGraphStatePersist(0);
    });

    cy.on('position drag', 'node', () => {
        syncVirtualModuleBadges();
    });

    let previewedEdge = null;
    cy.on('mouseover', 'edge', event => {
        previewedEdge = event.target.id();
        highlightRelationship(event.target);
        syncVirtualModuleBadges();
    });

    const endPreview = () => {
        if (!previewedEdge) return;
        const selected = previewedEdge === currentGraph.selectedEdgeId;
        previewedEdge = null;
        if (selected) return;

        hideEdgeReadout();
        restoreGraphState();
        syncVirtualModuleBadges();
    };
    cy.on('mouseout', 'edge', endPreview);
    canvas.addEventListener('mouseleave', endPreview);
    currentGraph.cleanup.push(() => canvas.removeEventListener('mouseleave', endPreview));

    cy.on('pan zoom resize', () => {
        endPreview();
        if (currentGraph?.selectedEdgeId) {
            positionEdgeReadout(cy.getElementById(currentGraph.selectedEdgeId));
        }
        syncVirtualModuleBadges();
        scheduleGraphStatePersist(300);
    });

    const selectedTableName = snapshot.structure.data?.grouped?.tables?.some(
        table => table.name === snapshot.structure.selectedName,
    )
        ? snapshot.structure.selectedName
        : null;

    currentGraph.initialSelectedTableName = selectedTableName;

    if (restorePersistedViewport(cy, cachedState)) {
        if (selectedTableName) {
            const selectedNode = cy.getElementById(getTableId(selectedTableName));
            if (selectedNode.nonempty()) {
                applyTableSelection(selectedNode, { focus: false });
            } else {
                restoreGraphState();
            }
        } else {
            restoreGraphState();
        }
    } else {
        runLayout(cy, () => {
            if (!currentGraph || version !== mountVersion) {
                return;
            }

            if (selectedTableName) {
                const selectedNode = cy.getElementById(getTableId(selectedTableName));
                if (selectedNode.nonempty()) {
                    applyTableSelection(selectedNode, { focus: false });
                }
            }
        });
    }

    syncVirtualModuleBadges();

    if (typeof ResizeObserver === 'function') {
        currentGraph.resizeObserver = new ResizeObserver(() => {
            cy.resize();
            syncVirtualModuleBadges();
        });
        currentGraph.resizeObserver.observe(canvas);
    } else {
        currentGraph.resizeHandler = () => {
            cy.resize();
            syncVirtualModuleBadges();
        };
        window.addEventListener('resize', currentGraph.resizeHandler);
    }
}
