import { escapeHtml, formatDateTime, formatNumber, highlightSql, truncateMiddle } from '../utils/format.js';
import { getQueryExportState } from '../utils/queryExport.js';
import { renderTextExport } from '../lib/rowExport.mjs';
import { TEXT_EXPORT_FORMAT_LABELS } from '../utils/exportFilenames.js';
import {
    buildCopyColumnText,
    buildCopyColumnPreviewText,
    getCopyColumnActionLabel,
    getCopyColumnExportMetadata,
    isMarkdownTodoCopyColumnMode,
} from '../utils/copyColumnExport.js';
import { renderConnectionAvatar } from './connectionAvatar.js';
import { renderBackupAge } from './backupAge.js';
import { renderRestorePreview } from '../views/backups.js';
import { databaseActions } from './connectionActions.js';
import { renderDataValueBadge } from './badges.js';
import { renderTextInput } from './formControls.js';
import { dataExportLabel, renderTableScope } from './tableScope.js';
import {
    analyzeQueryChartResult,
    getQueryChartTypeLabel,
    isWidePieChartResult,
    QUERY_CHART_TYPES,
} from '../lib/queryCharts.js';
import { SYNTHETIC_GENERATOR_TYPES, getSyntheticGeneratorLabel, getSyntheticInputError } from '../utils/syntheticData.js';
import {
    MAX_CONNECTION_TAG_NAME_LENGTH,
    normalizeConnectionTagKey,
    normalizeConnectionTagName,
} from '../utils/connectionRegistry.js';

function renderField({ label, name, type = 'text', placeholder = '', value = '' }) {
    return `
    <label class="block space-y-2">
      <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        ${escapeHtml(label)}
      </span>
      ${renderTextInput({ name, placeholder, type, value })}
    </label>
  `;
}

function renderCheckboxField({ label, name, checked = false, text }) {
    return `
    <label class="flex flex-col gap-2">
      <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        ${escapeHtml(label)}
      </span>
      <span class="standard-checkbox">
        <input
          ${checked ? 'checked' : ''}
          name="${escapeHtml(name)}"
          type="checkbox"
        />
        <span>${escapeHtml(text || label)}</span>
      </span>
    </label>
  `;
}

function renderSqlPreviewField(value) {
    return `
    <div class="sql-highlight-shell">
      <div class="query-editor-layer sql-highlight-layer">
        <div
          aria-hidden="true"
          class="query-editor-highlight sql-highlight-content"
          data-query-editor-highlight
        >${value ? highlightSql(value) : ''}</div>
        <textarea
          class="query-editor-input sql-highlight-input custom-scrollbar"
          data-sql-highlight="true"
          readonly
          spellcheck="false"
          wrap="off"
        >${escapeHtml(value)}</textarea>
      </div>
    </div>
  `;
}

function renderSelectField({ label, name, value = '', options = [], bind = '' }) {
    const attributes = [
        bind ? ['data-bind="', escapeHtml(bind), '"'].join('') : '',
        name ? ['name="', escapeHtml(name), '"'].join('') : '',
    ]
        .filter(Boolean)
        .join(' ');
    const optionMarkup = options
        .map(option =>
            [
                '<option value="',
                escapeHtml(option.value),
                '" ',
                String(option.value) === String(value) ? 'selected' : '',
                '>',
                escapeHtml(option.label),
                '</option>',
            ].join(''),
        )
        .join('');

    return [
        '<label class="block space-y-2">',
        '<span class="block text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">',
        escapeHtml(label),
        '</span>',
        '<select class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container" ',
        attributes,
        '>',
        optionMarkup,
        '</select></label>',
    ].join('');
}

function renderError(error) {
    if (!error) {
        return '';
    }

    return `
    <div class="border border-error/20 bg-error-container/20 px-4 py-3 text-sm text-error">
      <div class="font-body text-xs font-bold uppercase tracking-[0.18em]">${escapeHtml(
          error.code || 'Request failed',
      )}</div>
      <div class="mt-1 text-on-surface">${escapeHtml(error.message)}</div>
    </div>
  `;
}

function openDatabasePathError(error) {
    switch (error?.code) {
        case 'NOT_FOUND':
        case 'FILE_NOT_FOUND':
            return 'File not found. Check the file name and folder or use Browse.';
        case 'VALIDATION_ERROR':
        case 'FILE_ACCESS_DENIED':
        case 'SQLITE_CANTOPEN':
        case 'SQLITE_INVALID_DATABASE':
            return error.message;
        default:
            return '';
    }
}

export function renderOpenConnectionForm(modal) {
    const draft = modal.draft ?? {};
    const pathError = openDatabasePathError(modal.error);
    return `
    <form class="space-y-5" data-form="open-connection">
      <fieldset class="min-w-0 space-y-5" ${modal.submitting ? 'disabled' : ''}>
        <div class="space-y-2">
          <label for="open-database-path" class="block text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
            SQLite File Path
          </label>
          <div class="flex items-stretch gap-2">
            ${renderTextInput({
                className: 'min-w-0 flex-1',
                dataAttributes: { openDatabasePath: true },
                id: 'open-database-path',
                name: 'path',
                placeholder: '/absolute/path/to/database.sqlite',
                value: draft.path,
                autofocus: Boolean(pathError),
                errorId: pathError ? 'open-database-path-error' : '',
            })}
            <button class="standard-button flex-none" data-action="choose-open-database-path" type="button">
              <span class="material-symbols-outlined text-sm">folder_open</span>
              <span data-open-database-path-button-label>Browse...</span>
            </button>
          </div>
          ${pathError ? `<p id="open-database-path-error" role="alert" class="break-words text-sm text-error">${escapeHtml(pathError)}</p>` : ''}
          <span class="block text-[11px] leading-5 text-on-surface-variant/60">
            Choose an existing SQLite file, or enter an absolute path manually.
          </span>
        </div>
        ${renderField({
            label: 'Label',
            name: 'label',
            placeholder: 'Optional display name',
            value: draft.label,
        })}
        ${renderCheckboxField({
            label: 'Open read-only',
            name: 'readOnly',
            checked: draft.readOnly,
            text: 'Open read-only',
        })}
      </fieldset>
      ${pathError ? '' : renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Cancel
        </button>
        <button
          class="standard-button"
          type="submit"
          ${modal.submitting ? 'disabled' : ''}
        >
          ${modal.submitting ? 'Opening...' : databaseActions.open.label}
        </button>
      </div>
    </form>
  `;
}

function renderEditConnectionTagEditor(modal, state) {
    const assignedTags = Array.isArray(modal.assignedTags) ? modal.assignedTags : [];
    const assignedKeys = new Set(assignedTags.map(tag => normalizeConnectionTagKey(tag.name)));
    const tagQuery = String(modal.tagQuery ?? '');
    const normalizedQuery = normalizeConnectionTagName(tagQuery);
    const queryKey = normalizeConnectionTagKey(normalizedQuery);
    const matchingTags = (state.connections.tags ?? [])
        .filter(tag => !assignedKeys.has(normalizeConnectionTagKey(tag.name)))
        .filter(tag => {
            if (!queryKey) {
                return true;
            }

            return normalizeConnectionTagKey(tag.name).includes(queryKey);
        })
        .slice(0, 6);
    const exactMatch = (state.connections.tags ?? []).some(tag => normalizeConnectionTagKey(tag.name) === queryKey);
    const canCreate = Boolean(normalizedQuery && !exactMatch);
    const assignedMarkup = assignedTags.length
        ? assignedTags
              .map(
                  tag => `
                    <span class="connection-edit-tag-chip">
                      <span class="connection-edit-tag-chip__label">${escapeHtml(tag.name)}</span>
                      <button
                        aria-label="Remove ${escapeHtml(tag.name)} tag"
                        class="connection-edit-tag-chip__remove"
                        data-action="remove-edit-connection-tag"
                        data-tag-name="${escapeHtml(tag.name)}"
                        type="button"
                        title="Remove tag"
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                      <input name="tags" type="hidden" value="${escapeHtml(tag.name)}" />
                    </span>
                  `,
              )
              .join('')
        : '<div class="connection-edit-tags__empty">NO_TAGS_ASSIGNED</div>';
    const matchMarkup = matchingTags
        .map(
            tag => `
              <button
                class="connection-edit-tag-option"
                data-action="add-edit-connection-tag"
                data-tag-name="${escapeHtml(tag.name)}"
                type="button"
              >
                <span>${escapeHtml(tag.name)}</span>
                <span>${escapeHtml(String(tag.connectionCount ?? 0))}</span>
              </button>
            `,
        )
        .join('');

    return `
      <div class="connection-edit-tags">
        <div class="connection-edit-tags__label">Tags</div>
        <div class="connection-edit-tags__assigned">
          ${assignedMarkup}
        </div>
        <label class="connection-edit-tags__input-shell">
          <span class="sr-only">Add or create tag</span>
          <input
            autocomplete="off"
            class="control-input connection-edit-tags__input"
            data-bind="edit-connection-tag-query"
            maxlength="${MAX_CONNECTION_TAG_NAME_LENGTH}"
            placeholder="ADD_OR_CREATE_TAG..."
            spellcheck="false"
            type="text"
            value="${escapeHtml(tagQuery)}"
          />
        </label>
        ${
            modal.tagError
                ? `<div class="connection-edit-tags__error">${escapeHtml(modal.tagError)}</div>`
                : ''
        }
        <div class="connection-edit-tag-options">
          ${
              matchMarkup
                  ? `<div class="connection-edit-tag-options__section">MATCHING_TAGS</div>${matchMarkup}`
                  : ''
          }
          ${
              canCreate
                  ? `
                    <div class="connection-edit-tag-options__section">CREATE_NEW</div>
                    <button
                      class="connection-edit-tag-option connection-edit-tag-option--create"
                      data-action="create-edit-connection-tag"
                      data-edit-connection-tag-primary
                      data-tag-name="${escapeHtml(normalizedQuery)}"
                      type="button"
                    >
                      <span>CREATE "${escapeHtml(normalizedQuery)}"</span>
                    </button>
                  `
                  : ''
          }
        </div>
      </div>
    `;
}

