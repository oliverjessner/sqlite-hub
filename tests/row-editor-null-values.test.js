const Database = require("better-sqlite3");
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { DataBrowserService } = require("../server/services/sqlite/dataBrowserService");

async function loadFrontendModule(relativePath) {
  return import(pathToFileURL(path.resolve(__dirname, relativePath)).href);
}

test("row editor values preserve NULL and empty string as distinct values", async () => {
  const {
    buildRowEditorSubmittedValues,
    getRowEditorValueState,
    getRowEditorValueStateLabel,
  } = await loadFrontendModule("../frontend/js/utils/rowEditorValues.js");
  const formData = new FormData();

  formData.append("field:title", "");
  formData.append("field:description", "");
  formData.append("field:count", "42");

  assert.deepEqual(buildRowEditorSubmittedValues(formData, {
    title: { initialState: "empty", dirty: false },
    description: { initialState: "null", dirty: false },
  }), {
    title: "",
    description: null,
    count: "42",
  });
  assert.equal(
    buildRowEditorSubmittedValues(formData, {
      description: { initialState: "null", dirty: true },
    }).description,
    ""
  );
  assert.equal(getRowEditorValueState(null), "null");
  assert.equal(getRowEditorValueState(""), "empty");
  assert.equal(getRowEditorValueState("text"), "value");
  assert.equal(getRowEditorValueStateLabel("null"), "NULL");
  assert.equal(getRowEditorValueStateLabel("empty"), "EMPTY STRING");
});

test("the NULL checkbox submits SQL NULL even when the value input is disabled", async () => {
  const { buildRowEditorSubmittedValues } = await loadFrontendModule("../frontend/js/utils/rowEditorValues.js");
  const formData = new FormData();
  formData.set("rowIndex", "1");
  formData.set("field-null:a:b", "on");
  formData.set("field:literal", "NULL");
  formData.set("field:zero", "0");
  formData.set("field:empty", "");
  const metadata = { empty: { initialState: "null", dirty: true } };

  assert.deepEqual(buildRowEditorSubmittedValues(formData, metadata), {
    "a:b": null,
    literal: "NULL",
    zero: "0",
    empty: "",
  });
  formData.delete("field-null:a:b");
  formData.set("field:a:b", "restored");
  assert.equal(buildRowEditorSubmittedValues(formData, metadata)["a:b"], "restored");
});

test("row editor offers Set NULL only on nullable, editable fields", async () => {
  const { renderRowEditorPanel } = await loadFrontendModule(
    "../frontend/js/components/rowEditorPanel.js"
  );
  const html = renderRowEditorPanel({
    title: "Values",
    closeAction: "close",
    formName: "save-data-row",
    editableFields: [
      {
        name: "nullable_text",
        label: "nullable_text",
        rawValue: null,
        value: "",
        notNull: false,
      },
      {
        name: "empty_text",
        label: "empty_text",
        rawValue: "",
        value: "",
        notNull: false,
      },
      {
        name: "required_text",
        label: "required_text",
        rawValue: "value",
        value: "value",
        notNull: true,
      },
    ],
    readonlyFields: [{ name: "id", value: "1", notNull: false }],
  });

  assert.match(html, /data-value-state="null"[^>]*>NULL</s);
  assert.match(html, /data-value-state="empty"[^>]*>EMPTY STRING</s);
  assert.match(html, /data-value-state="value"[^>]*>VALUE</s);
  assert.equal(html.match(/data-row-editor-null-toggle/g)?.length, 2);
  assert.match(html, /name="field-null:nullable_text"[^>]*checked/);
  assert.match(html, /data-row-editor-value-body disabled hidden[^>]*>[\s\S]*?name="field:nullable_text"/);
  assert.match(html, /name="field-null:empty_text"/);
  assert.doesNotMatch(html, /name="field-null:empty_text"[^>]*checked/);
  assert.doesNotMatch(html, /name="field-null:(?:required_text|id)"/);
});

