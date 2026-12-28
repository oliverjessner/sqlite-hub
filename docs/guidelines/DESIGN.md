# SQLite Hub UI Rules for Codex

Follow these rules exactly when creating or modifying UI controls.

1. Reuse existing shared components before creating anything new.
2. Use exactly one semantic main class per control.
3. Never combine multiple primary button-style classes (`standard-button`, `signature-button`, `delete-button`) on the same element.
4. View-specific classes may change layout, width, spacing, or position only.
5. View-specific classes must not redefine the base style of shared components.
6. The standard height for buttons and compact interactive controls is `32px`.
7. The source of truth for button height is `--button-height` in `frontend/styles/tokens.css`.
8. The source of truth for form control height is `--control-height` in `frontend/styles/tokens.css`.
9. Controls in the same row must have the same height unless one is a text input or textarea.
10. All regular buttons must use one of these base classes only: `standard-button`, `signature-button`, `delete-button`.
11. Use `standard-button` for normal actions.
12. Use `signature-button` only for the primary yellow CTA in a context.
13. Use `delete-button` only for destructive actions.
14. Delete buttons must show the `delete` Material Symbol before the text label.
15. `signature-button` must keep its hover state and chamfered corner.
16. All visible clickable buttons must have a hover state.
17. Disabled states must come from the shared component, not from local view CSS.
18. Dropdown toggles may combine a base button class with `dropdown-button__toggle`; that class may only control dropdown layout and open-state behavior.
19. Visibility/toggle buttons may combine a base button class with `panel-toggle-button`; that class is the shared toggle-state modifier.
20. All reusable checkboxes must use `standard-checkbox`.
21. Do not build feature-specific checkbox shells or checkbox base styles.
22. Inputs and selects must follow the shared base rules in `frontend/styles/base.css`.
23. Ghost or transparent inputs must not use a white background, including unfocused state.
24. When a new control pattern appears in multiple places, promote it to a shared component first, then migrate existing usages.

## Source of Truth

- `frontend/styles/tokens.css`
- `frontend/styles/base.css`
- `frontend/index.html`

## Default Decision Rules

- Prefer reuse over invention.
- Prefer migration over local override.
- Prefer shared component updates over per-view fixes.

## Multi-Pick Dropdowns

- Use this pattern for compact filters where the user can select multiple values, such as `TAGS`.
- Use `details.dropdown-button` with a `standard-button dropdown-button__toggle` summary.
- The toggle must have a fixed or bounded responsive width; it must not grow with long selected values.
- The toggle label must be wrapped in its own label span with `min-width: 0`, `overflow: hidden`, `text-overflow: ellipsis`, and `white-space: nowrap`.
- The toggle must keep a mandatory left inset. Do not rely only on inherited button padding; set explicit left padding on the pattern class when needed.
- The chevron must remain visible for all selected labels.
- Put the full selected label in `title` when the visible label may truncate.
- The dropdown panel must have visible inner padding. Header text, checkbox rows, and footer actions must never touch the panel edge.
- Multi-pick rows must use a stable grid: checkbox, truncated label, optional count.
- Row labels should follow the existing technical style: mono, uppercase, compact, and muted until hover or active state.
- Counts belong on the right edge and must not compress the label into the checkbox.
- The reset action belongs in a compact footer row, visually secondary to the selected values.
- Do not use native `<select multiple>` for this app UI.

## UX behavior