function renderEditConnectionForm(modal, state) {
    const connection = modal.connection ?? {};

    return `
    <form class="space-y-5" data-form="edit-connection">
      <input name="connectionId" type="hidden" value="${escapeHtml(connection.id ?? '')}" />
      ${renderField({
          label: 'SQLite File Path',
          name: 'path',
          placeholder: '/absolute/path/to/database.sqlite',
          value: connection.path ?? '',
      })}
      <div class="flex items-center gap-4">
        ${renderConnectionAvatar(connection, 'h-16 w-16 border border-outline-variant/20 text-2xl')}
        <div class="min-w-0 flex-1">
          ${renderField({
              label: 'Label',
              name: 'label',
              placeholder: 'Optional display name',
              value: connection.label ?? '',
          })}
        </div>
      </div>
      ${renderCheckboxField({
          label: 'Open read-only',
          name: 'readOnly',
          checked: Boolean(connection.readOnly),
          text: 'Open read-only',
      })}
      ${renderEditConnectionTagEditor(modal, state)}
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Cancel
        </button>
        <button
          class="standard-button"
          type="submit"
        >
          ${modal.submitting ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </form>
  `;
}

export function renderCreateDatabaseForm(modal) {
    return `
    <form class="space-y-5" data-form="create-connection">
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          New SQLite File Path
        </span>
        <span class="flex items-stretch gap-2">
          ${renderTextInput({
              className: 'min-w-0 flex-1',
              dataAttributes: { createDatabasePath: true },
              name: 'path',
              placeholder: '/absolute/path/to/new-database.sqlite',
          })}
          <button
            class="standard-button flex-none"
            data-action="choose-create-database-path"
            type="button"
          >
            <span class="material-symbols-outlined text-sm">folder_open</span>
            <span data-create-database-path-button-label>Browse...</span>
          </button>
        </span>
        <span class="block text-[11px] leading-5 text-on-surface-variant/60">
          Choose a folder and filename, or enter an absolute path manually.
        </span>
      </label>
      ${renderField({
          label: 'Label',
          name: 'label',
          placeholder: 'Optional display name',
      })}
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Cancel
        </button>
        <button
          class="standard-button"
          type="submit"
        >
          ${modal.submitting ? 'Creating...' : databaseActions.create.label}
        </button>
      </div>
    </form>
  `;
}

function renderImportTargetOptions(state) {
    const recentOptions = state.connections.recent
        .map(connection =>
            [
                '<option value="',
                escapeHtml(connection.id),
                '">',
                escapeHtml(connection.label),
                ' • ',
                escapeHtml(truncateMiddle(connection.path, 42)),
                '</option>',
            ].join(''),
        )
        .join('');
    const activeOption = state.connections.active ? '<option value="active">Use active database</option>' : '';
    const recentModeOption = state.connections.recent.length
        ? '<option value="recent">Use recent connection</option>'
        : '';
    const recentConnectionSelect = state.connections.recent.length
        ? [
              '<label class="block space-y-2">',
              '<span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Recent Connection</span>',
              '<select class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container" name="targetConnectionId">',
              recentOptions,
              '</select></label>',
          ].join('')
        : '';

    return [
        '<label class="block space-y-2">',
        '<span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Import Target</span>',
        '<select class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container" name="targetMode">',
        activeOption,
        recentModeOption,
        '<option value="create">Create new database from dump</option>',
        '<option value="path">Open explicit target path</option>',
        '</select></label>',
        recentConnectionSelect,
        renderField({
            label: 'Target Path',
            name: 'targetPath',
            placeholder: '/absolute/path/to/target.sqlite',
        }),
        renderField({
            label: 'Target Label',
            name: 'label',
            placeholder: 'Optional display name',
        }),
    ].join('');
}

function renderImportSqlForm(modal, state) {
    return `
    <form class="space-y-5" data-form="import-sql">
      ${renderField({
          label: 'SQL Dump Path',
          name: 'sqlFilePath',
          placeholder: '/absolute/path/to/dump.sql',
      })}
      ${renderImportTargetOptions(state)}
      <p class="text-[11px] leading-6 text-on-surface-variant/60">
        Use an absolute filesystem path. Browsers do not expose local file paths, so SQLite Hub imports by
        explicit path instead of file upload.
      </p>
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Cancel
        </button>
        <button
          class="standard-button"
          type="submit"
        >
          ${modal.submitting ? 'Importing...' : 'Import SQL Dump'}
        </button>
      </div>
    </form>
  `;
}

function renderCreateBackupForm(modal) {
    return `
    <form class="space-y-5" data-form="create-backup">
      ${renderField({
          label: 'Name',
          name: 'name',
          placeholder: modal.backupDatabase ? '' : 'Manual backup',
          value: modal.name ?? '',
      })}
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">${modal.backupDatabase ? 'Notes (optional)' : 'Notes'}</span>
        <textarea
          class="control-input min-h-28 w-full resize-y border border-outline-variant/20 bg-surface-container-lowest px-3 py-3 text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
          name="notes"
          ${modal.backupDatabase ? '' : 'placeholder="Optional backup notes"'}
        >${escapeHtml(modal.notes ?? '')}</textarea>
      </label>
      <input name="type" type="hidden" value="${escapeHtml(modal.backupType ?? 'manual')}" />
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
        <button class="signature-button" type="submit" ${modal.submitting ? 'disabled' : ''}>
          <span class="material-symbols-outlined text-sm">inventory_2</span>
          ${modal.submitting ? 'Creating...' : 'Create backup'}
        </button>
      </div>
    </form>
  `;
}

function renderDeleteBackupForm(modal) {
    const disabled = modal.submitting ? 'disabled' : '';
    return `
      <form class="flex w-full min-w-0 flex-col space-y-5" data-form="delete-backup-confirm">
        <div id="delete-backup-description" class="custom-scrollbar space-y-4 text-sm text-on-surface">
          <div>
            <strong class="block whitespace-pre-wrap text-base">${escapeHtml(modal.backupName ?? 'Backup')}</strong>
            ${modal.backupCreatedAt ? `
              <time class="mt-1 block text-on-surface-variant" datetime="${escapeHtml(modal.backupCreatedAt)}">${escapeHtml(formatDateTime(modal.backupCreatedAt))}</time>
            ` : ''}
          </div>
          <div class="space-y-1">
            <p>${modal.fileExists === false
                ? 'This will remove the backup entry and permanently delete the file if it exists.'
                : 'This will permanently delete the backup file from disk.'}</p>
            ${modal.fileName ? `<code class="block whitespace-pre-wrap font-mono text-on-surface-variant">${escapeHtml(modal.fileName)}</code>` : ''}
          </div>
        </div>
        ${modal.error ? `<div role="alert">${renderError(modal.error)}</div>` : ''}
        <div class="flex flex-wrap items-center justify-between gap-3">
          <button class="standard-button" data-action="close-modal" type="button" autofocus ${disabled}>Cancel</button>
          <button class="delete-button" type="submit" ${disabled}>
            <span class="material-symbols-outlined text-sm" aria-hidden="true">delete</span>
            ${modal.submitting ? 'Deleting...' : 'Delete backup'}
          </button>
        </div>
      </form>
    `;
}

function renderEditBackupForm(modal) {
    return `
    <form class="space-y-5" data-form="edit-backup">
      <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3">
        <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/55">Primary Key</div>
        <div class="mt-2 font-mono text-[10px] uppercase tracking-[0.12em] text-on-surface/80">
          ${escapeHtml(modal.backupId ?? 'n/a')}
        </div>
      </div>
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Name</span>
        <input
          class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest px-3 py-3 text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
          name="name"
          placeholder="Backup name"
          required
          value="${escapeHtml(modal.backupName ?? 'Backup')}"
        />
      </label>
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">Notes</span>
        <textarea
          class="control-input min-h-36 w-full resize-y border border-outline-variant/20 bg-surface-container-lowest px-3 py-3 text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
          name="notes"
          placeholder="Optional backup notes" style="height: 160px"
        >${escapeHtml(modal.notes ?? '')}</textarea>
      </label>
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
        <button class="signature-button" type="submit" ${modal.submitting ? 'disabled' : ''}>
          <span class="material-symbols-outlined text-sm">save</span>
          ${modal.submitting ? 'Saving...' : 'Save backup'}
        </button>
      </div>
    </form>
  `;
}

function renderTransactionSwitchModal(modal, sqlBusy) {
    const closing = modal.operation === 'remove';
    const action = closing ? 'Close' : 'Switch';
    const destination = closing
        ? 'closing this connection'
        : `switching to <strong>${escapeHtml(modal.targetName || 'another database')}</strong>`;
    const disabled = modal.submitting || sqlBusy ? 'disabled' : '';

    return `
    <div class="space-y-5" data-transaction-switch>
      <p class="break-words text-sm leading-7 text-on-surface">
        Finish the transaction on <strong>${escapeHtml(modal.databaseName || 'the active database')}</strong>
        before ${destination}.
      </p>
      <p class="text-sm leading-7 text-on-surface-variant">
        Commit saves all pending changes. Rollback discards them. Cancel keeps the transaction open.
      </p>
      ${renderError(modal.error)}
      <div class="flex flex-wrap items-center gap-2 pt-2">
        <button class="standard-button" data-action="close-modal" type="button" autofocus ${modal.submitting ? 'disabled' : ''}>
          Cancel
        </button>
        <button class="standard-button" data-action="resolve-transaction-switch" data-resolution="rollback" type="button" ${disabled}>
          Rollback &amp; ${action}
        </button>
        <button class="standard-button" data-action="resolve-transaction-switch" data-resolution="commit" type="button" ${disabled}>
          Commit &amp; ${action}
        </button>
      </div>
    </div>
  `;
}

function renderRestoreSource(modal) {
    return `
      <div class="restore-source">
        <div>
          <strong>${escapeHtml(modal.backupName)}</strong>
          <time datetime="${escapeHtml(modal.backupCreatedAt)}">${escapeHtml(formatDateTime(modal.backupCreatedAt))}</time>
        </div>
        <button class="standard-button" data-action="preview-restore-backup" type="button"
                ${modal.fromPreview ? 'autofocus' : ''} ${modal.submitting ? 'disabled' : ''}>Preview changes</button>
      </div>
      ${modal.backupSourcePath && modal.backupSourcePath !== modal.restoreTargetPath ? `
        <p role="alert" class="text-sm text-error">
          This backup was created from a different file.
          Restoring it will replace <code>${escapeHtml(modal.restoreTargetPath)}</code>
          with data from <code>${escapeHtml(modal.backupSourcePath)}</code>.
        </p>
      ` : ''}
    `;
}

