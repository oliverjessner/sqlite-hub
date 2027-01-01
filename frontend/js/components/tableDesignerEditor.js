import { escapeHtml, formatNumber } from "../utils/format.js";

function renderWarningList(items = [], className, title, tone = "alert") {
  if (!items.length) {
    return "";
  }

  return `
    <section class="${className}">
      <div class="table-designer-banner__header">
        <div class="table-designer-banner__title">${escapeHtml(title)}</div>
        <div class="status-badge status-badge--${tone}">
          ${escapeHtml(String(items.length))}
        </div>
      </div>
      <div class="table-designer-banner__list">
        ${items
          .map(
            (item) => `
              <div class="table-designer-banner__item">
                <div class="table-designer-banner__item-title">${escapeHtml(
                  item.title || item
                )}</div>
                ${
                  item.message
                    ? `<div class="table-designer-banner__item-text">${escapeHtml(item.message)}</div>`
                    : ""
                }
              </div>
            `
          )
          .join("")}
      </div>
    </section>
  `;
}

function getReferencedColumns(draft, catalogTables, referencesTable) {
  const normalizedReference = String(referencesTable ?? "").trim().toLowerCase();
  const normalizedDraftTable = String(draft.tableName ?? "").trim().toLowerCase();

  if (!normalizedReference) {
    return [];
  }

  if (normalizedReference === normalizedDraftTable) {
    return draft.columns
      .filter((column) => !column.deleted)
      .map((column) => column.name)
      .filter(Boolean);
  }

  return (
    catalogTables.find((table) => table.name.toLowerCase() === normalizedReference)?.columns ?? []
  );
}

export function renderTableDesignerReferenceColumnOptions(
  draft,
  catalogTables,
  referencesTable,
  selectedValue
) {
  const referenceColumns = getReferencedColumns(draft, catalogTables, referencesTable);

  return [
    '<option value="">Column…</option>',
    referenceColumns
      .map((name) =>
        [
          '<option value="',
          escapeHtml(name),
          '" ',
          name === selectedValue ? "selected" : "",
          ">",
          escapeHtml(name),
          "</option>",
        ].join("")
      )
      .join(""),
  ].join("");
}

function normalizeConstraintColumnName(name) {
  return String(name ?? "").trim().toLowerCase();
}

function constraintIncludesColumn(constraint, column) {
  if (constraint.columnId && constraint.columnId === column.id) {
    return true;
  }

  const columnName = column.name;
  const normalizedColumn = normalizeConstraintColumnName(columnName);

  if (!normalizedColumn) {
    return false;
  }

  return (constraint.columns ?? []).some(
    (constraintColumn) => normalizeConstraintColumnName(constraintColumn.name) === normalizedColumn
  );
}

function countColumnCheckConstraints(column, draft) {
  return (draft.checkConstraints ?? []).filter((constraint) =>
    !constraint.deleted && constraintIncludesColumn(constraint, column)
  ).length;
}

function renderColumnCheckAction(column, draft) {
  const checkCount = countColumnCheckConstraints(column, draft);
  const columnName = column.name || "Unnamed column";
  const checkCountLabel = String(checkCount || 0);

  return `
    <button
      aria-label="Checks for ${escapeHtml(columnName)}"
      class="standard-button table-designer-row-check-button"
      data-action="open-table-designer-constraints"
      data-column-id="${escapeHtml(column.id)}"
      data-column-name="${escapeHtml(column.name)}"
      title="Checks for ${escapeHtml(columnName)}"
      type="button"
    >
      <span class="material-symbols-outlined text-base">fact_check</span>
      <span>Checks</span>
      <span
        class="status-badge status-badge--muted table-designer-row-check-button__count${checkCount ? "" : " is-empty"}"
        ${checkCount ? "" : 'aria-hidden="true"'}
      >
        ${escapeHtml(checkCountLabel)}
      </span>
    </button>
  `;
}