test("CHECK choices do not conflate an unset value with literal NULL or an empty string", async () => {
  const { renderRowEditorPanel } = await loadFrontendModule("../frontend/js/components/rowEditorPanel.js");
  const render = (allowedValues, rawValue = null) => renderRowEditorPanel({
    title: "Values",
    closeAction: "close",
    formName: "save-editor-row",
    editableFields: [{ name: "status", rawValue, value: rawValue ?? "", notNull: false, allowedValues }],
  });

  const unset = render(["NULL", "open"]);
  assert.match(unset, /name="field-null:status"[^>]*checked/);
  assert.match(unset, /<select[^>]*required[^>]*>\s*<option value="" selected disabled>Choose a value/);
  assert.doesNotMatch(unset, />Empty string</);
  const literal = render(["NULL", "open"], "NULL");
  assert.doesNotMatch(literal, /name="field-null:status"[^>]*checked/);
  assert.match(literal, /<option value="NULL" selected>NULL</);
  const empty = render(["", "open"], "");
  assert.equal(empty.match(/<option value=""/g)?.length, 1);
  assert.match(empty, /<option value="" selected>Empty string</);
  assert.doesNotMatch(empty, /<select[^>]*required/);
});

test("Set NULL covers number, URL and JSON editors and stays out of read-only panels", async () => {
  const { renderRowEditorPanel } = await loadFrontendModule("../frontend/js/components/rowEditorPanel.js");
  const options = {
    title: "Values",
    closeAction: "close",
    formName: "save-data-row",
    editableFields: [
      { name: "amount", notNull: false, value: "0", rawValue: 0, inputType: "number" },
      { name: "link", notNull: false, value: "https://example.org/" },
      { name: "body", notNull: false, value: '{"key":"value"}' },
    ],
  };
  const html = renderRowEditorPanel(options);
  assert.equal(html.match(/data-row-editor-null-toggle/g)?.length, 3);
  assert.doesNotMatch(html, /data-row-editor-null-toggle[^>]*checked/);
  assert.match(html, /name="field:amount"[^>]*type="number"[^>]*value="0"/);
  assert.match(html, /data-row-editor-url-action/);
  assert.match(html, /data-row-editor-json-preview-container/);
  assert.doesNotMatch(renderRowEditorPanel({ ...options, disabledMessage: "Read-only" }), /Set NULL/);
});

test("row editor delete button renders a trash icon", async () => {
  const { renderRowEditorPanel } = await loadFrontendModule(
    "../frontend/js/components/rowEditorPanel.js"
  );
  const html = renderRowEditorPanel({
    title: "Values",
    closeAction: "close",
    formName: "save-data-row",
    deleteAction: "delete-data-row",
    deleteEnabled: true,
    deleteRowIndex: 0,
    editableFields: [
      {
        name: "title",
        label: "title",
        value: "Acme",
      },
    ],
  });

  assert.match(html, /class="delete-button"[^>]*data-action="delete-data-row"/);
  assert.match(html, /<span class="material-symbols-outlined text-sm">delete<\/span>\s*Delete Row/);
});

test("row editor JSON actions render as an export dropdown", async () => {
  const { renderRowEditorPanel } = await loadFrontendModule(
    "../frontend/js/components/rowEditorPanel.js"
  );
  const html = renderRowEditorPanel({
    title: "Values",
    closeAction: "close",
    formName: "save-data-row",
    jsonActionsEnabled: true,
    editableFields: [
      {
        name: "title",
        label: "title",
        value: "Acme",
      },
    ],
  });

  assert.match(html, /data-dropdown-button/);
  assert.match(html, /Export/);
  assert.match(html, /data-action="copy-row-editor-json"/);
  assert.match(html, /Copy to clipboard/);
  assert.match(html, /data-action="export-row-editor-json"/);
  assert.match(html, /JSON file/);
  assert.match(html, /data-action="insert-row-editor-json-into-document"/);
  assert.match(html, /Markdown document/);
  assert.doesNotMatch(html, /Copy as JSON|Export as JSON/);
});

async function renderRowReview(options) {
  const { getState } = await loadFrontendModule("../frontend/js/store.js");
  const { renderModal } = await loadFrontendModule("../frontend/js/components/modal.js");
  const state = getState();
  state.modal = {
    kind: "row-update-preview",
    tableName: "notes",
    preview: null,
    loading: false,
    submitting: false,
    error: null,
    ...options,
  };
  return renderModal(state);
}

const rowPreview = {
  sql: "UPDATE notes SET title = ?, body = ? WHERE id = ?",
  changes: [
    { column: "title", oldValue: "NULL", newValue: null },
    { column: "body", oldValue: null, newValue: "" },
  ],
  params: [{ index: 1, value: null }, { index: 2, value: "" }, { index: 3, value: 7 }],
  warnings: ["Check <title> before applying."],
};

