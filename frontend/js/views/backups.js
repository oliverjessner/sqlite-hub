import { renderStatusBadge } from '../components/badges.js';
import { renderPageHeader } from '../components/pageHeader.js';
import {
    escapeHtml,
    formatBytes,
    formatCellValue,
    formatCompactDateTime,
    formatDateTime,
    formatNumber,
    truncateMiddle,
} from '../utils/format.js';

const STATUS_TONE = {
    creating: 'muted',
    verifying: 'muted',
    verified: 'success',
    failed: 'alert',
    restoring: 'muted',
};

function formatStatus(value) {
    return String(value ?? 'unknown')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, letter => letter.toUpperCase());
}

function renderBackupStatus(backup) {
    if (!backup.fileExists) {
        return renderStatusBadge('File Missing', 'alert');
    }

    return renderStatusBadge(formatStatus(backup.status), STATUS_TONE[backup.status] ?? 'muted');
}

function isBackupBusy(backup, state) {
    return Boolean(state.backups.operationLoading) || ['creating', 'verifying', 'restoring'].includes(backup.status);
}

function isBackupForActiveConnection(backup, state) {
    const activeConnection = state.connections.active;

    if (!activeConnection) {
        return false;
    }

    if (backup.connectionId && String(backup.connectionId) === String(activeConnection.id)) {
        return true;
    }

    return Boolean(backup.sourcePath && activeConnection.path && backup.sourcePath === activeConnection.path);
}

function renderBackupMetadataItem(label, value, extraClass = '') {
    return `
      <div class="min-w-0 border border-outline-variant/10 bg-surface-container-lowest px-3 py-2 ${extraClass}">
        <div class="font-mono text-[9px] uppercase tracking-[0.16em] text-on-surface-variant/45">${escapeHtml(label)}</div>
        <div class="mt-1 break-words font-mono text-[10px] uppercase tracking-[0.1em] text-on-surface/80">${escapeHtml(value)}</div>
      </div>
    `;
}

function renderBackupMetadata(backup) {
    return `
      <div class="grid min-w-0 grid-cols-2 gap-2">
        ${renderBackupMetadataItem('Size', formatBytes(backup.sizeBytes))}
        <div class="min-w-0 border border-outline-variant/10 bg-surface-container-lowest px-3 py-2">
          <div class="font-mono text-[9px] uppercase tracking-[0.16em] text-on-surface-variant/45">Status</div>
          <div class="mt-1">${renderBackupStatus(backup)}</div>
        </div>
        ${renderBackupMetadataItem('SQLite Hub', backup.sqliteHubVersion ? `v${backup.sqliteHubVersion}` : 'n/a')}
        ${renderBackupMetadataItem('SQLite', backup.sqliteVersion ? `v${backup.sqliteVersion}` : 'n/a')}
      </div>
    `;
}

function getBackupsUsageSummary(items = []) {
    return items.reduce(
        (summary, backup) => {
            const sizeBytes = Number(backup.sizeBytes ?? 0);
            const fileExists = backup.fileExists !== false;

            summary.backupCount += 1;

            if (fileExists) {
                summary.availableCount += 1;
                summary.totalSizeBytes += Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : 0;
            } else {
                summary.missingCount += 1;
            }

            return summary;
        },
        {
            totalSizeBytes: 0,
            backupCount: 0,
            availableCount: 0,
            missingCount: 0,
        },
    );
}