function renderBackupSafetyForm(modal) {
    if (modal.kind !== 'backup-safety') return '';
    const restore = modal.operation === 'restore';
    const description =
        modal.description ||
        'This operation may change or remove data or database structures. Creating a backup allows you to restore the current state if something goes wrong.';
    const restoringWithoutBackup = restore && modal.submitting && modal.choice === 'continue';
    const createLabel = restore ? 'Back up &amp; restore' : 'Create backup and continue';
    const continueLabel = restoringWithoutBackup ? 'Restoring…' : 'Restore without backup';

    return `
    <div class="space-y-5">
      <p ${restore ? 'id="restore-description"' : 'class="text-sm leading-7 text-on-surface-variant/70"'}>
        ${escapeHtml(description)}
      </p>
      ${restore ? renderRestoreSource(modal) : ''}
      ${renderBackupAge(modal)}
      ${restore ? '' : `
        <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3">
          <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/55">Safety Backup</div>
          <div class="mt-2 font-body text-sm font-black uppercase text-on-surface">${escapeHtml(
              modal.backupNameBeforeOperation ?? modal.backupName ?? 'Before operation',
          )}</div>
        </div>
      `}
      ${restore && modal.error
          ? `<p class="restore-warning" role="alert">${escapeHtml(modal.error.message)}</p>`
          : renderError(modal.error)}
      <div class="backup-safety-actions pt-2">
        <button class="standard-button" data-action="backup-safety-cancel" type="button" ${modal.fromPreview ? '' : 'autofocus'} ${modal.submitting ? 'disabled' : ''}>
          Cancel
        </button>
        <button class="delete-button" data-action="backup-safety-continue" type="button" ${modal.submitting ? 'disabled' : ''}>
          ${restore ? continueLabel : '<span class="material-symbols-outlined text-sm">warning</span> Continue without backup'}
        </button>
        <button class="signature-button" data-action="backup-safety-create" type="button" ${modal.submitting ? 'disabled' : ''}>
          ${restore ? '' : '<span class="material-symbols-outlined text-sm">inventory_2</span>'}
          ${modal.submitting && !restoringWithoutBackup ? 'Working...' : createLabel}
        </button>
      </div>
    </div>
  `;
}

function renderTypeGenerationSelect({ label, field, value, options = [] }) {
    return renderSelectField({
        label,
        name: field,
        value,
        bind: 'type-generation-field',
        options,
    }).replace('<select ', `<select data-type-generation-field="${escapeHtml(field)}" `);
}

function renderTypeGenerationCheckbox({ label, field, checked }) {
    return `
      <label class="standard-checkbox">
        <input
          ${checked ? 'checked' : ''}
          data-bind="type-generation-field"
          data-type-generation-field="${escapeHtml(field)}"
          type="checkbox"
        />
        <span>${escapeHtml(label)}</span>
      </label>
    `;
}

function renderTypeGenerationCodePreview(code) {
    const text = String(code ?? '');
    const normalized =
        text.includes('\n') || text.includes('\\n')
            ? text.replace(/\\n/g, '\n')
            : text
                  .replace(/\{\s*/g, '{\n  ')
                  .replace(/;\s*/g, ';\n  ')
                  .replace(/\s*\}\s*$/g, '\n}');

    return normalized
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map(line => `<span class="block whitespace-pre">${line ? escapeHtml(line) : '&nbsp;'}</span>`)
        .join('');
}

export function renderGenerateTypesForm(modal) {
    const options = modal.options ?? {};
    const result = modal.result ?? {};
    const target = modal.target ?? 'typescript';
    const isAllTables = modal.scope === 'all';
    const fileCount = result.files?.length ?? modal.tableNames?.length ?? 0;
    const subjectLabel = isAllTables
        ? `all ${fileCount || ''} tables`.replace(/\s+/g, ' ').trim()
        : `the schema of "${modal.tableName ?? ''}"`;
    const downloadLabel = result.files?.length ? 'Download Files' : 'Download';

    return `
    <div class="space-y-5">
      <p class="text-sm leading-6 text-on-surface-variant/70">
        Generate application types from ${escapeHtml(subjectLabel)}.
      </p>
      <div class="grid gap-5 xl:grid-cols-[24rem_minmax(0,1fr)]">
        <div class="min-w-0 space-y-4">
          <div class="space-y-4">
            ${renderTypeGenerationSelect({
                label: 'Target',
                field: 'target',
                value: target,
                options: [
                    { value: 'typescript', label: 'TypeScript' },
                    { value: 'rust', label: 'Rust' },
                    { value: 'kotlin', label: 'Kotlin' },
                    { value: 'swift', label: 'Swift' },
                    { value: 'go', label: 'Go' },
                ],
            })}
            ${renderTypeGenerationSelect({
                label: 'Property naming',
                field: 'propertyNaming',
                value: options.propertyNaming ?? 'camel',
                options: [
                    { value: 'preserve', label: 'Preserve' },
                    { value: 'camel', label: 'camelCase' },
                    { value: 'pascal', label: 'PascalCase' },
                    { value: 'snake', label: 'snake_case' },
                ],
            })}
            ${renderTypeGenerationSelect({
                label: 'Nullable handling',
                field: 'nullableMode',
                value: options.nullableMode ?? 'native',
                options: [
                    { value: 'native', label: 'Native' },
                    { value: 'optional', label: 'Optional (TypeScript)' },
                ],
            })}
            ${
                target === 'typescript'
                    ? renderTypeGenerationSelect({
                          label: 'JSON type',
                          field: 'jsonType',
                          value: options.jsonType ?? 'unknown',
                          options: [
                              { value: 'unknown', label: 'unknown' },
                              { value: 'record', label: 'Record<string, unknown>' },
                              { value: 'json-value', label: 'JsonValue' },
                          ],
                      })
                    : ''
            }
          </div>
          <div class="grid gap-2">
            ${renderTypeGenerationCheckbox({
                label: 'Export declaration',
                field: 'exportDeclaration',
                checked: options.exportDeclaration !== false,
            })}
            ${renderTypeGenerationCheckbox({
                label: 'Include default values as comments',
                field: 'includeDefaultsAsComments',
                checked: Boolean(options.includeDefaultsAsComments),
            })}
            ${renderTypeGenerationCheckbox({
                label: 'Include generated columns',
                field: 'includeGeneratedColumns',
                checked: options.includeGeneratedColumns !== false,
            })}
            ${renderTypeGenerationCheckbox({
                label: 'Include hidden columns',
                field: 'includeHiddenColumns',
                checked: Boolean(options.includeHiddenColumns),
            })}
          </div>
        </div>
        <div class="min-w-0 space-y-3">
          <div class="flex items-center justify-between gap-3">
            <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-primary-container">Code Preview</div>
            <div class="truncate font-mono text-[10px] uppercase tracking-[0.16em] text-on-surface-variant/45">
              ${escapeHtml(result.fileName ?? '')}
            </div>
          </div>
          ${
              result.files?.length
                  ? `<div class="flex flex-wrap gap-2">${result.files
                        .map(
                            file =>
                                `<span class="border border-outline-variant/20 bg-surface-highest px-2 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-on-surface-variant/70">${escapeHtml(
                                    file.fileName ?? file.tableName ?? 'types',
                                )}</span>`,
                        )
                        .join('')}</div>`
                  : ''
          }
          <pre class="type-generation-code-preview custom-scrollbar border border-outline-variant/10 bg-surface-container-lowest px-4 py-4 font-mono text-xs leading-6 text-on-surface"><code>${renderTypeGenerationCodePreview(
              modal.loading ? 'Generating...' : (result.code ?? ''),
          )}</code></pre>
          ${renderError(modal.error)}
        </div>
      </div>
      <div class="flex items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button">Cancel</button>
        <div class="flex items-center gap-2">
          <button class="standard-button" data-action="copy-generated-types" type="button" ${
              result.code ? '' : 'disabled'
          }>
            <span class="material-symbols-outlined text-sm">content_copy</span>
            Copy Code
          </button>
          <button class="signature-button" data-action="download-generated-types" type="button" ${
              result.code ? '' : 'disabled'
          }>
            <span class="material-symbols-outlined text-sm">download</span>
            ${escapeHtml(downloadLabel)}
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderSyntheticGeneratorOptions(value) {
    return SYNTHETIC_GENERATOR_TYPES.map(
        type =>
            `<option value="${escapeHtml(type.value)}" ${String(type.value) === String(value) ? 'selected' : ''}>${escapeHtml(
                type.label,
            )}</option>`,
    ).join('');
}

function renderSyntheticOptionInput({
    columnName,
    option,
    type = 'text',
    value = '',
    min = null,
    max = null,
    step = null,
    placeholder = '',
}) {
    const attributes = [
        `class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"`,
        placeholder ? `aria-label="${escapeHtml(placeholder)}"` : '',
        `data-bind="generate-data-mapping"`,
        `data-column-name="${escapeHtml(columnName)}"`,
        `data-field="${escapeHtml(option)}"`,
        placeholder ? `placeholder="${escapeHtml(placeholder)}"` : '',
        `type="${escapeHtml(type)}"`,
        `value="${escapeHtml(value)}"`,
        min !== null ? `min="${escapeHtml(min)}"` : '',
        max !== null ? `max="${escapeHtml(max)}"` : '',
        step !== null ? `step="${escapeHtml(step)}"` : '',
        option === 'trueProbability' ? 'required' : '',
    ].filter(Boolean);

    return `<input ${attributes.join(' ')} />`;
}

function renderSyntheticOptionSelect({ columnName, option, value = '', options = [] }) {
    return `
      <select
        class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
        data-bind="generate-data-mapping"
        data-column-name="${escapeHtml(columnName)}"
        data-field="${escapeHtml(option)}"
      >
        ${options
            .map(
                item =>
                    `<option value="${escapeHtml(item.value)}" ${String(item.value) === String(value) ? 'selected' : ''}>${escapeHtml(
                        item.label,
                    )}</option>`,
            )
            .join('')}
      </select>
    `;
}