function assertReviewNavigation(html, disabled) {
  const closeButtons = html.match(/<button[^>]*data-action="close-modal"[^>]*>/g);
  assert.equal(closeButtons?.length, 2);
  for (const button of closeButtons) {
    assert.equal(button.includes("disabled"), disabled, button);
  }
  assert.match(html, /data-action="close-modal"[^>]*autofocus[^>]*>\s*Back to Edit\s*</);
}

test("row review opens immediately and only offers a return to editing until a preview loads", async () => {
  const loading = await renderRowReview({ loading: true });
  assert.match(loading, /<h2[^>]*>\s*Review Changes\s*</);
  assert.match(loading, /role="status"[^>]*data-row-update-preview-loading>Loading preview/);
  const failed = await renderRowReview({ error: { code: "PREVIEW_FAILED", message: "Invalid <value>" } });
  assert.match(failed, /role="alert"[\s\S]*Invalid &lt;value&gt;/);
  assert.doesNotMatch(failed, /Loading preview/);
  for (const html of [loading, failed]) {
    assert.match(html, /data-form="apply-row-update-preview"/);
    assertReviewNavigation(html, false);
    assert.doesNotMatch(html, /type="submit"|Apply Changes|SQL Preview|Changed Values|No changed values/);
  }
});

test("row review keeps the SQL, warnings, parameters and distinct SQL NULL and empty values", async () => {
  const html = await renderRowReview({ preview: rowPreview });
  assertReviewNavigation(html, false);
  assert.ok(html.includes(rowPreview.sql));
  assert.match(html, /Check &lt;title&gt; before applying/);
  assert.match(html, /<td[^>]*>NULL<\/td>/);
  assert.match(html, /Parameters/);
  assert.equal(html.match(/data-value-state="null"/g)?.length, 3);
  assert.equal(html.match(/data-value-state="empty"/g)?.length, 2);
  assert.match(html, /type="submit"\s*>\s*Apply Changes\s*</);
});

test("row review locks both exits and Apply while saving and permits retry after a failed apply", async () => {
  const saving = await renderRowReview({ preview: rowPreview, submitting: true });
  assertReviewNavigation(saving, true);
  assert.match(saving, /type="submit"[^>]*disabled[^>]*>\s*Applying\.\.\./);

  const failed = await renderRowReview({
    preview: rowPreview,
    error: { code: "UPDATE_FAILED", message: "Update rejected" },
  });
  assertReviewNavigation(failed, false);
  assert.match(failed, /role="alert"[\s\S]*Update rejected/);
  assert.ok(failed.includes(rowPreview.sql));
  assert.match(failed, /type="submit"\s*>\s*Apply Changes\s*</);
});

test("data updates can change NULL to empty string and empty string to NULL", () => {
  const db = new Database(":memory:");

  try {
    db.exec(`
      CREATE TABLE values_test (
        id INTEGER PRIMARY KEY,
        nullable_text TEXT,
        empty_text TEXT
      );
      INSERT INTO values_test (id, nullable_text, empty_text) VALUES (1, NULL, '');
    `);
    const service = new DataBrowserService({
      connectionManager: {
        assertWritable() {},
        getActiveDatabase: () => db,
      },
    });
    const identity = service.getTableData("values_test", { limit: 10 }).rows[0].__identity;
    const preview = service.previewTableRowUpdate("values_test", {
      identity,
      values: {
        nullable_text: "",
        empty_text: null,
      },
    });

    assert.deepEqual(preview.changes, [
      { column: "nullable_text", oldValue: null, newValue: "" },
      { column: "empty_text", oldValue: "", newValue: null },
    ]);
    assert.deepEqual(preview.params.slice(0, 2), [
      { index: 1, value: "" },
      { index: 2, value: null },
    ]);

    service.updateTableRow("values_test", {
      identity,
      values: {
        nullable_text: "",
        empty_text: null,
      },
    });
    const row = db.prepare("SELECT nullable_text, empty_text FROM values_test WHERE id = 1").get();

    assert.equal(row.nullable_text, "");
    assert.equal(row.empty_text, null);
  } finally {
    db.close();
  }
});