const columnFlags = [
  { field: "notNull", label: "Not null" },
  { field: "unique", label: "Unique" },
  { field: "primaryKey", label: "PK" },
];

function renderColumnRow(column, draft, catalogTables, index) {
  const columnId = escapeHtml(column.id);
  const context = `designer-column-${index}`;
  const hasReference = Boolean(column.referencesTable);
  const tableOptions = catalogTables.map(table =>
    `<option value="${escapeHtml(table.name)}"${table.name === column.referencesTable ? " selected" : ""}>${escapeHtml(table.name)}</option>`
  ).join("");
  const typeOptions = draft.supportedTypes.map(type =>
    `<option value="${escapeHtml(type)}"${type === column.type ? " selected" : ""}>${escapeHtml(type)}</option>`
  ).join("");

  return `
    <div class="table-designer-grid__row">
      <span hidden id="${context}" data-column-context="column ${index + 1}">for ${escapeHtml(column.name || `column ${index + 1}`)}</span>
      <input class="table-designer-field" data-bind="table-designer-column-field" data-column-id="${columnId}"
        data-field="name" aria-label="Column name ${index + 1}" placeholder="column_name" spellcheck="false"
        type="text" value="${escapeHtml(column.name)}" />
      <select class="table-designer-field" data-bind="table-designer-column-field" data-column-id="${columnId}"
        data-field="type" aria-labelledby="designer-type ${context}">${typeOptions}</select>
      ${columnFlags.map(({ field }) => `
        <label class="standard-checkbox table-designer-check">
          <input data-bind="table-designer-column-flag" data-column-id="${columnId}" data-field="${field}"
            aria-labelledby="designer-${field} ${context}" type="checkbox" ${column[field] ? "checked" : ""} />
        </label>
      `).join("")}
      <input class="table-designer-field" data-bind="table-designer-column-field" data-column-id="${columnId}"
        data-field="defaultValue" aria-labelledby="designer-default ${context}" placeholder="SQL default"
        spellcheck="false" type="text" value="${escapeHtml(column.defaultValue)}" />
      <div class="table-designer-reference">
        <select class="table-designer-field" data-bind="table-designer-column-field" data-column-id="${columnId}"
          data-field="referencesTable" aria-labelledby="designer-ref-table ${context}">
          <option value="" aria-label="No reference">—</option>${tableOptions}
        </select>
        <select class="table-designer-field" data-bind="table-designer-column-field" data-column-id="${columnId}"
          data-field="referencesColumn" aria-labelledby="designer-ref-column ${context}" ${hasReference ? "" : "hidden"}>
          ${renderTableDesignerReferenceColumnOptions(draft, catalogTables, column.referencesTable, column.referencesColumn)}
        </select>
      </div>
      <div class="table-designer-row-actions">
        ${renderColumnCheckAction(column, draft)}
        <button class="delete-button" data-action="remove-table-designer-column" data-column-id="${columnId}"
          type="button" aria-labelledby="designer-remove ${context}" title="Remove column">
          <span class="material-symbols-outlined text-base" aria-hidden="true">delete</span>
        </button>
      </div>
    </div>
  `;
}

function renderColumnGrid(draft, catalogTables) {
  const visibleColumns = draft.columns.filter(column => !column.deleted);

  return `
    <div class="table-designer-grid custom-scrollbar">
      <div class="table-designer-grid__header">
        <div>Column</div>
        <div id="designer-type">Type</div>
        ${columnFlags.map(({ field, label }) => `<div class="table-designer-grid__flag" id="designer-${field}">${label}</div>`).join("")}
        <div id="designer-default">Default</div>
        <div>References</div>
        <div>Actions</div>
        <span hidden id="designer-ref-table">Reference table</span>
        <span hidden id="designer-ref-column">Reference column</span>
        <span hidden id="designer-remove">Remove column</span>
      </div>
      ${visibleColumns.map((column, index) => renderColumnRow(column, draft, catalogTables, index)).join("")}
    </div>
  `;
}