function renderSyntheticMappingOptions(mapping) {
    const options = mapping.options ?? {};
    const columnName = mapping.columnName;

    switch (mapping.generator) {
        case 'static':
            return renderSyntheticOptionInput({
                columnName,
                option: 'value',
                value: options.value ?? '',
                placeholder: 'Value',
            });
        case 'randomInteger':
            return `
              <div class="synthetic-generator-options-grid synthetic-generator-options-grid--two">
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'min',
                    type: 'number',
                    value: options.min ?? 1,
                    step: 1,
                    placeholder: 'Min',
                })}
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'max',
                    type: 'number',
                    value: options.max ?? 1000,
                    step: 1,
                    placeholder: 'Max',
                })}
              </div>
            `;
        case 'randomDecimal':
            return `
              <div class="synthetic-generator-options-grid synthetic-generator-options-grid--three">
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'min',
                    type: 'number',
                    value: options.min ?? 0,
                    step: '0.01',
                    placeholder: 'Min',
                })}
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'max',
                    type: 'number',
                    value: options.max ?? 1000,
                    step: '0.01',
                    placeholder: 'Max',
                })}
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'decimals',
                    type: 'number',
                    value: options.decimals ?? 2,
                    min: 0,
                    max: 8,
                    step: 1,
                    placeholder: 'Decimals',
                })}
              </div>
            `;
        case 'boolean':
            return `
              <label class="synthetic-probability">
                <span>True probability (%)</span>
                ${renderSyntheticOptionInput({
                    columnName,
                    option: 'trueProbability',
                    type: 'number',
                    value: options.trueProbability ?? 50,
                    min: 0,
                    max: 100,
                    step: 1,
                })}
              </label>
            `;
        case 'timestamp':
            return `
              <div class="synthetic-generator-options-grid synthetic-generator-options-grid--timestamp">
                ${renderSyntheticOptionSelect({
                    columnName,
                    option: 'range',
                    value: options.range ?? 'last30',
                    options: [
                        { value: 'last30', label: 'Last 30 days' },
                        { value: 'last365', label: 'Last 365 days' },
                        { value: 'custom', label: 'Custom' },
                    ],
                })}
                ${
                    options.range === 'custom'
                        ? `${renderSyntheticOptionInput({
                              columnName,
                              option: 'from',
                              type: 'datetime-local',
                              value: options.from ?? '',
                              placeholder: 'From',
                          })}
                          ${renderSyntheticOptionInput({
                              columnName,
                              option: 'to',
                              type: 'datetime-local',
                              value: options.to ?? '',
                              placeholder: 'To',
                          })}`
                        : ''
                }
              </div>
            `;
        case 'oneOf':
            return renderSyntheticOptionInput({
                columnName,
                option: 'values',
                value: options.values ?? '',
                placeholder: 'Comma values',
            });
        case 'skip':
        default:
            return '';
    }
}

function formatSyntheticPreviewValue(value) {
    if (value === null || value === undefined) {
        return 'NULL';
    }

    if (typeof value === 'object') {
        return JSON.stringify(value);
    }

    return String(value);
}