- Below 768px, use the top bar menu to open the existing sidebar and database picker over the workspace. Close the picker first on Escape, then close navigation and return focus to the menu button.
- Show **Overview** and **Backups** below the active database picker only when a database is open. Keep both destinations in the main navigation. Each **Top Tables** row in Overview has one accessible Browse link covering the row.
- Keep the group name and the disclosure button separate in the sidebar. The name links to the last visited child. The button changes only the visibility of its own panel and exposes that state with `aria-expanded` and `aria-controls`. Tab visits visible links. Right Arrow opens and focuses the first link. Left Arrow or Escape closes the group and focuses its button.
- Keep the start page, Connections and dialog titles consistent with **Open Database**, **Create Database** and **Find Installed Databases**. Discovery opens its settings first. Highlight the active database or the last opened saved database with its full path and access mode. Discovery alone does not count as opening a file.
- In **Generate Synthetic Data**, keep **Preview** available for a read-only database. Disable **Insert Rows** and link the button to a visible explanation with `aria-describedby`.
- All drawers must close with `Escape`.
- All modal windows must close with `Escape`.
- Close only the topmost active layer per `Escape` press. Return focus to the trigger when a menu, drawer or dialog closes. Ignore key repeats and composition events.
- Focused text-like input elements must clear their value with `Escape` before any parent drawer, modal, dropdown, or selection state handles the key.
- Search inputs must clear with `Escape` and dispatch the same input/update behavior as manual clearing.
- Preserve edits in multiline textareas. If closing a dialog or drawer would discard edited text, warn on the first `Escape` and require a second press to discard it. Editing again cancels the warning.
- If an input is already empty, `Escape` may continue to the next applicable close/clear behavior.

## Drawer Inventory

- Backup Compare Drawer
- Charts Query Detail Drawer
- Table Designer Check Constraints Drawer
- SQL Editor Query History Drawer
- Data Row Editor Drawer

## Drawer Header Pattern

- Every drawer header must use one small mono eyebrow followed directly by one `h2`.
- The eyebrow uses `font-mono text-[10px] uppercase tracking-[0.18em] text-primary-container/70`.
- The `h2` uses `mt-1 truncate font-body text-lg font-black uppercase tracking-tight text-on-surface`.
- Drawer context belongs in the eyebrow as `Feature // Context`.
- Do not add a third subtitle line under the `h2`.
- Drawer badges must use `status-badge status-badge--muted`.

## Modal Inventory

Give the shared dialog an accessible name from its heading. Focus the first editable field or the safe action for a confirmation. Honor explicit focus targets for validation errors. During updates, preserve the current control and text selection when possible.

Keep Tab and Shift+Tab inside the dialog and suspend workspace shortcuts. When all controls are disabled, focus the dialog itself. When the dialog closes, restore focus to the opener in the same view and database. For actions in a closed menu, focus its summary.

All app modals use the shared shell in `frontend/js/components/modal.js` through `renderModal(state)` and its `contentByKind` map. The single modal state lives at `state.modal`. The generic opener is `openModal(kind, options)` in `frontend/js/store.js`; generic `data-action="open-modal"` dispatch is handled in `frontend/js/app.js`.