function isDuplicate(draft) {
  return draft?.mode === "create" && draft.importFormat === "duplicate";
}

function getDraftImportRows(draft) {
  if (isDuplicate(draft)) return draft.importRows ?? [];
  return Array.isArray(draft.importRows) && draft.importRows.length
    ? draft.importRows
    : draft.importedCsvRows ?? [];
}

function renderImportSource(draft) {
  const importFormat = String(draft.importFormat ?? "").trim().toUpperCase();
  const sourceFileName = String(draft.importSourceFileName ?? draft.importedCsvFileName ?? "").trim();

  if (draft.mode !== "create" || !importFormat || !sourceFileName) {
    return "";
  }

  return `
    <div class="table-designer-import-source">
      <span class="table-designer-import-source__label">SOURCE // ${escapeHtml(importFormat)}</span>
      <span class="table-designer-import-source__file">${escapeHtml(sourceFileName)}</span>
    </div>
  `;
}

function renderDuplicateSummary(draft) {
  if (!isDuplicate(draft)) return "";

  const rows = getDraftImportRows(draft);
  const sourceCount = draft.importSourceRowCount ?? rows.length;
  const sourceName = escapeHtml(draft.importSourceFileName);
  const width = draft.importSourceColumnCount ?? rows[0]?.length ?? 0;
  const mappedColumns = draft.columns.filter(({ deleted, importedValueIndex }) =>
    !deleted && Number.isInteger(importedValueIndex) && importedValueIndex >= 0 && importedValueIndex < width
  );
  const targetCount = draft.fillImportedRows && mappedColumns.length ? rows.length : 0;
  const hasBlobAffinity = targetCount > 0 && mappedColumns.some(column => column.type === "BLOB");

  return `
    <div class="flex flex-wrap items-center gap-2 px-4 py-2">
      <span class="table-designer-import-source__label">SOURCE // DUPLICATE</span>
      <span class="table-designer-import-source__file" title="${sourceName}">${sourceName}</span>
      <span class="font-mono text-xs text-primary-container" data-duplicate-counts role="status">
        ${formatNumber(sourceCount)} source row${sourceCount === 1 ? "" : "s"} →
        ${formatNumber(targetCount)} target row${targetCount === 1 ? "" : "s"}
      </span>
      ${hasBlobAffinity ? '<span class="text-xs text-on-surface-variant">BLOB affinity preserves the original SQLite value types.</span>' : ""}
    </div>
  `;
}

function renderFillToggle(draft) {
  if (draft.mode !== "create") {
    return "";
  }

  const importRows = getDraftImportRows(draft);
  const hasImportedRows = importRows.length > 0;
  let description = hasImportedRows
    ? `${importRows.length} imported row${importRows.length === 1 ? "" : "s"}`
    : "Available after data import";
  if (isDuplicate(draft)) {
    description = hasImportedRows ? "with source rows" : "No source rows";
  }

  return `
    <label class="standard-checkbox table-designer-fill-toggle table-designer-checkbox-override ${hasImportedRows ? "" : "is-disabled"}">
      <input
        data-bind="table-designer-field"
        data-field="fillImportedRows"
        type="checkbox"
        ${draft.fillImportedRows ? "checked" : ""}
        ${hasImportedRows ? "" : "disabled"}
      />
      <span>Fill</span>
      <span class="table-designer-fill-toggle__meta">${escapeHtml(description)}</span>
    </label>
  `;
}