function renderSyntheticPreview(modal, inputError) {
    if (inputError) return `<p class="text-sm text-error" role="alert">${escapeHtml(inputError)}</p>`;
    if (modal.error) return renderError(modal.error);
    if (modal.previewLoading) return '<p>Generating examples…</p>';
    const rows = (modal.previewRows ?? []).slice(0, 3);
    const columns = modal.previewColumns?.length
        ? modal.previewColumns
        : (modal.columns ?? []).map(column => column.name);

    if (!rows.length) {
        return '<p>No examples available.</p>';
    }

    return `
      <div class="synthetic-generator-preview" tabindex="0" role="region" aria-label="Example rows">
        <table>
          <thead>
            <tr>
              ${columns.map(column => `<th>${escapeHtml(column)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${rows
                .map(
                    row => `
                  <tr>
                    ${columns
                        .map(
                            column =>
                                `<td title="${escapeHtml(formatSyntheticPreviewValue(row[column]))}">${escapeHtml(
                                    truncateMiddle(formatSyntheticPreviewValue(row[column]), 56),
                                )}</td>`,
                        )
                        .join('')}
                  </tr>
                `,
                )
                .join('')}
          </tbody>
        </table>
      </div>
    `;
}

export function getGenerateDataStatus(modal, connection) {
    const count = Number(modal.rowCount);
    const inputError = getSyntheticInputError(modal);
    const previewDisabled = modal.submitting || modal.previewLoading || Boolean(inputError);
    const insertLabel = modal.submitting ? 'Inserting…' : inputError ? 'Insert rows'
        : `Insert ${formatNumber(count)} ${count === 1 ? 'row' : 'rows'} into ${modal.tableName}`;
    const insertHint = !connection
        ? 'Open a database to insert rows.'
        : connection.readOnly
          ? 'This database is read-only. You can preview rows but cannot insert them.'
          : '';
    return {
        previewDisabled,
        preview: renderSyntheticPreview(modal, inputError),
        insertLabel,
        insertHint,
        insertDisabled: previewDisabled || Boolean(insertHint) || !modal.previewRows?.length,
    };
}

export function renderGenerateDataForm(modal, connection) {
    const columns = modal.columns ?? [];
    const mappings = modal.mappings ?? [];
    const { previewDisabled, preview, insertHint, insertDisabled, insertLabel } = getGenerateDataStatus(modal, connection);

    return `
    <form class="generate-data-modal-form" data-form="generate-data">
      <div class="synthetic-generator-count-row" ${modal.submitting ? 'inert' : ''}>
        <code>${escapeHtml(modal.tableName)}</code>
        <label>
          Rows
          <input
            class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
            data-bind="generate-data-field"
            data-field="rowCount"
            max="10000"
            min="1"
            name="rowCount"
            required
            step="1"
            type="number"
            value="${escapeHtml(modal.rowCount ?? 100)}"
          />
        </label>
      </div>
      <div class="synthetic-generator-grid custom-scrollbar" ${modal.submitting ? 'inert' : ''}>
        <div class="synthetic-generator-grid__header">
          <div>Column</div>
          <div>SQLite Type</div>
          <div>Generator</div>
          <div>Options</div>
        </div>
        ${
            columns.length
                ? mappings
                      .map(mapping => {
                          const column = columns.find(item => item.name === mapping.columnName) ?? {};
                          const sqliteType = column.declaredType || column.affinity || 'ANY';

                          return `
                            <div class="synthetic-generator-grid__row">
                              <div class="min-w-0">
                                <div class="synthetic-generator-column-name">${escapeHtml(mapping.columnName)}</div>
                                ${
                                    mapping.note
                                        ? `<div class="synthetic-generator-column-note">${escapeHtml(mapping.note)}</div>`
                                        : ''
                                }
                              </div>
                              <div class="synthetic-generator-sqlite-type">
                                ${escapeHtml(sqliteType)}
                                ${column.notNull ? '<span>NOT NULL</span>' : ''}
                              </div>
                              <div>
                                <select
                                  class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
                                  data-bind="generate-data-mapping"
                                  data-column-name="${escapeHtml(mapping.columnName)}"
                                  data-field="generator"
                                  aria-label="Generator for ${escapeHtml(mapping.columnName)}"
                                  title="${escapeHtml(getSyntheticGeneratorLabel(mapping.generator))}"
                                >
                                  ${renderSyntheticGeneratorOptions(mapping.generator)}
                                </select>
                              </div>
                              <div class="min-w-0">
                                ${renderSyntheticMappingOptions(mapping)}
                              </div>
                            </div>
                          `;
                      })
                      .join('')
                : `<div class="px-4 py-6 text-sm text-on-surface-variant/55">No writable columns available.</div>`
        }
      </div>
      <div class="synthetic-preview-heading">
        <span>Preview <small>No data written</small></span>
        <button class="standard-button" data-action="preview-generate-data" type="button" ${previewDisabled ? 'disabled' : ''}>Refresh</button>
      </div>
      <div data-generate-preview aria-live="polite" aria-busy="${Boolean(modal.previewLoading)}">${preview}</div>
      ${insertHint ? `<p id="generate-data-insert-hint" class="text-sm text-on-surface-variant">${insertHint}</p>` : ''}
      <div class="synthetic-generator-actions">
        <button class="standard-button" data-action="close-modal" type="button" ${modal.submitting ? 'disabled' : ''}>Cancel</button>
        <button class="signature-button" type="submit"
          ${insertDisabled ? 'disabled' : ''}
          ${insertHint ? 'aria-describedby="generate-data-insert-hint"' : ''}
        >${escapeHtml(insertLabel)}</button>
      </div>
    </form>
  `;
}

function renderDeleteRowConfirmForm(modal) {
    const rowPreview = modal.rowPreview ?? [];
    const rowLabelMarkup = modal.rowLabel
        ? [
              '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">',
              escapeHtml(modal.rowLabel),
              '</div>',
          ].join('')
        : '';
    const rowPreviewMarkup = rowPreview.length
        ? [
              '<div class="grid grid-cols-1 gap-3 md:grid-cols-2">',
              rowPreview
                  .map(field =>
                      [
                          '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3">',
                          '<div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">',
                          escapeHtml(field.label),
                          '</div>',
                          '<div class="mt-2 text-sm text-on-surface" title="',
                          escapeHtml(field.fullValue ?? field.value ?? ''),
                          '">',
                          escapeHtml(field.value ?? ''),
                          '</div></div>',
                      ].join(''),
                  )
                  .join(''),
              '</div>',
          ].join('')
        : '';

    return [
        '<form class="space-y-5" data-form="delete-row-confirm"><div class="space-y-3">',
        '<p class="text-sm leading-7 text-on-surface">Delete this row from <span class="font-bold text-primary-container">',
        escapeHtml(modal.tableName ?? 'the current table'),
        '</span>?</p>',
        '<p class="text-sm leading-7 text-on-surface-variant/65">This action cannot be undone.</p>',
        rowLabelMarkup,
        rowPreviewMarkup,
        '</div>',
        renderError(modal.error),
        '<div class="flex items-center justify-between gap-3 pt-2">',
        '<button class="standard-button" data-action="close-modal" type="button">Cancel</button>',
        '<button class="delete-button" type="submit">',
        modal.submitting ? 'Deleting...' : 'Delete Row',
        '</button></div></form>',
    ].join('');
}

export function getColumnRenameFeedback(modal) {
    const error = modal.nameError || modal.error?.message;
    const changed = modal.newColumnName !== modal.columnName;
    const preview = changed && !error;
    return {
        invalid: Boolean(error),
        disabled: modal.submitting || !changed || Boolean(modal.nameError),
        preview,
        text: error || (preview ? `${modal.columnName} → ${modal.newColumnName.trim()}` : 'Enter a different column name.'),
    };
}

function renderRenameDataSheetColumnForm(modal) {
    const feedback = getColumnRenameFeedback(modal);
    return `
      <form class="space-y-5" data-form="rename-data-sheet-column">
        <p id="rename-column-scope" class="text-sm text-on-surface-variant">This changes the database schema.</p>
        <div class="space-y-2">
          <label for="rename-column-name" class="block text-sm font-semibold">New column name</label>
          <input
            class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest font-mono text-sm text-on-surface outline-none"
            id="rename-column-name" name="columnName" value="${escapeHtml(modal.newColumnName)}"
            aria-describedby="rename-column-scope rename-column-feedback" aria-invalid="${feedback.invalid}"
            autocomplete="off" autocapitalize="off" spellcheck="false" required autofocus ${modal.submitting ? 'readonly' : ''}
          />
          <p id="rename-column-feedback" role="status" class="${feedback.preview ? 'font-mono' : ''}">${escapeHtml(feedback.text)}</p>
        </div>
        <div class="flex items-center justify-between gap-3">
          <button class="standard-button" data-action="close-modal" type="button" ${modal.submitting ? 'disabled' : ''}>Cancel</button>
          <button class="signature-button" type="submit" ${feedback.disabled ? 'disabled' : ''}>
            ${modal.submitting ? 'Renaming…' : 'Rename column'}
          </button>
        </div>
      </form>
    `;
}

function renderDeleteDataSheetColumnForm(modal) {
    const count = modal.totalRowCount;
    const scope = count === 0 ? 'This permanently removes the column. The table has 0 rows.'
        : count === 1 ? 'This permanently removes the column and its value from 1 row.'
        : `This permanently removes the column and its values from ${count == null ? 'all' : `all ${formatNumber(count)}`} rows.`;
    const targets = modal.targets?.map(name => `<code>${escapeHtml(name)}</code>`).join(', ');
    return `
      <form class="space-y-5" data-form="delete-data-sheet-column">
        <div id="delete-column-scope" class="space-y-2 text-sm leading-6 text-on-surface">
          <p>${scope}</p>
          ${targets ? `<p>References ${targets}.</p>` : ''}
        </div>
        ${modal.error ? `<p role="alert" class="text-sm text-error">${escapeHtml(modal.error.message)}</p>` : ''}
        <div class="flex items-center justify-between gap-3">
          <button class="standard-button" data-action="close-modal" type="button" autofocus ${modal.submitting ? 'disabled' : ''}>Cancel</button>
          <button class="delete-button" type="submit" ${modal.submitting ? 'disabled' : ''}>
            ${modal.submitting ? 'Deleting…' : 'Delete column'}
          </button>
        </div>
      </form>
    `;
}

function renderRowUpdatePreviewDetails(preview) {
    const changes = preview.changes ?? [];
    const params = preview.params ?? [];
    const warnings = preview.warnings ?? [];
    const renderValue = value => renderDataValueBadge(value) || escapeHtml(value);
    const changesMarkup = changes.length
        ? [
              '<div class="overflow-hidden border border-outline-variant/10">',
              '<table class="w-full text-left text-sm">',
              '<thead class="bg-surface-container-highest text-[10px] font-mono uppercase tracking-[0.16em] text-on-surface-variant/55">',
              '<tr><th class="px-3 py-2">Column</th><th class="px-3 py-2">Old</th><th class="px-3 py-2">New</th></tr>',
              '</thead><tbody class="divide-y divide-outline-variant/10">',
              changes
                  .map(
                      change => `
              <tr>
                <td class="px-3 py-2 font-mono text-xs text-primary-container">${escapeHtml(change.column)}</td>
                <td class="px-3 py-2 text-on-surface-variant/70">${renderValue(change.oldValue)}</td>
                <td class="px-3 py-2 text-on-surface">${renderValue(change.newValue)}</td>
              </tr>
            `,
                  )
                  .join(''),
              '</tbody></table></div>',
          ].join('')
        : '<div class="border border-outline-variant/10 bg-surface-container-low px-4 py-3 text-sm text-on-surface-variant/65">No changed values were detected.</div>';
    const paramsMarkup = params.length
        ? `
        <div class="space-y-2">
          <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">Parameters</div>
          <div class="space-y-2">
            ${params
                .map(
                    param => `
                  <div class="flex gap-3 border border-outline-variant/10 bg-surface-container-low px-3 py-2 text-xs">
                    <span class="font-mono text-primary-container">$${escapeHtml(param.index)}</span>
                    <span class="min-w-0 break-words text-on-surface">${renderValue(param.value)}</span>
                  </div>
                `,
                )
                .join('')}
          </div>
        </div>
      `
        : '';
    const warningsMarkup = warnings.length
        ? `
        <div class="space-y-2">
          ${warnings
              .map(
                  warning => `
                <div class="border border-primary-container/20 bg-primary-container/10 px-4 py-3 text-sm text-on-surface">
                  ${escapeHtml(warning)}
                </div>
              `,
              )
              .join('')}
        </div>
      `
        : '';

    return `
      ${warningsMarkup}
      <div class="space-y-2">
        <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">SQL Preview</div>
        ${renderSqlPreviewField(preview.sql ?? '')}
      </div>
      <div class="space-y-2">
        <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">Changed Values</div>
        ${changesMarkup}
      </div>
      ${paramsMarkup}
  `;
}

function renderRowUpdatePreviewForm(modal) {
    if (modal.kind !== 'row-update-preview') return '';

    const preview = modal.loading ? null : modal.preview;
    const disabled = modal.submitting ? 'disabled' : '';

    return `
    <form class="space-y-5" data-form="apply-row-update-preview">
      <div class="space-y-2">
        <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">
          ${escapeHtml(modal.tableName ?? 'Table Row')}
        </div>
        ${modal.loading ? '<p class="text-sm text-on-surface-variant" role="status" data-row-update-preview-loading>Loading preview...</p>' : ''}
        ${preview ? `
          <p class="text-sm leading-7 text-on-surface-variant/70">
            Review the SQL and changed values before applying this row update.
          </p>
        ` : ''}
      </div>
      ${modal.error ? `<div role="alert">${renderError(modal.error)}</div>` : ''}
      ${preview ? renderRowUpdatePreviewDetails(preview) : ''}
      <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button" autofocus ${disabled}>
          Back to Edit
        </button>
        ${preview ? `
          <button class="signature-button" type="submit" ${disabled}>
            ${modal.submitting ? 'Applying...' : 'Apply Changes'}
          </button>
        ` : ''}
      </div>
    </form>
  `;
}

function renderChartColumnOptions(analysis, { allowEmpty = false, includeNumericHint = false } = {}) {
    const options = allowEmpty ? [{ value: '', label: 'None' }] : [];

    return options.concat(
        (analysis?.columns ?? []).map(column => ({
            value: column.name,
            label: `${column.name} (${column.type}${includeNumericHint && column.type === 'number' ? ' numeric' : ''})`,
        })),
    );
}

function renderChartEditorForm(modal, state) {
    const draft = modal.draft ?? {};
    const analysis = state.charts.result ? analyzeQueryChartResult(state.charts.result) : null;
    const chartTypeOptions = QUERY_CHART_TYPES.map(chartType => ({
        value: chartType,
        label: getQueryChartTypeLabel(chartType),
    }));
    const columnOptions = renderChartColumnOptions(analysis);
    const optionalColumnOptions = renderChartColumnOptions(analysis, { allowEmpty: true });
    let chartSpecificFields = '';

    if (draft.chartType === 'bar') {
        chartSpecificFields = `
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        ${renderSelectField({
            label: 'X Column',
            value: draft.config?.x_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:x_column',
        })}
        ${renderSelectField({
            label: 'Y Column',
            value: draft.config?.y_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:y_column',
        })}
      </div>
      <div class="grid grid-cols-1 gap-4 md:grid-cols-4">
        ${renderSelectField({
            label: 'Sort By',
            value: draft.config?.sort_by ?? 'y',
            options: [
                { value: 'x', label: 'X column' },
                { value: 'y', label: 'Y value' },
            ],
            bind: 'query-chart-draft-config:sort_by',
        })}
        ${renderSelectField({
            label: 'Sort Direction',
            value: draft.config?.sort_direction ?? 'desc',
            options: [
                { value: 'asc', label: 'Ascending / smallest first' },
                { value: 'desc', label: 'Descending / largest first' },
            ],
            bind: 'query-chart-draft-config:sort_direction',
        })}
        ${renderCheckboxField({
            label: 'Show legend',
            name: '',
            checked: Boolean(draft.config?.show_legend),
            text: 'Show legend',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_legend"')}
        ${renderCheckboxField({
            label: 'Show labels',
            name: '',
            checked: Boolean(draft.config?.show_labels),
            text: 'Show labels',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_labels"')}
      </div>
    `;
    } else if (draft.chartType === 'line') {
        chartSpecificFields = `
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        ${renderSelectField({
            label: 'X Column',
            value: draft.config?.x_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:x_column',
        })}
        ${renderSelectField({
            label: 'Y Column',
            value: draft.config?.y_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:y_column',
        })}
      </div>
      <div class="grid grid-cols-1 gap-4 md:grid-cols-4">
        ${renderSelectField({
            label: 'Sort Direction',
            value: draft.config?.sort_direction ?? 'asc',
            options: [
                { value: 'asc', label: 'Ascending' },
                { value: 'desc', label: 'Descending' },
            ],
            bind: 'query-chart-draft-config:sort_direction',
        })}
        ${renderCheckboxField({
            label: 'Smooth line',
            name: '',
            checked: Boolean(draft.config?.smooth),
            text: 'Smooth line',
        }).replace('<input', '<input data-bind="query-chart-draft-config:smooth"')}
        ${renderCheckboxField({
            label: 'Show legend',
            name: '',
            checked: Boolean(draft.config?.show_legend),
            text: 'Show legend',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_legend"')}
        ${renderCheckboxField({
            label: 'Show labels',
            name: '',
            checked: Boolean(draft.config?.show_labels),
            text: 'Show labels',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_labels"')}
      </div>
    `;
    } else if (draft.chartType === 'pie') {
        const usesWidePieLayout = isWidePieChartResult(analysis);
        const pieColumnMappingFields = usesWidePieLayout
            ? `
      <div class="border border-primary-container/20 bg-primary-container/10 px-4 py-3 text-sm text-on-surface">
        One result row with ${escapeHtml(String(analysis.numberColumns.length))} numeric columns detected. Each numeric column is rendered as its own slice, using the column name as the label.
      </div>
    `
            : `
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        ${renderSelectField({
            label: 'Label Column',
            value: draft.config?.label_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:label_column',
        })}
        ${renderSelectField({
            label: 'Value Column',
            value: draft.config?.value_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:value_column',
        })}
      </div>
    `;
        chartSpecificFields = `
      ${pieColumnMappingFields}
      <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
        ${renderCheckboxField({
            label: 'Donut',
            name: '',
            checked: Boolean(draft.config?.donut),
            text: 'Render as donut',
        }).replace('<input', '<input data-bind="query-chart-draft-config:donut"')}
        ${renderCheckboxField({
            label: 'Show legend',
            name: '',
            checked: Boolean(draft.config?.show_legend),
            text: 'Show legend',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_legend"')}
        ${renderCheckboxField({
            label: 'Show labels',
            name: '',
            checked: Boolean(draft.config?.show_labels),
            text: 'Show labels',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_labels"')}
      </div>
    `;
    } else if (draft.chartType === 'scatter') {
        chartSpecificFields = `
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        ${renderSelectField({
            label: 'X Column',
            value: draft.config?.x_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:x_column',
        })}
        ${renderSelectField({
            label: 'Y Column',
            value: draft.config?.y_column ?? '',
            options: columnOptions,
            bind: 'query-chart-draft-config:y_column',
        })}
      </div>
      <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
        ${renderSelectField({
            label: 'Size Column',
            value: draft.config?.size_column ?? '',
            options: optionalColumnOptions,
            bind: 'query-chart-draft-config:size_column',
        })}
        ${renderSelectField({
            label: 'Series Column',
            value: draft.config?.series_column ?? '',
            options: optionalColumnOptions,
            bind: 'query-chart-draft-config:series_column',
        })}
        ${renderCheckboxField({
            label: 'Show legend',
            name: '',
            checked: Boolean(draft.config?.show_legend),
            text: 'Show legend',
        }).replace('<input', '<input data-bind="query-chart-draft-config:show_legend"')}
      </div>
    `;
    }

    return `
    <form class="space-y-5" data-form="save-query-chart">
      ${renderField({
          label: 'Chart Name',
          name: 'chartName',
          value: draft.name ?? '',
      }).replace('<input', '<input data-bind="query-chart-draft:name"')}
      ${renderSelectField({
          label: 'Chart Type',
          value: draft.chartType ?? 'bar',
          options: chartTypeOptions,
          bind: 'query-chart-draft:chartType',
      })}
      ${chartSpecificFields}
      ${
          analysis
              ? `
            <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-4">
              <div class="text-[10px] font-mono uppercase tracking-[0.16em] text-on-surface-variant/55">
                Result Columns
              </div>
              <div class="mt-3 flex flex-wrap gap-2">
                ${analysis.columns
                    .map(
                        column => `
                      <span class="border border-outline-variant/15 bg-surface-container px-2 py-1 text-[10px] font-mono uppercase tracking-[0.12em] text-on-surface-variant/70">
                        ${escapeHtml(column.name)} • ${escapeHtml(column.type)}
                      </span>
                    `,
                    )
                    .join('')}
              </div>
            </div>
          `
              : ''
      }
      ${renderError(modal.error)}
      <div class="flex items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
        >
          Cancel
        </button>
        <button
          class="standard-button"
          type="submit"
        >
          ${modal.submitting ? 'Saving...' : draft.mode === 'edit' ? 'Save Chart' : 'Create Chart'}
        </button>
      </div>
    </form>
  `;
}

function renderDeletionImpact({ impact, error }) {
    if (!impact) {
        return error ? '' : '<p class="text-sm text-on-surface-variant" role="status">Checking charts...</p>';
    }

    const { chartCount } = impact;
    const chartsLabel = `<strong data-impact-chart-count>${formatNumber(chartCount)} chart${chartCount === 1 ? '' : 's'}</strong>`;

    if (!chartCount) {
        return `<p class="text-sm text-on-surface-variant" data-deletion-impact role="status">${chartsLabel} are affected.</p>`;
    }

    return `
      <p class="text-sm leading-6 text-on-surface" data-deletion-impact role="status">
        ${chartsLabel} will be deleted along with any published PNG${chartCount === 1 ? '' : 's'}.
      </p>
    `;
}

function renderDeletionActions(modal, submit, unavailable = false) {
    const disabled = !modal.impact?.token || modal.submitting || unavailable;
    return `
      <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
        <button class="standard-button" data-action="close-modal" type="button" autofocus>Cancel</button>
        <button class="delete-button" type="submit" ${disabled ? 'disabled' : ''}>
          <span class="material-symbols-outlined text-sm" aria-hidden="true">delete</span>
          ${modal.submitting ? 'Deleting...' : submit}
        </button>
      </div>
    `;
}

function renderHistoryDeletionForm(modal, { form, question, target, description, submit }) {
    return `
      <form class="space-y-5" data-form="${form}">
        <div class="space-y-3">
          <p class="break-words text-sm leading-7 text-on-surface">
            ${question} <strong class="text-primary-container">${escapeHtml(target)}</strong>?
          </p>
          <p class="text-sm leading-6 text-on-surface-variant">${description}</p>
        </div>
        ${renderDeletionImpact(modal)}
        ${renderError(modal.error)}
        ${renderDeletionActions(modal, submit)}
      </form>
    `;
}

function renderDeleteChartForm(modal) {
    if (modal.kind !== 'delete-chart') return '';
    return renderHistoryDeletionForm(modal, {
        form: 'delete-query-chart',
        question: 'Delete chart',
        target: modal.chartName ?? 'Chart',
        description: 'The linked query and its recorded runs are kept.',
        submit: 'Delete Chart',
    });
}

function renderDeleteQueryHistoryForm(modal) {
    if (modal.kind !== 'delete-query-history') return '';
    return renderHistoryDeletionForm(modal, {
        form: 'delete-query-history-confirm',
        question: 'Delete query',
        target: modal.queryTitle ?? 'SQL query',
        description: 'This permanently deletes the query-history entry and all its recorded runs.',
        submit: 'Delete Query',
    });
}

function renderClearQueryHistoryModal(modal) {
    const { queryCount, runCount, chartCount } = modal.impact ?? {};
    const hasQueries = queryCount > 0;
    const queries = queryCount === 1 ? '1 unsaved query' : `${formatNumber(queryCount)} unsaved queries`;
    const runs = runCount === 1 ? '1 recorded run' : `${formatNumber(runCount)} recorded runs`;
    const submit = hasQueries ? `Delete ${queries}` : 'Delete unsaved queries';
    let title = 'Delete all unsaved queries?';
    if (queryCount === 0) title = 'No unsaved queries';
    if (hasQueries) title = queryCount === 1 ? `${submit}?` : `Delete all ${queries}?`;

    return {
        title,
        descriptionId: 'unsaved-history-impact',
        body: `
          <form class="space-y-4 text-sm" data-form="clear-query-history-confirm">
            <div class="space-y-2 leading-6" id="unsaved-history-impact" role="status">
              <p class="break-words font-mono font-semibold">${escapeHtml(modal.databaseLabel ?? 'Active database')}</p>
              ${!modal.impact && !modal.error ? '<p>Checking query history…</p>' : ''}
              ${hasQueries ? `
                ${modal.filtered ? '<p>Search and tab filters do not limit this deletion.</p>' : ''}
                <p>${runCount ? `This also deletes <strong>${runs}</strong>.` : 'No runs were recorded.'} You can’t undo this.</p>
                ${chartCount ? renderDeletionImpact(modal) : ''}
              ` : ''}
              ${modal.impact ? '<p class="text-on-surface-variant">Saved queries, their runs and charts will stay.</p>' : ''}
            </div>
            ${modal.error ? `<p role="alert" class="text-error">${escapeHtml(modal.error.message)}</p>` : ''}
            ${renderDeletionActions(modal, submit, !hasQueries)}
          </form>`,
    };
}

function renderDiscardTableDraftModal(modal) {
    if (modal.kind !== 'discard-table-draft') return '';

    const tableName = modal.tableName?.trim() ? modal.tableName : 'Unnamed table';
    const importedRows = modal.importRowCount > 0
        ? `, including ${formatNumber(modal.importRowCount)} imported row${modal.importRowCount === 1 ? '' : 's'}`
        : '';

    return `
      <div class="space-y-5" data-discard-table-draft>
        <div class="space-y-3 break-words text-sm leading-6 text-on-surface">
          <p>You’ll lose only your unsaved changes to <strong>${escapeHtml(tableName)}</strong>${importedRows}.</p>
          ${modal.replacementName ? `<p>Table Designer will open a new draft for <strong>${escapeHtml(modal.replacementName)}</strong>.</p>` : ''}
          <p class="text-on-surface-variant">The database will remain unchanged.</p>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
          <button class="standard-button" data-action="close-modal" type="button" autofocus>Keep Draft</button>
          <button class="delete-button" data-action="confirm-discard-table-draft" type="button">
            <span class="material-symbols-outlined text-sm" aria-hidden="true">delete</span>
            Discard Draft
          </button>
        </div>
      </div>
    `;
}

export function renderDeleteApiTokenForm(modal) {
    return [
        '<form class="space-y-5" data-form="delete-api-token-confirm"><div class="space-y-3">',
        '<p class="text-sm leading-7 text-on-surface">Delete API token <span class="font-bold text-primary-container">',
        escapeHtml(modal.tokenName ?? 'API token'),
        '</span>?</p>',
        '<p class="text-sm leading-7 text-on-surface-variant/65">Requests using this token will immediately lose access to <span class="font-semibold text-on-surface">',
        escapeHtml(modal.databaseLabel ?? 'the active database'),
        '.</span></p>',
        '<div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3 font-mono text-[10px] text-on-surface-variant/55">',
        escapeHtml(modal.tokenPrefix ?? ''),
        '...</div>',
        '</div>',
        renderError(modal.error),
        '<div class="flex items-center justify-between gap-3 pt-2">',
        '<button class="standard-button" data-action="close-modal" type="button">Cancel</button>',
        '<button class="delete-button" type="submit">',
        modal.submitting ? 'Deleting...' : 'Delete Token',
        '</button></div></form>',
    ].join('');
}

function renderTransactionExportWarning(transactionOpen) {
    if (!transactionOpen) return '';
    return `
        <p class="border border-primary-container/25 bg-primary-container/10 px-4 py-3 text-sm text-primary-container"
           data-transaction-export-warning role="status">
          Transaction open. This export may include uncommitted changes. A rollback cannot remove them from downloaded files.
        </p>
    `;
}

export function renderQueryExportExample(format, csvDelimiter) {
    const schema = format === 'parquet';
    const rows = [{ id: 1, city: 'Oslo' }, { id: 2, city: 'Vienna' }, { id: 3, city: 'Paris' }];
    const example = schema ? 'id    INT64\ncity  UTF8' : renderTextExport({
        columns: ['id', 'city'],
        rows: format === 'json' ? rows.slice(0, 1) : rows,
        format,
        csvDelimiter,
    });
    return `
      <figcaption>${schema ? 'Example schema' : 'Format example'}</figcaption>
      <pre class="min-h-28 flex-1 whitespace-pre-wrap break-words bg-surface-container-low px-3 py-2 font-mono text-[13px] leading-4 text-on-surface-variant">${escapeHtml(example)}</pre>
    `;
}

function renderFileExportForm(modal, { transactionOpen, sqlBusy }, { context, unavailable, submitLabel, duplicateLabel, example }) {
    const disabled = modal.submitting || sqlBusy || unavailable ? 'disabled' : '';
    const format = modal.format ?? 'csv';
    const submit = modal.submitting && !modal.duplicating ? 'Exporting…' : submitLabel;

    return `
    <form data-form="${escapeHtml(modal.kind)}" data-export-modal class="${duplicateLabel ? 'space-y-3 sm:space-y-5' : 'space-y-5'} text-sm">
      ${renderTransactionExportWarning(transactionOpen)}
      ${context}
      <div class="${example ? 'query-export-fields grid gap-x-2 gap-y-3 sm:gap-x-4 sm:gap-y-5' : 'space-y-5'}">
        <label class="block min-w-0 space-y-2">
          <span class="block">Format</span>
          <select class="control-select w-full border border-outline-variant/20 bg-surface-container-lowest text-on-surface"
                  name="format" data-bind="export-format" ${disabled}>
            ${Object.entries(TEXT_EXPORT_FORMAT_LABELS).map(([value, label]) =>
                `<option value="${value}" ${value === format ? 'selected' : ''}>${label}</option>`
            ).join('')}
          </select>
        </label>
        ${example ? `
          <figure class="flex min-w-0 flex-col gap-2"
                  data-query-export-example aria-live="polite" aria-atomic="true">${example}</figure>
        ` : ''}
        <label class="block min-w-0 space-y-2">
          <span class="block">File name</span>
          <input class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest font-mono text-on-surface"
                 name="filename" data-bind="export-filename" type="text" autocomplete="off" spellcheck="false"
                 value="${escapeHtml(modal.filename ?? '')}" ${disabled} />
        </label>
      </div>
      ${sqlBusy ? '<p class="text-on-surface-variant" role="status">Waiting for the current database operation to finish.</p>' : ''}
      ${modal.error ? `<div role="alert">${renderError(modal.error)}</div>` : ''}
      <div class="flex flex-wrap items-center justify-between gap-3">
        ${duplicateLabel ? `
          <button class="standard-button mr-auto w-full sm:w-auto" type="button" data-action="duplicate-query-as-table"
                  title="Opens a draft in Table Designer. SQLite types and NULLs are preserved." ${disabled}>
            ${modal.duplicating ? 'Duplicating…' : escapeHtml(duplicateLabel)}
          </button>
        ` : ''}
        <button class="standard-button" data-action="close-modal" type="button" ${modal.submitting ? 'disabled' : ''}>Cancel</button>
        <button class="signature-button ${duplicateLabel ? 'max-sm:flex-1' : 'ml-auto'}" type="submit" aria-live="polite" ${disabled}>${submit}</button>
      </div>
    </form>`;
}

function renderQueryExportSource(source, label, description, selected, disabled) {
    return `
      <div class="min-w-0 space-y-2">
        <button class="standard-button panel-toggle-button w-full" type="button"
                data-action="set-query-export-source" data-source="${source}"
                aria-pressed="${selected}" aria-describedby="query-export-${source}-details"
                ${disabled ? 'disabled' : selected ? 'autofocus' : ''}>
          <span class="material-symbols-outlined text-sm" aria-hidden="true">${selected ? 'radio_button_checked' : 'radio_button_unchecked'}</span>
          ${escapeHtml(label)}
        </button>
        <p id="query-export-${source}-details" class="break-words text-sm leading-5 text-on-surface-variant">
          ${escapeHtml(description)}
        </p>
      </div>
    `;
}

function renderQueryExportModal(modal, options, state) {
    const { editor, connections } = state;
    const query = getQueryExportState(editor);
    const source = modal.source ?? (query.hasResult ? 'displayed' : 'run');
    const busy = modal.submitting || options.sqlBusy;
    const canRun = query.canRun && Boolean(connections.active);
    const database = connections.active?.label || connections.active?.path || 'the active database';
    const order = query.sorted
        ? `sorted by ${editor.resultSortColumn} (${editor.resultSortDirection === 'desc' ? 'descending' : 'ascending'})`
        : 'in result order';
    const displayedDetails = query.hasResult
        ? [
              `${formatNumber(query.count)} ${query.count === 1 ? 'row' : 'rows'} ${order}. SQL will not run again.`,
              query.truncated && `The preview is limited to ${formatNumber(query.rowLimit ?? query.count)} rows.`,
              query.hasBlobPreviews && 'In downloaded files, BLOB values are exported as previews only.',
          ].filter(Boolean).join(' ')
        : 'No results yet.';
    const runDetails = !connections.active
        ? 'Open a database to run SQL.'
        : !query.canRun
          ? `Enter a read-only query in the editor to export from ${database}.`
          : `Runs the current SQL on ${database} in read-only mode without the preview limit.${query.sorted ? ' The grid sort does not apply.' : ''}`;
    const sourceMarkup = `
      <div class="space-y-2" data-query-export-source role="group" aria-label="Export source">
        ${query.modified ? `
          <p class="text-sm text-primary-container" data-query-export-modified role="status">
            <strong>Query modified.</strong> The displayed rows come from an earlier query.
          </p>
        ` : ''}
        <div class="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-4">
          ${renderQueryExportSource('displayed', 'Displayed rows', displayedDetails, source === 'displayed', busy || !query.hasResult)}
          ${renderQueryExportSource('run', 'Run full query', runDetails, source === 'run', busy || !canRun)}
        </div>
      </div>
    `;

    return renderFileExportForm(modal, options, {
        context: sourceMarkup,
        example: renderQueryExportExample(modal.format ?? 'csv', state.settings.data.csvDelimiter),
        unavailable: source === 'displayed' ? !query.hasResult : !canRun,
        submitLabel: source === 'displayed'
            ? `Export ${formatNumber(query.count)} ${query.count === 1 ? 'row' : 'rows'}`
            : `<span>Run query &amp; export <span data-run-format>${TEXT_EXPORT_FORMAT_LABELS[modal.format ?? 'csv']}</span></span>`,
        duplicateLabel: source === 'displayed' ? 'Duplicate as table' : 'Run query & duplicate as table',
    });
}

function renderDataExportModal(modal, options, browser) {
    const table = browser?.table;
    return renderFileExportForm(modal, options, {
        unavailable: !table || browser.tableLoading || table.name !== browser.selectedTable,
        submitLabel: dataExportLabel(table),
        context: `
          <div class="space-y-2">
            ${renderTableScope(table, { forExport: true })}
            ${table ? `<p class="text-on-surface-variant">Includes ${table.filter ? 'all matching rows across all pages' : 'all rows in the table'}.</p>` : ''}
          </div>`,
    });
}

function getCopyColumnResult(state, modal) {
    return modal.scope === 'charts' ? state.charts.result : state.editor.result;
}

function renderCopyColumnPreview(modal, state) {
    const result = getCopyColumnResult(state, modal);
    const isMarkdownTodo = isMarkdownTodoCopyColumnMode(modal.copyMode);
    const separator =
        Boolean(modal.lineBreaks) && !isMarkdownTodoCopyColumnMode(modal.copyMode)
            ? '\n'
            : String(modal.separator ?? ',');
    const wrapper = String(modal.wrapper ?? '"');
    const preview = isMarkdownTodo
        ? (modal.editedText ??
          buildCopyColumnText({
              result,
              columnName: modal.columnName,
              copyMode: modal.copyMode,
              separator: '\n',
              wrapper,
          }).text)
        : buildCopyColumnPreviewText({
              result,
              columnName: modal.columnName,
              copyMode: modal.copyMode,
              separator,
              wrapper,
              maxRows: 4,
          });

    if (!preview && !isMarkdownTodo) {
        return '';
    }

    if (isMarkdownTodo) {
        return `
      <label class="block space-y-2">
        <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Editable Preview
        </span>
        <textarea
          class="copy-column-preview copy-column-preview--editable custom-scrollbar"
          name="editedText"
          spellcheck="true"
        >${escapeHtml(preview)}</textarea>
      </label>
    `;
    }

    return `
    <div class="space-y-2">
      <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        Preview
      </div>
      <pre class="copy-column-preview custom-scrollbar">${escapeHtml(preview)}</pre>
    </div>
  `;
}

function renderCopyColumnLineBreaksField({ checked = false, disabled = false } = {}) {
    return `
    <label class="block space-y-2">
      <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        Format
      </span>
      <span class="standard-checkbox ${disabled ? 'is-disabled' : ''}">
        <input
          ${checked ? 'checked' : ''}
          ${disabled ? 'disabled' : ''}
          data-bind="copy-column-format-field"
          data-field="lineBreaks"
          name="lineBreaks"
          type="checkbox"
        />
        <span>Line breaks</span>
      </span>
    </label>
  `;
}

function renderCopyColumnFormatField({ label, name, value = '' }) {
    return `
    <label class="block space-y-2">
      <span class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
        ${escapeHtml(label)}
      </span>
      <input
        class="control-input w-full border border-outline-variant/20 bg-surface-container-lowest text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
        data-bind="copy-column-format-field"
        data-field="${escapeHtml(name)}"
        name="${escapeHtml(name)}"
        type="text"
        value="${escapeHtml(value)}"
      />
    </label>
  `;
}

export function renderCopyColumnModal(modal, state) {
    const result = getCopyColumnResult(state, modal);
    const rows = result?.rows ?? [];
    const valueCount = modal.copyMode === 'first-10' ? Math.min(rows.length, 10) : rows.length;
    const disabledAttribute = modal.submitting ? 'disabled aria-disabled="true"' : '';
    const exportMetadata = getCopyColumnExportMetadata(modal.copyMode);
    const isMarkdownTodo = isMarkdownTodoCopyColumnMode(modal.copyMode);
    const lineBreaks = isMarkdownTodo || Boolean(modal.lineBreaks);
    const formatFieldsMarkup = isMarkdownTodo
        ? renderCopyColumnLineBreaksField({
              checked: true,
              disabled: true,
          })
        : `
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
        ${renderCopyColumnFormatField({
            label: 'Separator',
            name: 'separator',
            value: modal.separator ?? ',',
        })}
        ${renderCopyColumnFormatField({
            label: 'Wrapper',
            name: 'wrapper',
            value: modal.wrapper ?? '"',
        })}
        ${renderCopyColumnLineBreaksField({
            checked: lineBreaks,
        })}
      </div>
    `;

    return `
    <form class="space-y-5" data-form="copy-column">
      <input name="scope" type="hidden" value="${escapeHtml(modal.scope ?? 'editor')}" />
      <input name="columnName" type="hidden" value="${escapeHtml(modal.columnName ?? '')}" />
      <input name="copyMode" type="hidden" value="${escapeHtml(modal.copyMode ?? 'column')}" />
      <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3">
        <div class="text-[10px] font-mono uppercase tracking-[0.22em] text-on-surface-variant/60">
          Column
        </div>
        <div class="mt-2 flex min-w-0 items-center justify-between gap-4">
          <code class="min-w-0 truncate font-mono text-sm text-primary-container" title="${escapeHtml(
              modal.columnName ?? '',
          )}">${escapeHtml(modal.columnName ?? '')}</code>
          <span class="shrink-0 font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/50">
            ${escapeHtml(getCopyColumnActionLabel(modal.copyMode))} · ${formatNumber(valueCount)}
          </span>
        </div>
      </div>
      ${formatFieldsMarkup}
      ${renderCopyColumnPreview(modal, state)}
      ${renderError(modal.error)}
      <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
        <button
          class="standard-button"
          data-action="close-modal"
          type="button"
          ${disabledAttribute}
        >
          Cancel
        </button>
        <div class="flex flex-wrap items-center justify-end gap-3">
          <button
            class="standard-button"
            name="intent"
            type="submit"
            value="export"
            ${disabledAttribute}
          >
            ${modal.submitting ? 'Working...' : `Export as ${exportMetadata.extension.toUpperCase()}`}
          </button>
          <button
            class="signature-button"
            name="intent"
            type="submit"
            value="copy"
            ${disabledAttribute}
          >
            ${modal.submitting ? 'Working...' : 'Copy'}
          </button>
        </div>
      </div>
    </form>
  `;
}

export function renderModal(state) {
    const modal = state.modal;

    if (!modal) {
        return '';
    }

    const sqlBusy = state.editor?.executing || state.connections?.resolvingTransaction;
    const exportOptions = { transactionOpen: Boolean(state.connections?.transactionId), sqlBusy };
    const restore = modal.kind === 'backup-safety' && modal.operation === 'restore';
    const contentByKind = {
        'open-connection': {
            eyebrow: 'Filesystem // Open existing SQLite database',
            title: databaseActions.open.label,
            body: renderOpenConnectionForm(modal),
        },
        'create-connection': {
            eyebrow: 'Filesystem // Create a new SQLite database',
            title: databaseActions.create.label,
            body: renderCreateDatabaseForm(modal),
        },
        'import-sql': {
            eyebrow: 'Import // Execute SQL dump into SQLite',
            title: 'Import SQL Dump',
            body: renderImportSqlForm(modal, state),
        },
        'create-backup': {
            eyebrow: modal.backupDatabase ? '' : 'Backups // Managed SQLite snapshot',
            title: modal.backupDatabase ? 'Create backup' : 'Create Backup',
            identifier: modal.backupDatabase ? [modal.backupDatabase] : null,
            body: renderCreateBackupForm(modal),
        },
        'delete-backup': {
            title: 'Delete this backup?',
            descriptionId: 'delete-backup-description',
            body: renderDeleteBackupForm(modal),
        },
        'edit-backup': {
            eyebrow: 'Backups // Edit',
            title: 'Edit Backup',
            body: renderEditBackupForm(modal),
        },
        'backup-safety': {
            eyebrow: restore ? '' : 'Backups // Safety check',
            title: restore ? 'Restore' : 'Create a safety backup?',
            identifier: restore ? [modal.restoreTargetLabel] : null,
            question: restore,
            descriptionId: restore ? 'restore-description' : null,
            body: renderBackupSafetyForm(modal),
        },
        'backup-restore-preview': {
            eyebrow: 'Backups // Read only',
            title: 'Restore preview',
            body: modal.kind === 'backup-restore-preview' ? renderRestorePreview(state.backups.diff) : '',
        },
        'transaction-switch': {
            eyebrow: modal.operation === 'remove' ? 'Connections // Close database' : 'Connections // Switch database',
            title: 'Transaction open',
            body: renderTransactionSwitchModal(modal, sqlBusy),
        },
        'generate-types': {
            eyebrow: 'Structure // Type generation',
            title: 'Generate Types',
            body: renderGenerateTypesForm(modal),
        },
        'generate-data': {
            eyebrow: 'Tables',
            title: 'Generate test data',
            body: modal.kind === 'generate-data' ? renderGenerateDataForm(modal, state.connections?.active) : '',
        },
        'edit-connection': {
            eyebrow: 'Registry // Update saved SQLite target',
            title: 'Edit Connection',
            body: renderEditConnectionForm(modal, state),
        },
        'delete-row': {
            eyebrow: 'Mutation // Confirm row deletion',
            title: 'Delete Row',
            body: renderDeleteRowConfirmForm(modal),
        },
        'rename-data-sheet-column': {
            title: 'Rename',
            identifier: [modal.tableName, modal.columnName],
            body: modal.kind === 'rename-data-sheet-column' ? renderRenameDataSheetColumnForm(modal) : '',
        },
        'delete-data-sheet-column': {
            title: 'Delete',
            identifier: [modal.tableName, modal.columnName],
            question: true,
            descriptionId: 'delete-column-scope',
            body: modal.kind === 'delete-data-sheet-column' ? renderDeleteDataSheetColumnForm(modal) : '',
        },
        'row-update-preview': {
            eyebrow: 'Mutation // Review row update',
            title: 'Review Changes',
            body: renderRowUpdatePreviewForm(modal),
        },
        'chart-editor': {
            eyebrow: 'Charts // Configure query-based ECharts panel',
            title: modal.draft?.mode === 'edit' ? 'Edit Chart' : 'New Chart',
            body: renderChartEditorForm(modal, state),
        },
        'delete-chart': {
            eyebrow: 'Charts // Confirm chart deletion',
            title: 'Delete Chart',
            body: renderDeleteChartForm(modal),
        },
        'delete-query-history': {
            eyebrow: 'History // Confirm query deletion',
            title: 'Delete Query',
            body: renderDeleteQueryHistoryForm(modal),
        },
        'clear-query-history': modal.kind === 'clear-query-history' ? renderClearQueryHistoryModal(modal) : null,
        'discard-table-draft': {
            eyebrow: 'Table Designer // Unsaved changes',
            title: modal.replacementName ? 'Replace Draft?' : 'Discard Draft?',
            body: renderDiscardTableDraftModal(modal),
        },
        'delete-api-token': {
            eyebrow: 'Settings // Confirm token deletion',
            title: 'Delete API Token',
            body: renderDeleteApiTokenForm(modal),
        },
        'query-export': {
            title: 'Export query result',
            body: modal.kind === 'query-export' ? renderQueryExportModal(modal, exportOptions, state) : '',
        },
        'data-export': {
            title: 'Export table',
            body: modal.kind === 'data-export' ? renderDataExportModal(modal, exportOptions, state.dataBrowser) : '',
        },
        'copy-column': {
            eyebrow: 'Results // Copy or export column values',
            title: isMarkdownTodoCopyColumnMode(modal.copyMode) ? 'Export Markdown Todo' : 'Copy column',
            body: renderCopyColumnModal(modal, state),
        },
    };

    const config = contentByKind[modal.kind];

    if (!config) {
        return '';
    }

    const identifier = config.identifier
        ? ` <span class="sheet-column-title"><code>${config.identifier.map(escapeHtml).join('.<wbr>')}</code>${config.question ? '?' : ''}</span>`
        : '';
    const closeDisabled = modal.submitting && [
        'transaction-switch', 'row-update-preview', 'generate-data', 'data-export', 'query-export', 'rename-data-sheet-column', 'delete-data-sheet-column', 'delete-backup',
    ].includes(modal.kind);
    const modalBodyClass =
        modal.kind === 'generate-data'
            ? 'app-modal-body app-modal-body--no-scroll px-6 py-6'
            : 'app-modal-body custom-scrollbar space-y-5 px-6 py-6';

    return `
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-background/85 px-4 backdrop-blur-sm">
      <div class="app-modal-shell w-full ${
          modal.kind === 'chart-editor' ||
          modal.kind === 'row-update-preview'
              ? 'max-w-3xl'
              : modal.kind === 'generate-types' || modal.kind === 'generate-data'
                ? 'max-w-6xl'
                : modal.kind === 'backup-safety' || modal.kind === 'backup-restore-preview'
                  ? 'max-w-4xl'
                  : 'max-w-xl'
      } border border-outline-variant/20 bg-surface-container shadow-[0_24px_80px_rgba(0,0,0,0.45)]"
           role="dialog" aria-modal="true" aria-labelledby="app-modal-title"
           ${config.descriptionId ? `aria-describedby="${config.descriptionId}"` : ''}
           tabindex="-1" data-modal-kind="${escapeHtml(modal.kind)}"${restore ? ' data-restore-confirmation' : ''}>
        <div class="shrink-0 flex items-start justify-between gap-4 border-b border-outline-variant/10 bg-surface-container-low px-6 py-5">
          <div>
            ${config.eyebrow ? `<div class="text-[10px] font-mono uppercase tracking-[0.26em] text-primary-container/70">
              ${escapeHtml(config.eyebrow)}
            </div>` : ''}
            <h2 id="app-modal-title" class="mt-2 font-body text-3xl font-black uppercase tracking-tight text-primary-container">
              ${escapeHtml(config.title)}${identifier}
            </h2>
          </div>
          <button
            class="control-icon-button border border-outline-variant/20 text-on-surface-variant hover:bg-surface-container-highest hover:text-primary-container"
            data-action="close-modal"
            aria-label="Close dialog"
            type="button"
            ${closeDisabled ? 'disabled' : ''}
          >
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </div>
        <div class="${modalBodyClass}">${config.body}</div>
      </div>
    </div>
  `;
}