| Modal kind                           | Where it appears                                                                                                       | Open/state owner                                                                                                                                                                           | Body renderer                                |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| `open-connection`                    | Landing and Connections entry actions in `frontend/js/components/emptyState.js` and `frontend/js/views/connections.js` | Generic `openModal()` with `data-modal="open-connection"`                                                                                                                                  | `renderOpenConnectionForm()`                 |
| `create-connection`                  | Landing and Connections entry actions in `frontend/js/components/emptyState.js` and `frontend/js/views/connections.js` | Generic `openModal()` with `data-modal="create-connection"`                                                                                                                                | `renderCreateDatabaseForm()`                 |
| `import-sql`                         | Existing import modal path; no current visible opener found                                                            | Generic `openModal('import-sql')` if a trigger is added; submitted by `submitImportSql()` in `frontend/js/store.js`                                                                        | `renderImportSqlForm()`                      |
| `edit-connection`                    | Connection cards in `frontend/js/components/connectionCard.js`                                                         | `openEditConnectionModal()` in `frontend/js/store.js`; `edit-connection` action in `frontend/js/app.js`                                                                                    | `renderEditConnectionForm()`                 |
| `create-backup`                      | Backups route actions in `frontend/js/views/backups.js`                                                                | `openCreateBackupModal()` in `frontend/js/store.js`; `open-create-backup-modal` action in `frontend/js/app.js`                                                                             | `renderCreateBackupForm()`                   |
| `edit-backup`                        | Backup row actions in `frontend/js/views/backups.js`                                                                   | `openEditBackupModal()` in `frontend/js/store.js`; `open-edit-backup-modal` action in `frontend/js/app.js`                                                                                 | `renderEditBackupForm()`                     |
| `delete-backup`                      | Backup row actions in `frontend/js/views/backups.js`                                                                   | `openDeleteBackupModal()` in `frontend/js/store.js`; `open-delete-backup-modal` action in `frontend/js/app.js`                                                                             | `renderDeleteBackupForm()`                   |
| `backup-safety`                      | Restore, SQL execution, and import safety flows                                                                        | `openRestoreBackupModal()` plus safety branches in `frontend/js/store.js`; `backup-safety-create`, `backup-safety-continue`, and `backup-safety-cancel` actions in `frontend/js/app.js`    | `renderBackupSafetyForm()`                   |
| `backup-restore-preview`             | Optional read-only comparison from the restore safety dialog                                                          | `previewRestoreBackup()` reuses the backup comparison. Escape and `close-modal` return to the same backup and focus **Preview changes**.                                                    | `renderRestorePreview()`                      |
| `transaction-switch`                 | Switching or closing the active database while a transaction is open                                                   | `requestConnectionChange()` in `frontend/js/store.js` opens the modal. `frontend/js/app.js` handles `resolve-transaction-switch` and `close-modal`.                                        | `renderTransactionSwitchModal()`             |
| `generate-types`                     | Structure/Table tooling via `frontend/js/components/generateTypesDropdown.js`                                          | `openGenerateTypesModal()` in `frontend/js/store.js`; `open-generate-types-modal` action in `frontend/js/app.js`                                                                           | `renderGenerateTypesForm()`                  |
| `generate-data`                      | Data Browser actions in `frontend/js/views/data.js`                                                                    | `openGenerateDataModal()` in `frontend/js/store.js`; `open-generate-data-modal` action in `frontend/js/app.js`                                                                             | `renderGenerateDataForm()`                   |
| `delete-row`                         | Data Browser rows and SQL Editor editable result rows                                                                  | `openDeleteDataRowModal()` and `openDeleteEditorRowModal()` in `frontend/js/store.js`; `delete-data-row` and `delete-editor-row` actions in `frontend/js/app.js`                           | `renderDeleteRowConfirmForm()`               |
| `row-update-preview`                 | Data Browser and SQL Editor row edit preview flow                                                                      | Row update preview state branches in `frontend/js/store.js`; `apply-row-update-preview` action in `frontend/js/app.js`                                                                     | `renderRowUpdatePreviewForm()`               |
| `chart-editor`                       | Charts detail actions in `frontend/js/views/charts.js`                                                                 | `openCreateQueryChartModal()` and `openEditQueryChartModal()` in `frontend/js/store.js`; `open-create-query-chart-modal` and `open-edit-query-chart-modal` actions in `frontend/js/app.js` | `renderChartEditorForm()`                    |
| `delete-chart`                       | Charts detail chart actions in `frontend/js/views/charts.js`                                                           | `openDeleteQueryChartModal()` in `frontend/js/store.js`; `open-delete-query-chart-modal` action in `frontend/js/app.js`                                                                    | `renderDeleteChartForm()`                    |
| `delete-query-history`               | Query history detail/actions in `frontend/js/components/queryHistoryDetail.js`                                         | `openDeleteQueryHistoryModal()` in `frontend/js/store.js`; `open-delete-query-history-modal` action in `frontend/js/app.js`                                                                | `renderDeleteQueryHistoryForm()`             |
| `clear-query-history`                | Clear Recent in the SQL Editor query history menu                                                                      | `openClearQueryHistoryModal()` in `frontend/js/store.js` opens the dialog. `frontend/js/app.js` handles `open-clear-query-history-modal`.                                                  | `renderClearQueryHistoryForm()`              |
| `discard-table-draft`                | Discarding a Table Designer draft or replacing it with an import or duplicate                                          | `frontend/js/app.js` handles `confirm-discard-table-draft` and `close-modal` for the pending draft change.                                                                                 | `renderDiscardTableDraftModal()`             |
| `document-save-error`                | Leaving an unsaved document or switching databases after a failed save                                                 | `frontend/js/app.js` handles `retry-document-save`, `discard-document-changes` and `close-modal` for the pending navigation.                                                               | `renderDocumentSaveErrorModal()`             |
| `delete-document`                    | Documents route actions in `frontend/js/views/documents.js`                                                            | `openDeleteDocumentModal()` in `frontend/js/store.js`; `delete-document` action in `frontend/js/app.js`                                                                                    | `renderDeleteDocumentForm()`                 |
| `delete-api-token`                   | Settings API token actions in `frontend/js/views/settings.js`                                                          | `openDeleteSettingsApiTokenModal()` in `frontend/js/store.js`; `open-delete-api-token-modal` action in `frontend/js/app.js`                                                                | `renderDeleteApiTokenForm()`                 |
| `document-insert-table`              | Documents editor insert menu in `frontend/js/views/documents.js`                                                       | `openDocumentInsertTableModal()` in `frontend/js/store.js`; `open-document-insert-table-modal` action in `frontend/js/app.js`                                                              | `renderDocumentInsertTableForm()`            |
| `document-insert-note`               | Documents editor insert menu in `frontend/js/views/documents.js`                                                       | `openDocumentInsertNoteModal()` in `frontend/js/store.js`; `open-document-insert-note-modal` action in `frontend/js/app.js`                                                                | `renderDocumentInsertNoteForm()`             |
| `document-insert-chart`              | The Documents insert menu and the relink action for unavailable chart images                                           | `frontend/js/app.js` handles `open-document-insert-chart-modal` and `relink-document-chart`. Both use the same chart selector in `frontend/js/store.js`.                                   | `renderDocumentInsertChartForm()`            |
| `query-export`                       | SQL Editor toolbar in `frontend/js/components/queryEditor.js`                                                          | `openQueryExportModal()` in `frontend/js/store.js` opens the dialog. `frontend/js/app.js` handles `open-query-export-modal` and `set-query-export-source`.                                 | `renderQueryExportModal()`                   |
| `data-export`                        | Data Browser actions in `frontend/js/views/data.js`                                                                    | `openDataExportModal()` in `frontend/js/store.js`; `open-data-export-modal` action in `frontend/js/app.js`                                                                                 | `renderDataExportModal()`                    |
| `copy-column`                        | Query/Data result column actions in `frontend/js/components/queryResults.js`                                           | `openCopyColumnModal()` in `frontend/js/store.js`; `open-copy-column-modal` action in `frontend/js/app.js`                                                                                 | `renderCopyColumnModal()`                    |
| `create-media-tagging-tag-table`     | Media Tagging setup in `frontend/js/views/mediaTagging.js`                                                             | Generic `openModal()` with `data-modal="create-media-tagging-tag-table"`; submitted by `submitCreateMediaTaggingTagTable()` in `frontend/js/store.js`                                      | `renderCreateMediaTaggingTagTableForm()`     |
| `create-media-tagging-mapping-table` | Media Tagging setup in `frontend/js/views/mediaTagging.js`                                                             | Generic `openModal()` with `data-modal="create-media-tagging-mapping-table"`; submitted by `submitCreateMediaTaggingMappingTable()` in `frontend/js/store.js`                              | `renderCreateMediaTaggingMappingTableForm()` |

