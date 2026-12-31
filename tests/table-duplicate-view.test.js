const assert = require("node:assert/strict");
const test = require("node:test");

async function duplicate(values, sourceName = "Displayed rows") {
  const { createTableDesignerDraftFromDuplicate } = await import("../frontend/js/utils/tableDesigner.js");
  return createTableDesignerDraftFromDuplicate({
    result: { columns: ["title"], rows: values.map(title => ({ title })) },
    fileName: "copy",
    sourceName,
  }).draft;
}

test("duplicate counts in the designer feedback survive renaming and follow Fill", async () => {
  const { renderTableDesignerEditor, renderTableDesignerFeedback } =
    await import("../frontend/js/components/tableDesignerEditor.js");
  const { updateTableDesignerDraftField } = await import("../frontend/js/utils/tableDesigner.js");
  let draft = await duplicate(["A", null, "", "B"]);
  const render = () => renderTableDesignerEditor({ tableDesigner: { draft } });
  const editor = render();
  assert.match(editor, /data-table-designer-feedback[\s\S]*Displayed rows[\s\S]*data-duplicate-counts/);
  assert.match(editor, /4 source rows\s*→\s*4 target rows/);
  assert.match(editor, /Create &amp; Fill/);
  assert.doesNotMatch(editor, /imported rows|SOURCE \/\/ CSV/);

  draft = updateTableDesignerDraftField(draft, "tableName", "new_name");
  assert.match(renderTableDesignerFeedback(draft), /4 source rows\s*→\s*4 target rows/);
  draft = updateTableDesignerDraftField(draft, "fillImportedRows", false);
  assert.match(renderTableDesignerFeedback(draft), /4 source rows\s*→\s*0 target rows/);
  assert.match(render(), /Create Table/);
  draft = updateTableDesignerDraftField(draft, "fillImportedRows", true);
  assert.match(render(), /4 source rows\s*→\s*4 target rows/);
});

test("zero and one source row use the correct labels even when the last mapping is removed", async () => {
  const { renderTableDesignerEditor, renderTableDesignerFeedback } =
    await import("../frontend/js/components/tableDesignerEditor.js");
  const { removeTableDesignerColumn } = await import("../frontend/js/utils/tableDesigner.js");
  const empty = await duplicate([], "SQL query");
  const editor = renderTableDesignerEditor({ tableDesigner: { draft: empty } });
  assert.match(editor, /SQL query/);
  assert.match(editor, /0 source rows\s*→\s*0 target rows/);
  assert.match(editor, /data-field="fillImportedRows"[^>]*disabled/);
  assert.doesNotMatch(editor, /Available after data import/);

  const draft = await duplicate([null], "<customers>");
  const summary = renderTableDesignerFeedback(draft);
  assert.match(summary, /&lt;customers&gt;/);
  assert.doesNotMatch(summary, /<customers>/);
  assert.match(summary, /1 source row\s*→\s*1 target row\b/);
  const removed = removeTableDesignerColumn(draft, draft.columns[0].id);
  assert.match(renderTableDesignerFeedback(removed), /1 source row\s*→\s*0 target rows/);
});

test("the BLOB affinity hint follows column edits in the partial feedback render", async () => {
  const { renderTableDesignerFeedback } = await import("../frontend/js/components/tableDesignerEditor.js");
  const { updateTableDesignerColumnField } = await import("../frontend/js/utils/tableDesigner.js");
  const draft = await duplicate(["001", 2]);
  assert.match(renderTableDesignerFeedback(draft), /BLOB affinity/);
  const edited = updateTableDesignerColumnField(draft, draft.columns[0].id, "type", "TEXT");
  const feedback = renderTableDesignerFeedback(edited);
  assert.doesNotMatch(feedback, /BLOB affinity/);
  assert.match(feedback, /2 source rows\s*→\s*2 target rows/);
});

test("file imports keep their import controls without duplicate row counts", async () => {
  const { renderTableDesignerEditor } = await import("../frontend/js/components/tableDesignerEditor.js");
  const { createTableDesignerDraftFromImport } = await import("../frontend/js/utils/tableDesigner.js");
  for (const format of ["csv", "tsv", "json"]) {
    const text = format === "json" ? '[{"title":"A"}]' : "title\nA";
    const { draft } = createTableDesignerDraftFromImport({ fileName: `notes.${format}`, format, text });
    const editor = renderTableDesignerEditor({ tableDesigner: { draft } });
    assert.match(editor, /1 imported row/);
    assert.match(editor, /Create &amp; Import/);
    assert.doesNotMatch(editor, /data-duplicate-counts|SOURCE \/\/ DUPLICATE/);
  }
});

test("SQL keeps typed duplication while Browse offers Duplicate table only outside file export", async () => {
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const { renderDataView } = await import("../frontend/js/views/data.js");
  const { getState } = await import("../frontend/js/store.js");
  const state = getState();
  state.connections.active = { id: "local", label: "Notes" };
  state.editor.sqlText = "SELECT 1";
  state.modal = { kind: "query-export", filename: "copy" };
  const sql = renderModal(state);
  assert.match(sql, /type="button" data-action="duplicate-query-as-table"[\s\S]*SQLite types and NULLs are preserved[\s\S]*Run query &amp; duplicate as table/);
  assert.doesNotMatch(sql, /<option value="table"/);
  state.editor.result = { columns: ["n"], rows: [{ n: 1 }], sql: state.editor.sqlText };
  assert.match(renderModal(state), /data-action="duplicate-query-as-table"[^>]*>\s*Duplicate as table\s*<\/button>/);
  assert.doesNotMatch(sql, /columns inferred|rows prefilled/);

  state.route = { name: "data", path: "/browse/notes", params: { mode: "browse" } };
  state.dataBrowser.selectedTable = "notes";
  state.dataBrowser.table = { name: "notes", columns: ["title"], rows: [{ title: "Test" }], rowCount: 1 };
  state.modal = { kind: "data-export", filename: "copy.csv", format: "csv" };
  const browse = renderModal(state);
  assert.doesNotMatch(browse, /duplicate-data-table|Duplicate|data-export-format="table"|columns inferred|rows prefilled/);
  for (const compact of [false, true]) {
    state.dataBrowser.compact = compact;
    const { main } = renderDataView(state);
    assert.equal(main.match(/data-action="duplicate-data-table"/g)?.length, 1);
    assert.match(main, /data-action="duplicate-data-table"[\s\S]*?Duplicate table…/);
    assert.match(main, /data-action="open-data-export-modal"/);
  }
});