function renderBackupUsageSummary(state) {
    const summary = getBackupsUsageSummary(state.backups.items);
    const details = [
        `${formatNumber(summary.availableCount)} available`,
        summary.missingCount ? `${formatNumber(summary.missingCount)} missing` : '',
    ]
        .filter(Boolean)
        .join(' // ');

    return `
    <div class="mb-4 grid gap-3 border border-outline-variant/10 bg-surface-container-low px-4 py-4 md:grid-cols-[minmax(14rem,1fr)_minmax(10rem,0.45fr)]">
      <div class="min-w-0">
        <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/55">Total backup usage</div>
        <div class="mt-1 font-body text-2xl font-black uppercase text-primary-container">${escapeHtml(formatBytes(summary.totalSizeBytes))}</div>
      </div>
      <div class="min-w-0 border border-outline-variant/10 bg-surface-container-lowest px-3 py-2">
        <div class="font-mono text-[9px] uppercase tracking-[0.16em] text-on-surface-variant/45">Backups</div>
        <div class="mt-1 font-mono text-[10px] uppercase tracking-[0.1em] text-on-surface/80">
          ${escapeHtml(formatNumber(summary.backupCount))}${details ? ` // ${escapeHtml(details)}` : ''}
        </div>
      </div>
    </div>
  `;
}

function renderBackupRows(state) {
    return state.backups.items
        .map(backup => {
            const busy = isBackupBusy(backup, state);
            const canRestore = backup.status === 'verified' && backup.fileExists && !busy && !state.connections.active?.readOnly;
            const canCompare =
                backup.status === 'verified' && backup.fileExists && !busy && isBackupForActiveConnection(backup, state);
            const canDownload = backup.fileExists && !busy;
            const canEdit = !busy;
            const canDelete = !busy;

            return `
        <div class="grid min-w-[76rem] gap-5 px-4 py-5 xl:grid-cols-[minmax(18rem,1.2fr)_minmax(17rem,0.85fr)_minmax(18rem,1fr)_14rem]">
          <div class="min-w-0 space-y-2">
              <div class="break-words font-body text-sm font-black uppercase text-on-surface">${escapeHtml(backup.name)}</div>
              <div class="font-mono text-[10px] uppercase tracking-[0.12em] text-on-surface-variant/45" title="${escapeHtml(backup.path)}">
                ${escapeHtml(truncateMiddle(backup.fileName || backup.path, 48))}
              </div>
              <div class="font-mono text-[10px] uppercase tracking-[0.12em] text-on-surface-variant/55">
                Created // ${escapeHtml(formatCompactDateTime(backup.createdAt))}
              </div>
              <div class="font-mono text-[10px] uppercase tracking-[0.12em] text-on-surface-variant/45">
                PK // ${escapeHtml(backup.id)}
              </div>
          </div>
          <div class="min-w-0">
            ${renderBackupMetadata(backup)}
          </div>
          <div class="min-w-0">
            <div class="mb-2 flex items-center justify-between gap-3">
              <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/45">Note</div>
              <button class="standard-button flex-none" data-action="open-edit-backup-modal" data-backup-id="${escapeHtml(backup.id)}" type="button" ${canEdit ? '' : 'disabled'}>
                <span class="material-symbols-outlined text-sm">edit_note</span>
                Edit
              </button>
            </div>
            <div class="min-h-20 border border-outline-variant/10 bg-surface-container-lowest px-3 py-3">
              <div class="max-w-full whitespace-pre-wrap break-words text-xs leading-6 text-on-surface-variant/70 [overflow-wrap:anywhere]">
                ${backup.notes ? escapeHtml(backup.notes) : '<span class="text-on-surface-variant/35">No notes</span>'}
                ${backup.errorMessage ? `<div class="mt-2 text-error">${escapeHtml(backup.errorMessage)}</div>` : ''}
              </div>
            </div>
          </div>
          <div class="min-w-0">
            <div class="flex min-w-0 flex-col items-stretch gap-2">
              <button class="standard-button" data-action="open-compare-backup-drawer" data-backup-id="${escapeHtml(backup.id)}" type="button" ${canCompare ? '' : 'disabled'}>
                <span class="material-symbols-outlined text-sm">difference</span>
                Compare with current
              </button>
              <button class="standard-button" data-action="open-restore-backup-modal" data-backup-id="${escapeHtml(backup.id)}" type="button" ${canRestore ? '' : 'disabled'}>
                <span class="material-symbols-outlined text-sm">restore</span>
                Restore
              </button>
              <button class="standard-button" data-action="download-backup" data-backup-id="${escapeHtml(backup.id)}" type="button" ${canDownload ? '' : 'disabled'}>
                <span class="material-symbols-outlined text-sm">download</span>
                Download
              </button>
              <button class="delete-button" data-action="open-delete-backup-modal" data-backup-id="${escapeHtml(backup.id)}" type="button" ${canDelete ? '' : 'disabled'}>
                <span class="material-symbols-outlined text-sm">delete</span>
                Delete
              </button>
            </div>
          </div>
        </div>
      `;
        })
        .join('');
}

function renderBackupsBody(state) {
    if (state.backups.loading) {
        return `
      <div class="flex min-h-[280px] items-center justify-center border border-outline-variant/10 bg-surface-container-low">
        <div class="text-center text-on-surface-variant/40">
          <span class="material-symbols-outlined mb-3 text-4xl">progress_activity</span>
          <p class="font-mono text-[10px] uppercase tracking-[0.22em]">LOADING_BACKUPS</p>
        </div>
      </div>
    `;
    }

    if (state.backups.error) {
        return `
      <div class="border border-error/20 bg-error-container/10 px-6 py-5 text-sm text-on-surface">
        <div class="font-body text-xs font-bold uppercase tracking-[0.18em] text-error">
          ${escapeHtml(state.backups.error.code)}
        </div>
        <div class="mt-2">${escapeHtml(state.backups.error.message)}</div>
      </div>
    `;
    }

    if (!state.backups.items.length) {
        return `
      <div class="border border-dashed border-outline-variant/20 bg-surface-container-low px-8 py-10 text-center">
        <span class="material-symbols-outlined mb-3 text-5xl text-on-surface-variant/25">inventory_2</span>
        <p class="font-body text-xl font-black uppercase tracking-tight text-primary-container">
          No backups yet
        </p>
        <p class="mx-auto mt-3 max-w-xl text-sm leading-7 text-on-surface-variant/65">
          Create a backup to protect your database before making significant changes.
        </p>
        <div class="mt-6 flex items-center justify-center">
          <button class="signature-button" data-action="open-create-backup-modal" type="button">
            <span class="material-symbols-outlined text-sm">inventory_2</span>
            Create backup
          </button>
        </div>
      </div>
    `;
    }

    return `
    ${renderBackupUsageSummary(state)}
    <div class="overflow-auto border border-outline-variant/10 bg-surface-container-low">
      <div class="grid min-w-[76rem] grid-cols-[minmax(18rem,1.2fr)_minmax(17rem,0.85fr)_minmax(18rem,1fr)_14rem] gap-5 border-b border-outline-variant/10 bg-surface-container px-4 py-3 font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/55">
        <div>Backup</div>
        <div>Metadata</div>
        <div>Note</div>
        <div class="text-right">Actions</div>
      </div>
      <div class="divide-y divide-outline-variant/10">
        ${renderBackupRows(state)}
      </div>
    </div>
  `;
}

function formatDiffMetric(value) {
    return value === null || value === undefined ? '-' : formatNumber(value);
}

function formatDiffValue(value) {
    if (value && typeof value === 'object' && value.__type === 'integer') {
        return value.value;
    }

    return formatCellValue(value);
}

function hasBackupDiffChanges(summary = {}) {
    return Boolean(
        Number(summary.schemaChanges ?? 0) ||
            Number(summary.rowsAdded ?? 0) ||
            Number(summary.rowsChanged ?? 0) ||
            Number(summary.rowsRemoved ?? 0) ||
            Number(summary.skippedTables ?? 0),
    );
}

function renderBackupDiffSummary(summary = {}, preview) {
    const items = [
        ['Schema', 'Schema changes', summary.schemaChanges],
        ['Added', 'Rows added', summary.rowsAdded, '+'],
        ['Changed', 'Rows changed', summary.rowsChanged],
        ['Removed', 'Rows removed', summary.rowsRemoved, '−'],
        ['Skipped', 'Skipped tables', summary.skippedTables],
    ];
    const skipped = summary.skippedTables;

    return `
    <dl class="backup-diff-summary">
      ${items.map(([label, description, value, sign = '']) => `
        <div>
          <dt aria-label="${description}">${label}</dt>
          <dd>${value > 0 ? sign : ''}${formatDiffMetric(value)}</dd>
        </div>
      `).join('')}
    </dl>
    ${skipped > 0 ? `
      <p class="mt-2 text-sm text-primary-container" data-backup-diff-skipped>
        Row counts exclude ${formatNumber(skipped)} skipped ${skipped === 1 ? 'table' : 'tables'}.
        ${preview ? `Restoring will replace ${skipped === 1 ? 'that table' : 'those tables'} too.` : ''}
      </p>
    ` : ''}
  `;
}

function renderBackupDiffTabs(activeTab) {
    return `
    <div class="mt-5 flex flex-col items-start gap-2">
      <div class="charts-height-toggle" role="group" aria-label="Backup diff view">
        <button
          class="standard-button charts-height-toggle__button ${activeTab === 'schema' ? 'is-active' : ''}"
          aria-pressed="${activeTab === 'schema' ? 'true' : 'false'}"
          data-action="set-backup-diff-tab"
          data-tab="schema"
          type="button"
        >
          Schema
        </button>
        <button
          class="standard-button charts-height-toggle__button ${activeTab === 'data' ? 'is-active' : ''}"
          aria-pressed="${activeTab === 'data' ? 'true' : 'false'}"
          data-action="set-backup-diff-tab"
          data-tab="data"
          type="button"
        >
          Data
        </button>
      </div>
    </div>
  `;
}

function getSchemaObjectLabel(objectType) {
    return (
        {
            table: 'table',
            column: 'column',
            index: 'index',
            foreign_key: 'foreign key',
            view: 'view',
            trigger: 'trigger',
        }[objectType] || objectType || 'object'
    );
}

function getSchemaActionIcon(action) {
    return (
        {
            added: '+',
            changed: '~',
            removed: '-',
        }[action] || '*'
    );
}

function getSchemaActionLabel(action) {
    return (
        {
            added: 'Added',
            changed: 'Changed',
            removed: 'Removed',
        }[action] || 'Updated'
    );
}

function renderSchemaDefinitionPair(change) {
    if (!change.before && !change.after) {
        return '';
    }

    return `
    <div class="mt-2 grid gap-2 text-[11px]">
      <div class="border border-outline-variant/10 bg-surface-container px-3 py-2">
        <div class="font-mono text-[9px] uppercase tracking-[0.16em] text-on-surface-variant/45">Backup</div>
        <div class="mt-1 whitespace-pre-wrap break-words font-mono text-on-surface-variant/75 [overflow-wrap:anywhere]">${escapeHtml(change.before || '-')}</div>
      </div>
      <div class="border border-outline-variant/10 bg-surface-container px-3 py-2">
        <div class="font-mono text-[9px] uppercase tracking-[0.16em] text-on-surface-variant/45">Current</div>
        <div class="mt-1 whitespace-pre-wrap break-words font-mono text-on-surface-variant/75 [overflow-wrap:anywhere]">${escapeHtml(change.after || '-')}</div>
      </div>
    </div>
  `;
}

function renderSchemaChange(change) {
    const name = change.name || change.definition || getSchemaObjectLabel(change.objectType);
    const detail =
        change.action === 'changed'
            ? ''
            : change.definition && change.definition !== name
              ? `: ${change.definition}`
              : '';

    return `
    <div class="border-l border-outline-variant/20 pl-3">
      <div class="font-mono text-[12px] text-on-surface/80 [overflow-wrap:anywhere]">
        ${escapeHtml(getSchemaActionIcon(change.action))}
        ${escapeHtml(getSchemaActionLabel(change.action))}
        ${escapeHtml(getSchemaObjectLabel(change.objectType))}: ${escapeHtml(name)}${escapeHtml(detail)}
      </div>
      ${renderSchemaDefinitionPair(change)}
    </div>
  `;
}

function renderSchemaEntry(entry, fallbackAction) {
    const changes = Array.isArray(entry.changes)
        ? entry.changes
        : [
              {
                  action: fallbackAction,
                  objectType: entry.type,
                  name: entry.name,
                  definition: entry.definition,
              },
          ];

    return `
    <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-4">
      <div class="font-mono text-sm text-on-surface [overflow-wrap:anywhere]">${escapeHtml(entry.name)}</div>
      <div class="mt-3 space-y-3">
        ${changes.map(renderSchemaChange).join('')}
      </div>
    </div>
  `;
}

function renderSchemaGroup(title, entries, fallbackAction) {
    return `
    <section class="space-y-3">
      <div class="text-sm font-bold text-on-surface-variant">${escapeHtml(title)}</div>
      ${
          entries?.length
              ? `<div class="space-y-3">${entries.map(entry => renderSchemaEntry(entry, fallbackAction)).join('')}</div>`
              : '<div class="border border-dashed border-outline-variant/15 bg-surface-container px-4 py-3 text-sm text-on-surface-variant/50">No changes in this group.</div>'
      }
    </section>
  `;
}

function renderBackupDiffSchema(diff) {
    const schema = diff?.schema ?? { added: [], changed: [], removed: [] };

    return `
    <div class="mt-5 space-y-5">
      ${renderSchemaGroup('Added', schema.added, 'added')}
      ${renderSchemaGroup('Changed', schema.changed, 'changed')}
      ${renderSchemaGroup('Removed', schema.removed, 'removed')}
    </div>
  `;
}

function renderSampleValueRows(sample, valueLabel) {
    const entries = Object.entries(sample.values ?? {});

    if (!entries.length) {
        return '';
    }

    return `
    <div class="overflow-auto border border-outline-variant/10">
      <table class="min-w-full border-collapse text-left text-xs">
        <thead class="bg-surface-container">
          <tr class="font-mono text-[10px] uppercase tracking-[0.16em] text-on-surface-variant/55">
            <th class="px-3 py-2 font-normal">Column</th>
            <th class="px-3 py-2 font-normal">${escapeHtml(valueLabel)}</th>
          </tr>
        </thead>
        <tbody>
          ${entries
              .map(
                  ([column, value]) => `
              <tr class="border-t border-outline-variant/10">
                <td class="px-3 py-2 font-mono text-on-surface-variant/70">${escapeHtml(column)}</td>
                <td class="px-3 py-2 text-on-surface">${escapeHtml(formatDiffValue(value))}</td>
              </tr>
            `,
              )
              .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderChangedRowSample(sample) {
    return `
    <div class="space-y-2 border border-outline-variant/10 bg-surface-container-lowest px-4 py-3">
      <div class="break-words font-body text-sm font-black text-on-surface">${escapeHtml(sample.identityLabel || 'Row')}</div>
      <div class="overflow-auto border border-outline-variant/10">
        <table class="min-w-full border-collapse text-left text-xs">
          <thead class="bg-surface-container">
            <tr class="font-mono text-[10px] uppercase tracking-[0.16em] text-on-surface-variant/55">
              <th class="px-3 py-2 font-normal">Column</th>
              <th class="px-3 py-2 font-normal">Backup</th>
              <th class="px-3 py-2 font-normal">Current</th>
            </tr>
          </thead>
          <tbody>
            ${(sample.columns ?? [])
                .map(
                    column => `
                <tr class="border-t border-outline-variant/10">
                  <td class="px-3 py-2 font-mono text-on-surface-variant/70">${escapeHtml(column.name)}</td>
                  <td class="px-3 py-2 text-on-surface">${escapeHtml(formatDiffValue(column.backup))}</td>
                  <td class="px-3 py-2 text-on-surface">${escapeHtml(formatDiffValue(column.current))}</td>
                </tr>
              `,
                )
                .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderAddedOrRemovedSample(sample, valueLabel) {
    return `
    <div class="space-y-2 border border-outline-variant/10 bg-surface-container-lowest px-4 py-3">
      ${sample.identityLabel ? `<div class="break-words font-body text-sm font-black text-on-surface">${escapeHtml(sample.identityLabel)}</div>` : ''}
      ${renderSampleValueRows(sample, valueLabel)}
    </div>
  `;
}

function renderDataSampleGroup(title, samples, renderer) {
    if (!samples?.length) {
        return '';
    }

    return `
    <section class="space-y-3">
      <div class="font-mono text-[10px] uppercase tracking-[0.2em] text-on-surface-variant/50">${escapeHtml(title)}</div>
      <div class="space-y-3">${samples.map(renderer).join('')}</div>
    </section>
  `;
}

function renderDataTableDetails(table, preview) {
    const sampleMarkup = [
        renderDataSampleGroup('Rows added', table.samples?.added, sample =>
            renderAddedOrRemovedSample(sample, preview ? 'Backup' : 'Current'),
        ),
        renderDataSampleGroup('Rows changed', table.samples?.changed, renderChangedRowSample),
        renderDataSampleGroup('Rows removed', table.samples?.removed, sample =>
            renderAddedOrRemovedSample(sample, preview ? 'Current' : 'Backup'),
        ),
    ]
        .filter(Boolean)
        .join('');

    if (!sampleMarkup) {
        return `
      <div class="border-t border-outline-variant/10 px-4 py-3 text-sm text-on-surface-variant/50">
        No sample rows returned for this table.
      </div>
    `;
    }

    return `<div class="space-y-4 border-t border-outline-variant/10 px-4 py-4">${sampleMarkup}</div>`;
}

function renderDataTableRow(table, preview) {
    const canExpand =
        table.status === 'comparable' &&
        ((table.samples?.added?.length ?? 0) ||
            (table.samples?.changed?.length ?? 0) ||
            (table.samples?.removed?.length ?? 0));
    const summary = `
      <div class="backup-diff-row text-on-surface">
        <div class="min-w-0">
          <div class="font-mono">${escapeHtml(table.name)}</div>
          <div class="mt-1 text-on-surface-variant/80" title="${escapeHtml(table.reason ?? '')}">
            ${escapeHtml(table.statusLabel || table.status)}
          </div>
        </div>
        <div class="font-mono">${escapeHtml(formatDiffMetric(table.added))}</div>
        <div class="font-mono">${escapeHtml(formatDiffMetric(table.changed))}</div>
        <div class="font-mono">${escapeHtml(formatDiffMetric(table.removed))}</div>
      </div>
    `;

    if (!canExpand) {
        return `<div class="border-t border-outline-variant/10">${summary}</div>`;
    }

    return `
    <details class="border-t border-outline-variant/10">
      <summary class="cursor-pointer list-none">${summary}</summary>
      ${renderDataTableDetails(table, preview)}
    </details>
  `;
}

function renderBackupDiffData(diff, preview) {
    const tables = diff?.data?.tables ?? [];

    if (!tables.length) {
        return `
      <div class="mt-5 border border-dashed border-outline-variant/15 bg-surface-container px-4 py-3 text-sm text-on-surface-variant/50">
        No user tables were found in either database state.
      </div>
    `;
    }

    return `
    <div class="mt-5 overflow-auto border border-outline-variant/10 bg-surface-container-lowest">
      <div class="backup-diff-row bg-surface-container text-on-surface-variant">
        <div>Table</div>
        <div>Added</div>
        <div>Changed</div>
        <div>Removed</div>
      </div>
      ${tables.map(table => renderDataTableRow(table, preview)).join('')}
    </div>
  `;
}

export function renderBackupDiffProgress(progress) {
    const { phase, tableName, tableIndex, tableCount, rowsCompared } = progress ?? {};
    if (phase !== 'comparing') {
        return `
          <div>Checking backup…</div>
          <progress class="w-full" aria-label="Checking backup"></progress>
        `;
    }

    // The current table is still being scanned. Only earlier tables are complete.
    const measured = Number.isInteger(tableIndex) && Number.isInteger(tableCount) &&
        tableIndex > 0 && tableIndex <= tableCount;
    return `
      <div>${measured ? `Table ${formatNumber(tableIndex)} of ${formatNumber(tableCount)}` : 'Comparing tables…'}</div>
      <div class="font-mono text-primary-container [overflow-wrap:anywhere]">${escapeHtml(tableName)}</div>
      <div>${formatNumber(rowsCompared)} ${rowsCompared === 1 ? 'row' : 'rows'} compared in this table</div>
      ${measured && tableCount > 1
          ? `<progress class="w-full" aria-label="Tables completed" value="${tableIndex - 1}" max="${tableCount}"></progress>`
          : '<progress class="w-full" aria-label="Comparing rows"></progress>'}
    `;
}

// Compare describes changes since the backup. A restore would apply the opposite
// changes. Keep the actual Backup / Current values paired with their source.
function restoreImpact(diff) {
    const { summary, schema, data } = diff;
    const reverse = group => ({ ...group, added: group.removed, removed: group.added });
    const actions = { added: 'removed', removed: 'added' };
    const changed = schema.changed.map(entry => ({
        ...entry,
        changes: entry.changes.map(change => ({ ...change, action: actions[change.action] ?? change.action })),
    }));
    const tables = data.tables.map(table => ({
        ...reverse(table),
        samples: reverse(table.samples),
        statusLabel: table.status === 'added_table' ? 'Removed table'
            : table.status === 'removed_table' ? 'Added table' : table.statusLabel,
    }));
    return {
        ...diff,
        summary: {
            ...summary,
            tablesAdded: summary.tablesRemoved,
            tablesRemoved: summary.tablesAdded,
            rowsAdded: summary.rowsRemoved,
            rowsRemoved: summary.rowsAdded,
        },
        schema: { ...reverse(schema), changed },
        data: { tables },
    };
}

export function renderRestorePreview(diffState) {
    return `
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0 break-words font-bold text-on-surface">${escapeHtml(diffState.backupName)}</div>
        <button class="standard-button" type="button" data-action="close-modal" autofocus>
          ${diffState.loading ? 'Cancel preview' : diffState.error?.unavailable ? 'Close preview' : 'Back to restore'}
        </button>
      </div>
      <p class="text-sm leading-6 text-on-surface-variant">
        Restoring would replace the current database with this backup. No changes have been made.
      </p>
      ${renderBackupDiffBody(diffState, { preview: true })}
    `;
}

function renderBackupDiffError(error, preview, busy) {
    const title = error.code === 'BACKUP_DATABASE_CHANGED' ? 'The database changed' : 'The database or backup changed';
    return `
    <div class="${preview ? 'min-w-0' : 'custom-scrollbar min-h-0 overflow-auto p-5'}">
      <div role="alert" class="text-sm [overflow-wrap:anywhere]">
        ${error.canReload ? `
          <h3 class="text-base font-bold text-on-surface">${title}</h3>
          <p class="mt-1 text-on-surface-variant">Reload to compare this backup with the latest data.</p>
        ` : `<p class="text-error">${escapeHtml(error.message || 'Backup comparison failed.')}</p>`}
      </div>
      ${error.canReload ? `
        <button class="signature-button mt-4" type="button" data-action="reload-backup-diff" ${busy ? 'disabled' : ''}>
          Reload comparison
        </button>
      ` : ''}
      <details class="mt-5 text-sm text-on-surface-variant">
        <summary class="cursor-pointer">Technical details</summary>
        <div class="mt-2 flex flex-wrap items-center gap-3">
          <code class="min-w-0 font-mono text-on-surface [overflow-wrap:anywhere]">${escapeHtml(error.code || 'REQUEST_FAILED')}</code>
          <button type="button" class="standard-button" data-action="copy-backup-diff-error">Copy code</button>
          <span role="status"></span>
        </div>
      </details>
    </div>
  `;
}

function renderBackupDiffBody(diffState, { preview = false, busy = false } = {}) {
    if (diffState.loading) {
        return `
      <div class="custom-scrollbar min-h-0 flex-1 overflow-auto px-5 py-5">
        <h3 class="font-body text-sm font-black uppercase text-on-surface">Comparing backup...</h3>
        <div class="mt-2 space-y-2 text-sm text-on-surface" data-backup-diff-progress role="status" aria-atomic="true">
          ${renderBackupDiffProgress(diffState.progress)}
        </div>
        ${preview ? '' : '<button class="standard-button mt-4" data-action="cancel-backup-diff" type="button">Cancel</button>'}
      </div>
    `;
    }

    if (diffState.error) {
        return renderBackupDiffError(diffState.error, preview, busy);
    }

    if (!diffState.data) {
        return '';
    }

    const diff = preview ? restoreImpact(diffState.data) : diffState.data;
    const activeTab = diffState.activeTab === 'data' ? 'data' : 'schema';
    const backup = escapeHtml(formatDateTime(diff.backup?.createdAt ?? diffState.backupCreatedAt));
    const current = `<span class="font-mono">${escapeHtml(diff.current?.label || diffState.currentLabel || 'Current database')}</span>`;

    return `
    <div class="${preview ? 'min-w-0' : 'custom-scrollbar min-h-0 flex-1 overflow-auto px-5 py-5'}">
      <section>
        <h3 class="font-bold text-on-surface">${preview ? 'After restore' : 'Since backup'}</h3>
        <p class="mt-1 text-sm text-on-surface-variant [overflow-wrap:anywhere]">
          ${preview ? current : backup}
          <span aria-hidden="true">→</span><span class="sr-only">to</span>
          ${preview ? backup : current}
        </p>
        ${renderBackupDiffSummary(diff.summary, preview)}
      </section>
      ${
          hasBackupDiffChanges(diff.summary)
              ? ''
              : `
                <div class="mt-5 border border-outline-variant/10 bg-surface-container px-4 py-5 text-center">
                  <span class="material-symbols-outlined mb-2 text-4xl text-primary-container/60">check_circle</span>
                  <div class="font-body text-sm font-black uppercase text-on-surface">No changes found</div>
                  <p class="mt-2 text-sm leading-6 text-on-surface-variant/65">
                    The verified backup and current database match.
                  </p>
                </div>
              `
      }
      ${renderBackupDiffTabs(activeTab)}
      ${activeTab === 'schema' ? renderBackupDiffSchema(diff) : renderBackupDiffData(diff, preview)}
    </div>
  `;
}

export function renderBackupDiffDrawer(state) {
    const diffState = state.backups.diff;

    if (!diffState?.visible) {
        return '';
    }

    const title = diffState.data?.backup?.name ?? diffState.backupName ?? 'Backup comparison';
    return `
    <section class="flex h-full min-h-0 flex-col bg-surface-low" aria-label="Backup comparison">
      <div class="flex items-center justify-between gap-3 border-b border-outline-variant/10 px-5 py-4">
        <h2 class="min-w-0 font-body text-lg font-bold text-on-surface [overflow-wrap:anywhere]">
          ${escapeHtml(title)}
        </h2>
        <div class="flex items-center gap-3">
          ${renderStatusBadge('read only', 'muted')}
          ${diffState.loading ? renderStatusBadge('loading', 'muted') : ''}
          <button
            class="query-history-icon-button"
            data-action="close-backup-diff-drawer"
            aria-label="Close backup comparison"
            title="Close backup comparison"
            type="button"
          >
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>
      </div>
      ${renderBackupDiffBody(diffState, { busy: state.backups.loading || state.backups.operationLoading })}
    </section>
  `;
}

export function renderBackupsView(state) {
    const activeLabel = state.connections.active?.label ?? 'No active database';
    const actions = `
      <button class="standard-button" data-action="refresh-backups" type="button" ${state.backups.loading ? 'disabled' : ''}>
        <span class="material-symbols-outlined text-sm">refresh</span>
        Refresh
      </button>
      <button class="signature-button" data-action="open-create-backup-modal" type="button" ${state.backups.operationLoading ? 'disabled' : ''}>
        <span class="material-symbols-outlined text-sm">inventory_2</span>
        Create backup
      </button>
    `;

    return {
        main: `
      <section class="view-surface relative min-h-full overflow-hidden">
        <div class="data-grid-texture pointer-events-none absolute inset-0"></div>
        <div class="view-frame relative z-10">
          ${renderPageHeader({
              title: 'Backups',
              subtitle: `Active // ${activeLabel}`,
              actions,
          })}
          ${renderBackupsBody(state)}
        </div>
      </section>
    `,
        panel: renderBackupDiffDrawer(state),
    };
}