## Row Editor

- In Browse and SQL results, use **Review Changes** for the preview and **Apply Changes** for the write.
- Keep the edit form mounted while the preview loads and while applying. **Back to Edit**, the close button and Escape return to the same draft, including any text hidden by **Set NULL**.
- Keep Apply unavailable until the preview is ready. During the write, prevent duplicate submissions and closing the confirmation.

## Open Database

- Keep the submitted path, label and read-only choice in the current dialog through errors. A new dialog starts with fresh values.
- Show file errors at the path input, associate the message with the field and return focus there. Clear this feedback when typing or choosing a different file. Keep other failures at form level.

## Document autosave

- If saving fails before navigation, name the document and keep the draft in the editor. Focus **Keep Editing**. Closing the dialog or pressing Escape has the same effect.
- Use **Retry** as the primary action and **Discard Changes** as the explicit destructive action. Disable all actions and closing while retrying.

## Linked charts in Documents

- Use the same chart selector for insertion and relinking. Label the primary action `Insert Chart` or `Relink chart` according to the operation.
- Explain that the document follows the latest published PNG across port changes. A deleted source requires relinking the image to another chart.
- Keep the absolute URL in the preview image source only. If the PNG is unavailable, show how to publish a new image or choose another chart. Opening the preview must never run the chart query.
- Before deleting a chart, deleting a query or clearing recent history, show the number of charts and distinct documents affected. List each affected document by filename and explain when its images will need relinking.
- Keep the destructive action disabled until the impact check succeeds and during submission. Show a neutral count when no documents are affected.

