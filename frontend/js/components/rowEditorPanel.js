import { escapeHtml } from "../utils/format.js";
import { renderDropdownButton } from "./dropdownButton.js";
import { detectEmailValue } from "../utils/emailPreview.js";
import {
  compactPathForDisplay,
  detectFilePathValue,
  getPathTypeLabel,
} from "../utils/filePathPreview.js";
import {
  getTimestampPreviewForField,
  isProtectedKeyColumn,
} from "../utils/timestampPreview.js";
import {
  formatTextCellCharacterCount,
  getTextCellCharacterCount,
} from "../utils/textCellStats.js";
import { formatJsonPreview } from "../utils/jsonPreview.js";
import {
  getRowEditorValueState,
  getRowEditorValueStateLabel,
} from "../utils/rowEditorValues.js";

const URL_PATTERN = /^https?:\/\/[^\s<>"']+$/i;

function getUrlValue(value) {
  const text = String(value ?? "").trim();

  if (!URL_PATTERN.test(text)) {
    return null;
  }

  try {
    const url = new URL(text);

    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch (error) {
    return null;
  }
}

function withUrlBadge(badges = [], url) {
  if (!url) {
    return badges;
  }

  const hasUrlBadge = badges.some((badge) => {
    const label = typeof badge === "object" ? badge.label : badge;
    return String(label ?? "").toUpperCase() === "URL";
  });

  return hasUrlBadge ? badges : [...badges, { label: "URL", tone: "url" }];
}

function withEmailBadge(badges = [], email) {
  if (!email) {
    return badges;
  }

  const hasEmailBadge = badges.some((badge) => {
    const label = typeof badge === "object" ? badge.label : badge;
    return String(label ?? "").toUpperCase() === "EMAIL";
  });

  return hasEmailBadge ? badges : [...badges, { label: "EMAIL", tone: "email" }];
}

function getAllowedValues(field) {
  const seen = new Set();

  return (Array.isArray(field.allowedValues) ? field.allowedValues : [])
    .map((value) => String(value))
    .filter((value) => {
      if (seen.has(value)) {
        return false;
      }

      seen.add(value);
      return true;
    });
}

function withCheckBadge(badges = [], allowedValues = []) {
  if (!allowedValues.length) {
    return badges;
  }

  const hasCheckBadge = badges.some((badge) => {
    const label = typeof badge === "object" ? badge.label : badge;
    return String(label ?? "").toUpperCase() === "CHECK";
  });

  return hasCheckBadge ? badges : [...badges, { label: "CHECK", tone: "check" }];
}

function withFilePathBadge(badges = [], filePathPreview) {
  if (!filePathPreview) {
    return badges;
  }

  const hasPathBadge = badges.some((badge) => {
    const label = typeof badge === "object" ? badge.label : badge;
    return String(label ?? "").toUpperCase() === "PATH";
  });

  return hasPathBadge ? badges : [...badges, { label: "PATH", tone: "filepath" }];
}

function renderOpenUrlButton(url) {
  if (!url) {
    return "";
  }

  return `
    <div class="mt-2" data-row-editor-url-action>
      <button
        class="standard-button"
        data-action="open-row-editor-url"
        data-url="${escapeHtml(url)}"
        type="button"
      >
        <span class="material-symbols-outlined text-sm">open_in_new</span>
        Open in tab
      </button>
    </div>
  `;
}

function renderAllowedValuesSelect(field, allowedValues) {
  const currentValue = String(field.value ?? "");
  const isNull = getFieldRawValue(field) == null;
  const needsSelection = isNull && !allowedValues.includes("");
  const choices = !isNull && !allowedValues.includes(currentValue)
    ? [currentValue, ...allowedValues]
    : allowedValues;
  const options = choices.map((value) =>
    `<option value="${escapeHtml(value)}" ${value === currentValue ? "selected" : ""}>${
      value === "" ? "Empty string" : escapeHtml(value)
    }</option>`
  ).join("");

  return `
    <select
      class="w-full border border-outline-variant/20 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
      data-row-editor-initial-value="${escapeHtml(currentValue)}"
      data-row-editor-text-source
      data-row-editor-timestamp-source
      data-row-editor-value-source
      name="field:${escapeHtml(field.name)}"
      aria-label="${escapeHtml(field.label ?? field.name)}"
      ${needsSelection ? "required" : ""}
    >
      ${needsSelection ? '<option value="" selected disabled>Choose a value</option>' : ""}
      ${options}
    </select>
  `;
}

function getFieldColumnName(field = {}) {
  return String(field.sourceColumn ?? field.name ?? "");
}

function getFieldRawValue(field = {}) {
  return field.rawValue === undefined ? field.value : field.rawValue;
}

function getFieldTimestampPreview(field = {}, tableMeta = {}) {
  return getTimestampPreviewForField({
    columnName: getFieldColumnName(field),
    value: getFieldRawValue(field),
    tableMeta,
  });
}

function isNumberInputCompatibleValue(value) {
  if (value === null || value === undefined || value === "") {
    return true;
  }

  return /^[-+]?(?:\d+|\d*\.\d+)(?:e[-+]?\d+)?$/i.test(String(value).trim());
}

function renderTimestampPreview(field = {}, tableMeta = {}) {
  const preview = getFieldTimestampPreview(field, tableMeta);

  if (preview.kind === "protected-key") {
    return `
      <div class="text-[11px] text-on-surface-variant/55">
        Key column - shown as raw value
      </div>
    `;
  }

  return `
    <div
      class="text-[11px] text-on-surface-variant/70"
      data-row-editor-timestamp-preview
      ${preview.kind === "timestamp" ? "" : "hidden"}
    >
      ${
        preview.kind === "timestamp"
          ? `Interpretiert als Datum: ${escapeHtml(preview.formatted)}`
          : ""
      }
    </div>
  `;
}

function renderTextCharacterCountBadge(value) {
  const count = getTextCellCharacterCount(value);

  return `
    <span
      class="status-badge status-badge--muted"
      data-row-editor-char-count
      ${count === null ? "hidden" : ""}
    >
      ${count === null ? "" : escapeHtml(formatTextCellCharacterCount(count))}
    </span>
  `;
}

function renderFieldBadgesWithCharacterCount(badges = [], value) {
  const [typeBadge, ...remainingBadges] = badges;

  return [
    typeBadge ? renderFieldBadge(typeBadge) : "",
    renderTextCharacterCountBadge(value),
    ...remainingBadges.map((badge) => renderFieldBadge(badge)),
  ].join("");
}

function getFieldFilePathPreview(field = {}, tableMeta = {}) {
  return detectFilePathValue(getFieldRawValue(field), getFieldColumnName(field), tableMeta);
}

function renderFilePathPreview(field = {}, tableMeta = {}) {
  if (isProtectedKeyColumn(getFieldColumnName(field), tableMeta)) {
    return "";
  }

  const preview = getFieldFilePathPreview(field, tableMeta);

  return `
    <div
      class="border border-outline-variant/10 bg-surface-container px-4 py-4 text-xs text-on-surface"
      data-row-editor-filepath-preview
      ${preview ? "" : "hidden"}
    >
      <div class="flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.18em] text-primary-container/75">
        <span class="material-symbols-outlined text-sm">folder</span>
        Interpretiert als Filepath
      </div>
      <div class="mt-3 grid gap-2 font-mono text-[11px] leading-5">
        <div>
          <span class="text-on-surface-variant/55">Filename:</span>
          <span data-row-editor-filepath-filename>${escapeHtml(preview?.fileName ?? "N/A")}</span>
        </div>
        <div data-row-editor-filepath-directory-row ${preview?.directory ? "" : "hidden"}>
          <span class="text-on-surface-variant/55">Directory:</span>
          <span data-row-editor-filepath-directory title="${escapeHtml(preview?.directory ?? "")}">
            ${escapeHtml(preview?.directory ? compactPathForDisplay(preview.directory, 72) : "")}
          </span>
        </div>
        <div>
          <span class="text-on-surface-variant/55">Extension:</span>
          <span data-row-editor-filepath-extension>${escapeHtml(preview?.extension ?? "N/A")}</span>
        </div>
        <div>
          <span class="text-on-surface-variant/55">Type:</span>
          <span data-row-editor-filepath-type>${escapeHtml(preview ? getPathTypeLabel(preview.pathType) : "N/A")}</span>
        </div>
      </div>
    </div>
  `;
}

function renderJsonViewer(prettyJson, title = "JSON Viewer") {
  return `
    <div class="border border-outline-variant/10 bg-surface-container px-4 py-4">
      <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-primary-container/75">
        ${escapeHtml(title)}
      </div>
      <pre class="row-editor-json-preview custom-scrollbar mt-3 max-h-[18rem] overflow-auto border border-outline-variant/10 bg-surface-container-lowest px-4 py-4 font-mono text-xs leading-6 text-on-surface">${escapeHtml(
        prettyJson
      )}</pre>
    </div>
  `;
}

function renderReadonlyField(field = {}, tableMeta = {}, browse = false) {
  const label = field.label ?? field.name;
  const value = field.value;
  const rawValue = getFieldRawValue(field);
  const columnName = getFieldColumnName(field);
  const protectedKeyColumn = isProtectedKeyColumn(columnName, tableMeta);
  const filePathPreview = getFieldFilePathPreview({ ...field, rawValue }, tableMeta);
  const url = getUrlValue(value);
  const email = detectEmailValue(rawValue);
  const badges = withEmailBadge(
    withFilePathBadge(withUrlBadge(Array.isArray(label?.badges) ? label.badges : [], url), filePathPreview),
    email
  );
  const displayLabel = typeof label === "object" ? label.label : label;
  const jsonPreview = formatJsonPreview(value);
  const valueState = getRowEditorValueState(rawValue);

  return `
    <div
      class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-3"
      ${browse ? 'tabindex="0"' : ""}
      data-row-editor-column-name="${escapeHtml(columnName)}"
      data-row-editor-field
      data-row-editor-protected-key="${protectedKeyColumn ? "true" : "false"}"
      ${
      url ? "data-row-editor-url-field" : ""
    }
      ${email ? "data-row-editor-email-field" : ""}
    >
      <div class="row-editor-field-label flex flex-wrap items-center gap-2 text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">
        <span>${escapeHtml(displayLabel)}</span>
        ${renderFieldBadgesWithCharacterCount(badges, rawValue)}
        ${renderValueStateBadge(valueState, browse)}
      </div>
      ${
        jsonPreview
          ? `<div class="mt-2">${renderJsonViewer(jsonPreview)}</div>`
          : `<div class="mt-2 text-sm text-on-surface">${escapeHtml(value)}</div>`
      }
      ${renderTimestampPreview({ ...field, rawValue }, tableMeta)}
      ${renderFilePathPreview({ ...field, rawValue }, tableMeta)}
      ${renderOpenUrlButton(url)}
    </div>
  `;
}

function renderValueStateBadge(state, browse) {
  const label = getRowEditorValueStateLabel(state, browse);
  return `
    <span
      class="status-badge status-badge--muted data-value-badge"
      data-row-editor-value-state
      data-value-state="${escapeHtml(state)}"
      ${label ? "" : "hidden"}
    >${escapeHtml(label)}</span>
  `;
}

function renderNullToggle(field, checked) {
  if (field.notNull !== false) return "";

  return `
    <label class="standard-checkbox row-editor-null-toggle">
      <input type="checkbox" data-row-editor-null-toggle
        name="field-null:${escapeHtml(field.name)}"
        aria-label="Set NULL for ${escapeHtml(field.label ?? field.name)}"
        ${checked ? "checked" : ""} />
      <span>Set NULL</span>
    </label>
  `;
}

function renderEditableField(field, tableMeta = {}, browse = false) {
  const columnName = getFieldColumnName(field);
  const protectedKeyColumn = isProtectedKeyColumn(columnName, tableMeta);
  const url = getUrlValue(field.value);
  const email = detectEmailValue(getFieldRawValue(field));
  const allowedValues = getAllowedValues(field);
  const filePathPreview = getFieldFilePathPreview(field, tableMeta);
  const baseBadges = withCheckBadge(Array.isArray(field.badges) ? field.badges : [], allowedValues);
  const badges = withEmailBadge(withFilePathBadge(withUrlBadge(baseBadges, url), filePathPreview), email);
  const jsonPreview = formatJsonPreview(field.value);
  const canUseNumberInput =
    field.inputType === "number" && isNumberInputCompatibleValue(getFieldRawValue(field));
  const inputType = canUseNumberInput ? "number" : "text";
  const numberStep = field.numberStep === "1" ? "1" : "any";
  const valueState = getRowEditorValueState(getFieldRawValue(field));
  const nullSelected = field.notNull === false && valueState === "null";
  const text = String(field.value ?? "");
  // Fallback for browsers without field-sizing. HTML strips the first newline in a textarea.
  const rows = text.length > 64 || /[\r\n]/.test(text) ? 4 : 1;
  const textareaText = browse && /^[\r\n]/.test(text) ? "\n" + text : text;

  return `
    <div
      class="block space-y-2"
      data-row-editor-column-name="${escapeHtml(columnName)}"
      data-row-editor-field
      data-row-editor-initial-state="${escapeHtml(valueState)}"
      data-row-editor-protected-key="${protectedKeyColumn ? "true" : "false"}"
      ${url ? "data-row-editor-url-field" : ""}
      ${email ? "data-row-editor-email-field" : ""}
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="row-editor-field-label flex min-w-0 flex-wrap items-center gap-2 text-[10px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">
          <span>${escapeHtml(field.label ?? field.name)}</span>
          ${renderFieldBadgesWithCharacterCount(badges, inputType === "number" ? null : field.value ?? "")}
          ${renderValueStateBadge(valueState, browse)}
        </span>
        ${renderNullToggle(field, nullSelected)}
      </div>
      <fieldset class="min-w-0 space-y-2" data-row-editor-value-body ${nullSelected ? "disabled hidden" : ""}>
      ${
        jsonPreview
          ? `<div data-row-editor-json-preview-container>${renderJsonViewer(jsonPreview, "JSON Preview")}</div>`
          : ""
      }
      ${
        allowedValues.length && !jsonPreview
          ? renderAllowedValuesSelect(field, allowedValues)
          : inputType === "number" && !jsonPreview
          ? `
              <input
                class="w-full border border-outline-variant/20 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
                data-row-editor-initial-value="${escapeHtml(field.value ?? "")}"
                data-row-editor-timestamp-source
                data-row-editor-value-source
                name="field:${escapeHtml(field.name)}"
                aria-label="${escapeHtml(field.label ?? field.name)}"
                step="${escapeHtml(numberStep)}"
                type="number"
                value="${escapeHtml(field.value ?? "")}"
              />
            `
          : url && !jsonPreview
            ? `
              <input
                class="w-full border border-outline-variant/20 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface outline-none transition-colors focus:border-primary-container"
                data-row-editor-initial-value="${escapeHtml(field.value ?? "")}"
                data-row-editor-text-source
                data-row-editor-timestamp-source
                data-row-editor-value-source
                name="field:${escapeHtml(field.name)}"
                aria-label="${escapeHtml(field.label ?? field.name)}"
                data-row-editor-url-input
                spellcheck="false"
                type="text"
                value="${escapeHtml(field.value ?? "")}"
              />
              ${renderOpenUrlButton(url)}
            `
          : `
              <textarea
                ${browse && !jsonPreview ? `rows="${rows}"` : ""}
                class="w-full border border-outline-variant/20 bg-surface-container-lowest px-4 py-3 text-sm text-on-surface outline-none transition-colors focus:border-primary-container ${
                  jsonPreview ? "min-h-[14rem] font-mono leading-6" : "min-h-[56px]"
                }"
                data-row-editor-initial-value="${escapeHtml(field.value ?? "")}"
                data-row-editor-text-source
                data-row-editor-timestamp-source
                data-row-editor-value-source
                name="field:${escapeHtml(field.name)}"
                aria-label="${escapeHtml(field.label ?? field.name)}"
                spellcheck="false"
              >${escapeHtml(textareaText)}</textarea>
            `
      }
      ${renderTimestampPreview(field, tableMeta)}
      ${renderFilePathPreview(field, tableMeta)}
      </fieldset>
    </div>
  `;
}

function renderFieldBadge(badge) {
  const label = typeof badge === "object" ? badge.label : badge;

  return `
    <span class="status-badge status-badge--muted" ${badge?.tone === "type" ? "data-row-editor-type" : ""}>
      ${escapeHtml(label)}
    </span>
  `;
}

function renderBrowseRecord(table, record) {
  const heading = escapeHtml(record.title || table);
  const description = [record.title && table, record.keyLabel].filter(Boolean).join(" · ");

  return `
    <h2 class="truncate" title="${heading}">${record.title ? heading : `<code>${heading}</code>`}</h2>
    ${description ? `
      <div class="row-editor-identity">
        <code title="${escapeHtml(description)}">${escapeHtml(description)}</code>
        ${record.copyText === null ? "" : `
          <button type="button" class="standard-button" data-action="copy-row-key">
            <span class="material-symbols-outlined" aria-hidden="true">content_copy</span>
            ${escapeHtml(record.copyLabel)}
          </button>
        `}
      </div>
    ` : ""}
  `;
}

export function renderRowEditorPanel({
  title,
  browseRecord = null,
  sectionLabel = "Row Editor",
  subtitle = "",
  closeAction,
  formName,
  hiddenFields = [],
  editableFields = [],
  readonlyFields = [],
  tableMeta = {},
  disabledMessage = "",
  saveError = null,
  deleting = false,
  reloadAction = "",
  jsonActionsEnabled = false,
  submitLabel = "Review Changes",
  deleteAction = "",
  deleteRowIndex = null,
  deleteLabel = "Delete Row",
  deleteEnabled = false,
  emptyEditableMessage = "This row has no editable scalar columns.",
}) {
  const canSubmit = !disabledMessage && editableFields.length > 0;
  const canDelete = !disabledMessage && deleteEnabled;
  const formId = [formName, "-panel-form"].join("");
  const headerActions = [
    reloadAction
      ? [
          '<button class="standard-button" data-action="',
          escapeHtml(reloadAction),
          '" type="button">Reload</button>',
        ].join("")
      : "",
    jsonActionsEnabled
      ? renderDropdownButton({
          icon: "download",
          label: "Export",
          title: "Export row",
          items: [
            {
              action: "copy-row-editor-json",
              icon: "content_copy",
              label: "Copy to clipboard",
            },
            {
              action: "export-row-editor-json",
              icon: "download",
              label: "JSON file",
            },
          ],
        })
      : "",
    canSubmit
      ? [
          browseRecord ? '<button class="signature-button" form="' : '<button class="standard-button" form="',
          escapeHtml(formId),
          '" type="submit" ',
          deleting ? "disabled" : "",
          ">",
          escapeHtml(submitLabel),
          "</button>",
        ].join("")
      : "",
    canDelete
      ? [
          '<button class="delete-button" data-action="',
          escapeHtml(deleteAction),
          '" ',
          deleteRowIndex === null
            ? ""
            : ['data-row-index="', escapeHtml(String(deleteRowIndex)), '"'].join(""),
          ' type="button" ',
          deleting ? "disabled" : "",
          ">",
          '<span class="material-symbols-outlined text-sm">delete</span>',
          escapeHtml(deleting ? "Deleting..." : deleteLabel),
          "</button>",
        ].join("")
      : "",
  ]
    .filter(Boolean)
    .join("");
  const eyebrow = [sectionLabel, subtitle].filter(Boolean).join(" // ");

  return `
    <section class="flex h-full min-h-0 flex-col bg-surface-low" ${browseRecord ? "data-browse-row-editor" : ""}>
      <header class="border-b border-outline-variant/10 bg-surface-container px-6 py-5">
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0 flex-1">
            <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-primary-container/70">
              ${escapeHtml(eyebrow)}
            </div>
            ${browseRecord ? renderBrowseRecord(title, browseRecord) : `
              <h2 class="mt-1 truncate font-body text-lg font-black uppercase tracking-tight text-on-surface">
                ${escapeHtml(title)}
              </h2>
            `}
          </div>
          <button
            aria-label="Close panel"
            class="query-history-icon-button shrink-0"
            data-action="${escapeHtml(closeAction)}"
            type="button"
          >
            <span class="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>
        ${
          headerActions
            ? `
                <div class="row-editor-actions mt-4 flex flex-wrap items-center justify-end gap-2">
                  ${headerActions}
                </div>
              `
            : ""
        }
      </header>
      <div class="custom-scrollbar flex-1 overflow-auto px-6 py-6">
        ${
          disabledMessage
            ? `
                <div class="border border-error/20 bg-error-container/10 px-4 py-4 text-sm text-on-surface">
                  ${escapeHtml(disabledMessage)}
                </div>
              `
            : `
                <form class="space-y-6" data-form="${escapeHtml(formName)}" id="${escapeHtml(formId)}">
                  ${hiddenFields
                    .map(
                      (field) => `
                        <input
                          name="${escapeHtml(field.name)}"
                          type="hidden"
                          value="${escapeHtml(field.value ?? "")}"
                        />
                      `
                    )
                    .join("")}
                  ${
                    editableFields.length
                      ? `
                          <div class="space-y-4">
                            ${editableFields
                              .map((field) => renderEditableField(field, tableMeta, Boolean(browseRecord)))
                              .join("")}
                          </div>
                        `
                      : `<div class="text-sm text-on-surface-variant/55">${escapeHtml(
                          emptyEditableMessage
                        )}</div>`
                  }
                  ${
                    saveError
                      ? `
                          <div class="border border-error/20 bg-error-container/10 px-4 py-4 text-sm text-on-surface">
                            <div class="font-body text-xs font-bold uppercase tracking-[0.18em] text-error">
                              ${escapeHtml(saveError.code)}
                            </div>
                            <div class="mt-2">${escapeHtml(saveError.message)}</div>
                          </div>
                        `
                      : ""
                  }
                </form>
              `
        }
        ${
          readonlyFields.length
            ? `
                <div class="mt-8 space-y-3">
                  <div class="text-[10px] font-bold uppercase tracking-[0.2em] text-primary-container">
                    Locked Fields
                  </div>
                  <div class="space-y-3">
                    ${readonlyFields
                      .map((field) => renderReadonlyField(field, tableMeta, Boolean(browseRecord)))
                      .join("")}
                  </div>
                </div>
              `
            : ""
        }
      </div>
    </section>
  `;
}