export function renderTableDesignerFeedback(draft, saveError) {
  const validationItems = (draft?.validationErrors ?? []).map((message) => ({
    title: message,
  }));
  const warningItems = draft?.warnings ?? [];
  const schemaNotes = warningItems.filter(
    (item) => item.tone === "muted" && item.code !== "COMPLEX_UNIQUE_CONSTRAINTS_PRESENT"
  );
  const alertWarnings = warningItems.filter((item) => item.tone !== "muted");

  return [
    renderDuplicateSummary(draft),
    saveError
      ? `
              <div class="table-designer-main__error">
                <div class="table-designer-main__error-code">${escapeHtml(saveError.code)}</div>
                <div class="table-designer-main__error-text">${escapeHtml(saveError.message)}</div>
              </div>
    `
      : "",
    renderWarningList(validationItems, "table-designer-banner is-validation", "Validation", "alert"),
    renderWarningList(alertWarnings, "table-designer-banner is-warning", "Warnings", "alert"),
    renderWarningList(schemaNotes, "table-designer-banner is-note", "Schema Notes", "muted"),
  ].join("");
}

function getSaveLabel(draft, saving) {
  if (draft.mode !== "create") return saving ? "Saving..." : "Save changes";
  if (!getDraftImportRows(draft).length || (isDuplicate(draft) && !draft.fillImportedRows)) {
    return saving ? "Creating..." : "Create Table";
  }
  if (isDuplicate(draft)) return saving ? "Creating & filling..." : "Create & Fill";
  return saving ? "Creating & importing..." : "Create & Import";
}

export function renderTableDesignerEditor(state) {
  const draft = state.tableDesigner.draft;

  if (state.tableDesigner.loading || state.tableDesigner.detailLoading) {
    return `
      <section class="table-designer-main__empty shell-section">
        <span class="material-symbols-outlined mb-3 text-4xl">progress_activity</span>
        <div class="table-designer-main__empty-title">Loading Schema Draft</div>
        <div class="table-designer-main__empty-text">
          Reading the current SQLite schema and preparing the editable draft.
        </div>
      </section>
    `;
  }

  if (!draft) {
    return `
      <section class="table-designer-main__empty shell-section">
        <div class="table-designer-main__empty-title">No Table Selected</div>
        <div class="table-designer-main__empty-text">
          Open an existing table from the left or start a new draft with <strong>+ New Table</strong>.
        </div>
      </section>
    `;
  }

  const catalogTables = state.tableDesigner.tables ?? [];
  const saveLabel = getSaveLabel(draft, state.tableDesigner.saving);

  return `
    <section class="table-designer-main shell-section">
      <div data-table-designer-feedback>
        ${renderTableDesignerFeedback(draft, state.tableDesigner.saveError)}
      </div>

      <section class="table-designer-main__section">
        <div class="table-designer-main__section-header">
          <div class="table-designer-main__title-row">
            <input
              class="table-designer-main__name"
              aria-label="Table name"
              data-bind="table-designer-field"
              data-field="tableName"
              placeholder="table_name"
              spellcheck="false"
              type="text"
              value="${escapeHtml(draft.tableName)}"
            />
            ${
              draft.mode === "create"
                ? `<div class="status-badge status-badge--primary">CREATE</div>`
                : ""
            }
            ${isDuplicate(draft) ? "" : renderImportSource(draft)}
          </div>
          <div class="table-designer-main__section-actions">
            <button
              class="standard-button"
              data-action="add-table-designer-column"
              type="button"
            >
              + Add column
            </button>
            <button
              class="standard-button"
              data-action="refresh-view"
              type="button"
            >
              Reload schema
            </button>
            ${renderFillToggle(draft)}
            <div class="table-designer-main__draft-actions">
              <button
                class="standard-button"
                data-action="discard-table-draft"
                ${state.tableDesigner.hasDraft && !state.tableDesigner.saving ? "" : "disabled"}
                type="button"
              >
                Discard draft
              </button>
              <button
                class="signature-button"
                data-action="save-table-designer"
                data-table-designer-save-button
                ${draft.canSave && !state.tableDesigner.saving ? "" : "disabled"}
                type="button"
              >
                ${escapeHtml(saveLabel)}
              </button>
            </div>
          </div>
        </div>
        ${renderColumnGrid(draft, catalogTables)}
      </section>
    </section>
  `;
}