## Browse and Sheets

- Keep one Browse row per page in the Tab order. Up and Down move focus within the page, keeping the focused row visible below the sticky header. Enter opens the Row Editor and closing it returns focus to the row. Preserve cell navigation in Sheets.
- Set `aria-sort` only on the header for the current sort column. Use the order of the displayed rows until the new query finishes.
- Below 80rem, open **Tables** on demand over the grid. Keep the saved desktop panel settings separate for Browse and Sheets. In compact Browse, group table actions under **More** and let users hide the filter inputs while keeping the applied filter and **Clear filter** visible.
- Keep the view, exact table name and local connection ID in the URL. Exclude file paths, filters and row values. Ask before switching databases for a table link. If the table is missing, show the table list and explain which table could not be opened.
- Keep the table name, row count, active filter and sort order visible above the grid in both views. Use the applied filter returned by SQLite Hub, including the distinction between **contains** and **equals**.
- **Clear filter** keeps the sort order and starts at the first page. Leave unsaved cell edits intact.
- In Sheets, use a link icon for foreign keys. Show each referenced table and column in the tooltip and accessible label. Use a lock for column-wide restrictions and show both icons when both apply. Restrictions on individual values, such as BLOBs, belong on the cell.
- In the Browse export dialog, show the same selection and explain that Export and Duplicate include all matching rows across all pages.

## SQL Editor tabs

- Below the editor’s two-column breakpoint (80rem), open Query History on demand. **Back to Editor** and Escape return focus to the SQL draft and restore its selection. Clear a filled search or close a nested menu or detail drawer first on Escape. Keep the wide layout preference separate.
- Save SQL tabs in the browser per connection and database file path. Restore the SQL, titles, origins and active tab. Never restore results or run SQL automatically.
- **Open Table** uses an empty tab or creates a new one. Recover a legacy draft once on the first active database as **Recovered draft** with the origin **Check database**.
- If saving fails, remind users to copy their SQL before reloading or closing the page. Keep the warning visible when the editor is collapsed.

## SQL query export

- Keep the `Query modified` indicator with the result tabs so it stays visible when the editor is collapsed.
- Use two `standard-button panel-toggle-button` controls with `aria-pressed` for the export source. Describe the displayed row count, sort order and preview limits separately from the fresh read-only run on the active database.
- Default to displayed rows for any result set, including one with zero rows. Otherwise select the current SQL. All formats, including Duplicate, use the same selection.

## Table Designer drafts

- Keep drafts in memory per database and table until the tab reloads or closes. Refresh the table catalog when opening Table Designer. Restoring a draft never runs DDL.
- Ask before discarding a draft or replacing it with an import or duplicate. Focus **Keep Draft** and show how many imported rows would be lost, if any. **Discard Draft** leaves the database unchanged.

## Table duplicates

- Duplicate transfers typed SQLite values directly to the Table Designer. Preserve the difference between SQL NULL and empty text.
- Keep the source name and both row counts together in the designer feedback area so partial updates refresh them. Show zero target rows when Fill is off or no source columns remain mapped.
- Keep the existing file import controls and labels for CSV, TSV and JSON.

## Text2Struct output

- Show **Output out of date** above the last result as soon as the effective input or conversion options change. Keep the output visible, including its original SQLite target when available.
- Keep Copy and Export tied to that displayed result. Disable **Open in SQL Editor** during conversion and until the current settings have produced fresh SQLite SQL. Preserve focus during live edits.

## Database storage

- Load the journal mode and main file size independently of Overview. Show **Loading…** on first load, **Unknown** for unavailable measurements and **0 B** for an empty file.
- For WAL databases, show the main file, WAL file and logical size separately. Logical size is page count multiplied by page size, including free pages. **Refresh sizes** updates these measurements without running an integrity check.

## History elements

- Query history panels, such as SQL Editor and Charts history, are always placed on the right side.
- Subnavigation panels, such as tables, documents, structure objects, and table-designer tables, are always placed on the left side.
