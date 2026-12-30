# sqlite-hub ⚡️

![NPM Downloads](https://img.shields.io/npm/dy/sqlite-hub) [![Dependabot Updates](https://github.com/oliverjessner/sqlite-hub/actions/workflows/dependabot/dependabot-updates/badge.svg)](https://github.com/oliverjessner/sqlite-hub/actions/workflows/dependabot/dependabot-updates) [![CodeQL](https://github.com/oliverjessner/sqlite-hub/actions/workflows/github-code-scanning/codeql/badge.svg)](https://github.com/oliverjessner/sqlite-hub/actions/workflows/github-code-scanning/codeql) [![CI](https://github.com/oliverjessner/sqlite-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/oliverjessner/sqlite-hub/actions/workflows/ci.yml)

[![SQLite Hub database overview](./frontend/assets/mockups/overview_1.webp)](./frontend/assets/mockups/overview_1.webp)

A focused local-first app for browsing, editing, and querying SQLite databases.

> SQLite Hub is local-first. Your databases are processed locally and are not uploaded to a cloud service.

## Award Winning Software

SQLite Hub was named **Product of the Day** on both Fazier and PeerPush. And 2nd Best Product of the Month on Aura++

<p>
  <a href="https://fazier.com/launches/sqlite-hub" target="_blank" aria-label="Fazier badge" rel="noopener noreferrer"><img src="https://fazier.com/api/v1/public/badges/embed_image.svg?launch_id=9942&amp;badge_type=daily&amp;theme=dark" alt="Fazier badge" width="230" loading="lazy" decoding="async"></a>
  <a href="https://peerpush.com/p/sqlite-hub" target="_blank" aria-label="SQLite Hub on PeerPush" rel="noopener noreferrer"><img src="https://peerpush.com/p/sqlite-hub/badge.png" alt="SQLite Hub on PeerPush" width="230" loading="lazy" decoding="async"></a>

  <a href="https://auraplusplus.com/projects/sqlite-hub" target="_blank" title="Aura++ Top 2 Monthly Winner">
  <img src="https://auraplusplus.com/images/badges/2-month-dark.svg" alt="Aura++ Top 2 Monthly Winner" style="width: 195px; height: auto;" />
</a>
</p>

## Install

### Homebrew

```bash
brew tap oliverjessner/tap
brew install sqlite-hub
```

### NPM

```bash
npm install -g sqlite-hub
```

## Alternative port

```bash
sqlite-hub serve --port 4174
```

## Why SQLite Hub?

Many database tools are powerful, but feel oversized when all you want is to inspect a local SQLite file, edit a few rows, and run a query fast.

SQLite Hub keeps that workflow sharp:

- browse tables with filters and row editing or switch to a spreadsheet-like Sheets view
- open existing databases or create new SQLite files with a native save dialog
- manage recent connections with labels, color-coded initials, tag filters and read-only mode
- discover installed SQLite databases in standard macOS, Windows, and Linux application-data locations
- inspect database health, storage metrics, and schema connectivity from one overview
- filter, sort, page through, and export table data
- inspect schema, structure, and relationships
- recognize virtual and shadow tables with visual badges and Structure graph links
- analyze individual tables with a deterministic local advisor
- generate TypeScript, Rust, Kotlin, Swift, or Go types from table schemas
- edit records in place with typed value previews and an SQL diff preview before saving
- export tables and query results as CSV, TSV, Markdown, JSON, Parquet, or duplicate them as a table
- copy result columns with formatting, headers, first-10 previews, TXT export, and Markdown todo export
- keep database-scoped Markdown documents with previews, autosave, imports, exports, and saved-query inserts
- switch between recent databases with sidebar quick picks
- create verified local backups of the active database and get safety prompts before risky operations
- run and format SQL in a syntax-highlighted editor with history, messages, and performance metrics
- keep large interactive query results bounded while full exports remain available
- turn query-history results into local charts
- create and edit tables with a live SQL preview
- stay local and move fast

## Features

### Structure view

[![SQLite Hub relationship graph](./frontend/assets/mockups/structure_1.webp)](./frontend/assets/mockups/structure_1.webp)

Inspect tables, views, indexes, triggers, columns, declared types, primary keys, nullability, foreign keys, and DDL without losing pace. The searchable object list and relationship graph support fit, relayout, selection clearing, direct navigation to table data, and a hideable inspector/sidebar. Virtual tables and SQLite shadow tables are visually marked; shadow tables are grouped separately and connected to their owning virtual table in the graph. Clicking a relationship edge opens a join preview with the mapped columns and a copyable SQL `JOIN` snippet.

### Generate Types

<p>
  <a href="./frontend/assets/mockups/structure_2_generate_types_modal.webp"><img src="./frontend/assets/mockups/structure_2_generate_types_modal.webp" alt="SQLite Hub generate types for selected table" width="49%"></a>
  <a href="./frontend/assets/mockups/structure_3_generate_types_modal.webp"><img src="./frontend/assets/mockups/structure_3_generate_types_modal.webp" alt="SQLite Hub generate types for all tables" width="49%"></a>
</p>

Generate application types directly from the Structure toolbar for the selected table or for every table in the database. The `Generate Types` dropdown lets you choose `Selected table` or `All tables`; the preview modal supports TypeScript, Rust, Kotlin, Swift, and Go. When all tables are selected, SQLite Hub creates one generated file per table.

Type generation uses SQLite's declared column types plus schema constraints such as primary keys, foreign keys, `NOT NULL`, generated columns, defaults, and simple `CHECK (... IN (...))` value sets.

The same generator is available through the [CLI](./docs/CLI.md) and [local API](./docs/API.md) for automation.

### Table Advisor

Opening a table shows schema findings for keys, indexes, defaults and naming. **Refresh schema** updates these findings without scanning the rows.

Choose **Analyze data** to profile committed rows in a separate read-only process. Progress counts completed columns. **Cancel** or leaving the view stops the analysis. SQLite Hub runs one table profile at a time and keeps the SQL Editor available. It remembers the time and scope of the last completed run for each table in the current database schema. Refreshing the page returns to schema findings.

For a quick look, select **Sample the first 1,000 rows** before starting. Each column uses the same rows in rowid order or, for `WITHOUT ROWID` tables, primary key order. The sample can miss issues elsewhere. It produces no score, data-based SQL fixes or recommendations to enforce uniqueness or require values.

A full analysis calculates the **Table health score**. It starts at 100 and drops by 20 points for each critical issue, 8 for each warning and 2 for each informational finding, down to a minimum of 0.

**Issue severity** describes the finding. **Change risk** describes the proposed change. For example, a nullable column with no missing values is an informational finding. Enforcing `NOT NULL` can still be risky because applications may need to store `NULL` in the future. The advisor shows evidence for each finding and suggests SQL where a direct fix is useful.

The advisor can flag likely-unique values without a UNIQUE index, enum-like values that could use a `CHECK` constraint, mostly-null columns and empty strings mixed with nullable text.

### Tables: Browse and Sheets

[![SQLite Hub data browser](./frontend/assets/mockups/browse_1.webp)](./frontend/assets/mockups/browse_1.webp)

Selecting a table in **Browse** or **Sheets** updates the address so you can reload or bookmark that table. The link includes the view, table name and local connection ID. File paths and filters stay out of the link. If another database is active, choose **Switch Database** to open the linked table. Older `#/data/…` bookmarks still work with the active database.

Browse is the focused database view for scanning rows, filtering and sorting columns, opening the row editor, moving through pages, and exporting full tables as CSV, TSV, Markdown, JSON, or Parquet. Virtual and shadow tables are tagged in the table list, and shadow tables open read-only.

Sheets provides a spreadsheet-like view at `#/sheets`. It keeps column headers and row numbers visible and lets you edit writable cells directly. Locks indicate editing restrictions and links mark foreign keys. Each column has a settings menu for sorting, inserting a column to either side, renaming and deleting. Drag column borders to resize them. Widths are saved per database and table.

Choose **Add row** in the Sheets header to insert a row using SQLite defaults without scrolling to the end. **Show new row** opens the latest addition in the Row Editor, even if it falls outside the current filter. The header explains known restrictions such as a required column without a default. SQLite checks constraints and triggers when you insert the row.

For more than 100 matching rows, drag the scrollbar to jump directly to a distant row. Sheets renders the visible rows with a small buffer and caches up to five pages of 100 rows. It reloads older pages on demand and keeps the active cell and its draft even when you scroll away. Browser Find searches only the rows currently on the page. Use a Browse filter to search the entire table before opening Sheets.

Browse, Sheets and SQL results show badges for SQL `NULL` and empty strings (`EMPTY STRING`). The text `NULL` and the number `0` appear as plain values. In an editable, nullable column, choose **Set NULL** in Sheets (or press **Alt+Enter**) to save SQL `NULL` immediately. In the Row Editor, check **Set NULL** and review the change before applying it. Uncheck it to enter a value or save empty text.

Use `Generate` in Browse to create local synthetic test rows from the current table schema. The generator respects required columns, foreign keys, simple `CHECK` constraints, and shows a preview before insertion.

[![SQLite Hub synthetic data generator](./frontend/assets/mockups/browse_3_generate_data_modal.webp)](./frontend/assets/mockups/browse_3_generate_data_modal.webp)

Browse also supports duplicating exports as a new table, searchable and hideable table navigation, page sizes up to 250 rows, and advanced filters with column/operator/value controls. Text filters support case-insensitive `contains`, `not contains`, and exact `equals` matching. Browse and Sheets remember hidden table navigation independently.

Browse waits 200 ms after you stop typing. Press **Enter** to search immediately or clear the value to restore all rows. Changing the filter or leaving the page cancels the previous search. Results and totals come from the same read-only snapshot. You can use **Next** while Browse is still counting matches.

Wide tables keep their horizontal scroll position when sorting causes the grid to re-render. Cells use compact previews for long values, BLOBs, and detected file paths, while exports retain complete BLOB content.

[![SQLite Hub data export modal](./frontend/assets/mockups/browse_4_data_export_modal.webp)](./frontend/assets/mockups/browse_4_data_export_modal.webp)

### Row editing

[![SQLite Hub row editor](./frontend/assets/mockups/browse_2_roweditor.webp)](./frontend/assets/mockups/browse_2_roweditor.webp)

Open one record, edit it in place, preview the generated SQL and changed values, then commit or delete the row with confirmation. SQLite Hub only enables row edits when it can target a stable primary-key or rowid identity safely.

The Row Editor adds contextual previews without changing the stored raw value:

- visible `NULL`, `EMPTY STRING`, and `VALUE` states, with untouched `NULL` values preserved on save
- formatted JSON object and array previews with indentation and line breaks
- full-row JSON preview with copy and `.json` export actions
- clickable HTTP/HTTPS URL detection
- file-path detection with filename, directory, extension, and path type
- timestamp interpretation for plausible numeric, ISO, and SQLite datetime values while protecting key columns
- character counts for non-empty text values
- select controls for simple string `CHECK (... IN (...))` constraints

### SQL editor

[![SQLite Hub SQL editor with Performance details open](./frontend/assets/mockups/sql_editor_1.webp)](./frontend/assets/mockups/sql_editor_1.webp)

Write queries in a syntax-highlighted editor, execute them with the Run button or `Shift + Enter`, format SQL with the editor Format button, inspect results in the same workflow, and export result sets as CSV, TSV, Markdown, JSON, Parquet, or duplicate them as a table.

Query drafts survive reloads, query history can be searched and saved, and direct single-table `SELECT` results can be edited or deleted from the result grid when a stable row identity is available.

Use **+** beside the SQL tabs or **Editor → New tab** to start a blank query. The cursor moves to the new tab and your other drafts stay open. SQLite Hub saves the tabs and your selection separately for each database.

Use **×** to close a SQL tab. Closing the last tab leaves an empty editor. **Editor → Reopen closed tab** restores the last nonempty draft you closed. This option is available until you reload the page or switch databases.

For results over 100 rows, the grid renders a window of rows as you scroll. Use ↑, ↓, Home and End to move between rows. Enter opens an editable row and Escape returns to it. Sorting, column actions and **Export displayed rows** use the entire loaded result. The browser’s Find command can only search rows currently in the page.

You can navigate to another view while a query runs. Leaving the editor does not cancel the query. The server runs SQL, chart queries, and exports in submission order on a background worker. The editor keeps its transaction and temporary tables across runs until you switch or close the database. The data browser uses a separate connection and sees committed changes.

While **Transaction open** is visible, use **COMMIT** to save changes or **ROLLBACK** to discard them. Both actions keep the SQL draft. Switching databases asks you to commit, roll back, or cancel the switch and keep working. If the commit fails, SQLite Hub stays on the current database.

**Query modified** means the SQL draft differs from the query that produced the grid. Choose the source before choosing an export format or duplicating the result as a table.

- **Export displayed rows** is selected when a result is available. It keeps the grid order, the 5,000-row preview limit and any BLOB previews, even if the draft or database has changed. CSV, TSV, Markdown and JSON are generated in the browser. For Parquet, only the displayed columns and values go to the local server, subject to the 10 MiB JSON request limit.
- **Run and export all** runs the current read-only SQL again on the active database. It exports the complete result, including full BLOBs, in query order. It can pick up later changes and is selected by default if there is no grid result.

Displayed rows may contain uncommitted changes. **Run and export all** and Browse exports use the editor connection and can also include uncommitted changes, even when Browse displays only committed rows. Both export dialogs warn you while a transaction is open. Rolling back later cannot remove changes from a downloaded file.

[![SQLite Hub query export](./frontend/assets/mockups/sql_editor_3_query_export_modal.webp)](./frontend/assets/mockups/sql_editor_3_query_export_modal.webp)

Result column menus include copy actions for a full column, a column with header, or the first 10 values. The same modal can preview the output, copy it, export it as TXT, or turn a column into Markdown todo items.

**Results** shows the last result set and its row count. **Messages** shows the executed SQL, statement updates, truncation warnings and errors. The editor remembers your tab across successful runs. Failed queries open **Messages**.

Open **Performance details** using the speedometer beside the tabs. The panel shows execution time, statement count, rows returned, rows affected and result size for the latest successful run. Opening the panel uses the response already in the editor. Press `Escape` to close it. [See the narrow-screen layout](./docs/images/sql-editor-performance-mobile.webp).

For a batch, **Rows Returned** adds up the rows returned by all statements, subject to the preview limit for each result set. **Rows Affected** uses the change count reported by the backend. **Result Size** measures the serialized result payload in bytes. Execution time also appears in the status bar.

Potentially destructive statements are tracked in query history.

### Transactions and rollback

- The SQL editor, CLI and HTTP API group ordinary writes in a single submission into one transaction. If a statement or the final commit fails, SQLite Hub rolls back the group, including schema changes and trigger effects.
- Explicit transaction commands define your own boundaries. Earlier commits stand. If a run opens a transaction and then fails, SQLite Hub rolls it back. Within an existing editor transaction, ordinary writes use a savepoint so a failed run preserves earlier work. SQLite's own `OR ROLLBACK` conflict policy can end the entire transaction.
- Only the editor keeps a connection across runs. Close explicit transactions and savepoints within the same CLI command or external API call. An unfinished transaction is rolled back and reported as `SQL_TRANSACTION_OPEN`.
- Charts and query exports require read-only results. Use the editor to run writes with `RETURNING`.
- Run connection settings and maintenance commands such as `VACUUM` separately. File operations and connection settings generally cannot be rolled back with table changes.
- SQL file imports treat the entire dump as one operation. Even completed `BEGIN` and `COMMIT` blocks within the file roll back if a later statement fails. The dump must close its own savepoints. If it temporarily disables foreign key enforcement, SQLite Hub checks for new violations before committing.
- Query history lives in a separate database. A history warning after successful SQL execution means the SQL already ran. Retrying a write could duplicate it.

### Error diagnostics

On failure, HTTP clients can use `error.code` for branching and `error.message` for display. The optional `error.sqliteCode` identifies the SQLite driver error. The `error.diagnostics` object includes the category, HTTP status, retry guidance and a hint when available. Use its `requestId` (also in `X-Request-Id`) to correlate an error with server diagnostics.

The editor shows which statement failed when SQLite can identify it. For example, `statementIndex: 2` and `statementCount: 3` indicate the second statement in a three-statement batch. Check for earlier explicit commits before retrying a write. CLI commands with JSON output report failures on stderr. MCP tool errors preserve the JSON-RPC error code and include diagnostics in the error data.

### Query history

[![SQLite Hub query history details](./frontend/assets/mockups/sql_editor_2_query_detail.webp)](./frontend/assets/mockups/sql_editor_2_query_detail.webp)

SQLite Hub stores query history per database. You can browse recent and saved tabs, search SQL, titles, and notes, assign titles and notes, mark useful queries as saved, delete history entries, load older entries, re-run previous queries, reopen them in the editor, and execute saved queries from the CLI.

### Logs

Logs combines SQL runs and access events for the active database. Server-wide MCP errors also appear here. The first page shows up to 80 entries. **Load More** keeps the original time window and excludes later arrivals so that new entries do not shift page boundaries. Select **Apply** to include the latest activity.

### Documents

[![SQLite Hub Markdown documents](./frontend/assets/mockups/documents_1.webp)](./frontend/assets/mockups/documents_1.webp)

Documents are local Markdown notes scoped to the active database. SQLite Hub creates a document folder per database. You can import `.md` files, export the current document as Markdown.

The first nonempty preview loads the Markdown parser from the local SQLite Hub server. If loading fails, a basic preview stays available. Choose **Retry** to restore full formatting without leaving the editor.

The preview supports regular Markdown, ordered and unordered lists, tables, code blocks, links, and clickable task-list checkboxes. Documents can also pull context from saved SQL Editor queries:

- Insert Table opens a saved-query picker and inserts that query's result using the same Markdown table export logic as the SQL Editor.
- **Insert Chart** adds a linked chart. The document shows the latest PNG published by Charts. Opening the document does not run SQL. The Markdown stores a path such as `![Revenue](/conn_example/chart/42.png)` that works across SQLite Hub port changes. The preview also recognizes older SQLite Hub loopback URLs without rewriting your notes.
- Insert Note opens saved queries that have notes and inserts the selected note directly into the document.
- Markdown Todo column exports from query results can create a new document without embedding the original SQL query.

If an image is unavailable, open the source in Charts to publish it again. If the chart was deleted, use **Relink chart** in the preview to replace that image with another chart from the active database. Keep the image on its own line for this action. Markdown exports contain the link and require access to the original SQLite Hub publication.

Documents also support Magic Snippets from the Insert menu:

- Insert Time Metadata adds `created at` and `last modified` lines for the document.
- Insert Database Info adds current database size, estimated pages, table count, and journal mode.

Magic Snippets are managed blocks. When a document is opened, SQLite Hub refreshes existing Time Metadata and Database Info snippets with the latest document/database values.

<p>
  <a href="./frontend/assets/mockups/documents_3_document_insert_table_modal.webp"><img src="./frontend/assets/mockups/documents_3_document_insert_table_modal.webp" alt="SQLite Hub insert saved query table into a document" width="49%"></a>
  <a href="./frontend/assets/mockups/documents_5_document_insert_note_modal.webp"><img src="./frontend/assets/mockups/documents_5_document_insert_note_modal.webp" alt="SQLite Hub insert saved query note into a document" width="49%"></a>
</p>

### Charts

[![SQLite Hub charts](./frontend/assets/mockups/charts_1.webp)](./frontend/assets/mockups/charts_1.webp)

Each card shows the source query and when it last ran for that chart. If the query returns more than 5,000 rows, the chart uses only the first 5,000. A yellow **Partial data** notice appears on the card and in both downloaded and published PNGs. Refine or aggregate the query to chart the full dataset.

Linked charts in Documents show the latest published image. To update an older image, open the chart in Charts and let it render again.

Create bar, line, pie/donut, and scatter charts from chartable `SELECT` query-history entries. Charts can be saved per query, edited, deleted, resized, reopened later, rendered from live query results, and exported as PNG. Every rendered chart is also published automatically to `/<databaseId>/chart/<chartId>.png`; the backing file is stored in `public/<databaseId>/charts/<chartId>.png` inside SQLite Hub's persistent application-state directory. Chart configuration supports compatible column selection, sorting, labels, legends, line smoothing, scatter series, and optional scatter point sizing.

<p>
  <a href="./frontend/assets/mockups/charts_2_query_detail.webp"><img src="./frontend/assets/mockups/charts_2_query_detail.webp" alt="SQLite Hub chart query detail drawer" width="49%"></a>
  <a href="./frontend/assets/mockups/charts_3_create_query_chart_modal.webp"><img src="./frontend/assets/mockups/charts_3_create_query_chart_modal.webp" alt="SQLite Hub create chart modal" width="49%"></a>
</p>

<p>
  <a href="./frontend/assets/mockups/charts_4_edit_query_chart_modal.webp"><img src="./frontend/assets/mockups/charts_4_edit_query_chart_modal.webp" alt="SQLite Hub edit chart modal" width="49%"></a>
  <a href="./frontend/assets/mockups/charts_5_delete_query_chart_modal.webp"><img src="./frontend/assets/mockups/charts_5_delete_query_chart_modal.webp" alt="SQLite Hub delete chart modal" width="49%"></a>
</p>

[![SQLite Hub chart column copy modal](./frontend/assets/mockups/charts_6_copy_column_modal.webp)](./frontend/assets/mockups/charts_6_copy_column_modal.webp)

### Table Designer

[![SQLite Hub Table Designer](./frontend/assets/mockups/table_designer_1.webp)](./frontend/assets/mockups/table_designer_1.webp)

Create and edit SQLite tables from the UI. The Table Designer includes a searchable table list, validation and migration warnings, and controls for column names, SQLite types, `NOT NULL`, `UNIQUE`, primary keys, SQL defaults, foreign-key tables/columns, and check constraints. Existing composite unique constraints are surfaced as schema metadata.

**Duplicate as table** opens a draft from the chosen SQL editor result or the filtered, sorted Browse export. It preserves SQLite values and their order, including `NULL`, empty strings, whitespace and numeric-looking text. Mixed columns use BLOB affinity so SQLite can store different types in the same column. The draft copies values and column names. It does not recreate source indexes, keys or constraints.

Compare the source and target row counts before saving. Turn off **Fill** to create an empty table. If a displayed BLOB is incomplete, choose **Run and export all** for a fresh read of the full value. The original data stays untouched. Saving a draft is subject to the 10 MiB JSON request limit.

CSV, TSV, and JSON file imports use separate type inference and can also fill a new table. Every change produces a copyable live SQL preview that can be hidden or shown before the schema operation is applied.

### Media Tagging

[![SQLite Hub Media Tagging setup](./frontend/assets/mockups/media_tagging_setup_1.webp)](./frontend/assets/mockups/media_tagging_setup_1.webp)

Start with **Media Source**. Select a table with paths to images, videos or audio files inside the database folder. Choose the path column and the flag that records whether each row has been tagged. The setup checklist shows any remaining steps. Expand **Technical details** for validation messages.

Review the SQL before creating the tag and join tables. The default join table links `media_assets(id)` to `media_tags(id)`. Both IDs must be unique. For another source or key, adapt the preview in the SQL Editor. You can customize the two queue queries, reset them to their defaults and save the configuration for this database.

<p>
  <a href="./frontend/assets/mockups/media_tagging_setup_2_create_media_tagging_tag_table_modal.webp"><img src="./frontend/assets/mockups/media_tagging_setup_2_create_media_tagging_tag_table_modal.webp" alt="SQLite Hub create media tagging tag table modal" width="49%"></a>
  <a href="./frontend/assets/mockups/media_tagging_setup_3_create_media_tagging_mapping_table_modal.webp"><img src="./frontend/assets/mockups/media_tagging_setup_3_create_media_tagging_mapping_table_modal.webp" alt="SQLite Hub create media tagging mapping table modal" width="49%"></a>
</p>

The queue supports tag search, tag creation/removal, parent tags, copying tags from the previous item, applying selected tags, skipping items, resetting skipped items, rotating visual media, hiding/showing media details, and opening the current row in Data or Structure. `Shift + Enter` applies the selected tags and advances to the next item.

[![SQLite Hub tagging queue](./frontend/assets/mockups/media_tagging_queue_1.webp)](./frontend/assets/mockups/media_tagging_queue_1.webp)

### Settings

[![SQLite Hub settings](./frontend/assets/mockups/settings_1.webp)](./frontend/assets/mockups/settings_1.webp)

The Settings view reports the installed SQLite Hub version and the actual SQLite runtime version used to execute queries.

### Backup Manager

<p>
  <a href="./frontend/assets/mockups/backups_1.webp"><img src="./frontend/assets/mockups/backups_1.webp" alt="SQLite Hub backups" width="49%"></a>
  <a href="./frontend/assets/mockups/backups_2_compare_drawer.webp"><img src="./frontend/assets/mockups/backups_2_compare_drawer.webp" alt="SQLite Hub backup compare drawer" width="49%"></a>
</p>

Create verified local backups of the active SQLite database, compare backup contents with the current database, review backup metadata, edit backup notes, download backup files, restore verified backups, and delete managed backups from the Backups view. SQLite Hub stores backup files under its local app-state backup directory by connection id and keeps a `manifest.json` beside each database's backup files. Each backup is created through SQLite's backup API, hashed with SHA-256, and verified with `PRAGMA quick_check` before it is marked as verified.

**Compare with current** reads a consistent snapshot of the committed database in a separate read-only process. For tables with a shared primary key or a non-null unique key, it compares rows in key order and keeps up to 25 examples per change type and table by default. The totals cover the entire table. Tables without an unambiguous key are marked as skipped. You can follow the table and row counters, choose **Cancel**, or press Escape to stop the comparison.

SQLite Hub also proposes a safety backup before operations that can be hard to undo:

- SQL Editor execution when the statement set contains `DROP TABLE`, `ALTER TABLE`, `CREATE TABLE`, `CREATE INDEX`, `CREATE VIEW`, `CREATE TRIGGER`, `DROP INDEX`, `DROP VIEW`, `DROP TRIGGER`, `REINDEX`, or `VACUUM`.
- SQL Editor execution with multiple schema-affecting statements in one run; this is treated as a migration and suggests a `Before migration` backup.
- SQL import into the currently active database when the dump is larger than 5 MB or contains more than 1,000 parsed SQL statements.
- Restore from a managed backup, because the current active database file will be replaced.

The safety dialog shows the age and creation date of the most recent verified backup still available for the active database. Rechecking an older backup does not reset its age. The dialog distinguishes a missing backup from a failed lookup.

Before a restore, **Preview changes** compares the current committed database with the selected backup. Rows listed as removed would be lost on restore. The preview excludes skipped tables from row counts, but restoring replaces those tables too. **Back to restore** or Escape returns to the safety dialog without changing the database. You can then create a safety backup and continue, continue without creating one, or cancel.

If a saved connection now points to a different file, the dialog shows both paths. Switching databases while the dialog is open invalidates the restore request. Closing the dialog while a safety backup is being created lets that backup finish and cancels the follow-up action.

<p>
  <a href="./frontend/assets/mockups/backups_3_create_backup_modal.webp"><img src="./frontend/assets/mockups/backups_3_create_backup_modal.webp" alt="SQLite Hub create backup modal" width="49%"></a>
  <a href="./frontend/assets/mockups/backups_4_edit_backup_modal.webp"><img src="./frontend/assets/mockups/backups_4_edit_backup_modal.webp" alt="SQLite Hub edit backup modal" width="49%"></a>
</p>

<p>
  <a href="./frontend/assets/mockups/backups_5_restore_backup_modal.webp"><img src="./frontend/assets/mockups/backups_5_restore_backup_modal.webp" alt="SQLite Hub restore backup modal" width="49%"></a>
  <a href="./frontend/assets/mockups/backups_6_delete_backup_modal.webp"><img src="./frontend/assets/mockups/backups_6_delete_backup_modal.webp" alt="SQLite Hub delete backup modal" width="49%"></a>
</p>

### Overview

The database overview combines operational and schema information for the active database:

- file size, page count, table/view counts, index/trigger counts, journal mode, and foreign-key status
- largest tables by row count and estimated size
- database path, modification time, SQLite version, page size, freelist count, and encoding
- schema-map statistics for foreign-key links, connected clusters, and isolated tables
- the last manual integrity check, access mode, user version, and schema version
- shortcuts to the SQL Editor, Structure view, and the database location in Finder

File information and object counts appear first. Table statistics and the schema map load in the background. Document Magic Snippets that need database metadata skip these scans.

Select **Run integrity check** to run SQLite's full `integrity_check` on a separate read-only connection. The check sees committed data and may take time on large files. **Not checked** means there is no recorded result for this file. SQLite Hub stores the last completed result and timestamp in its local app state. Run the check again after changes to verify the latest data.

If a backup restore reports that Browse, Overview, Table Advisor or a backup comparison is still reading the database, retry when the reader finishes.

### Connections

[![SQLite Hub connections](./frontend/assets/mockups/connections_1.webp)](./frontend/assets/mockups/connections_1.webp)

Recent connections show file size, modification time, last-opened time and access mode. Select **Edit** to change the path, label, tags or read-only setting. Search by label or path and filter by tag. Removing a connection leaves the database file in place.

SQLite Hub shows up to two initials from the label or filename. For example, `customer_data.sqlite3` becomes **CD** and `Analytics.db` becomes **AN**. The connection ID determines the color, so renaming a connection changes its initials and keeps its color. The same initials appear on the start page, in the sidebar and in Quick Picks.

[![Edit a saved connection with automatic initials, a label and tags](./frontend/assets/mockups/connections_5_edit_connection_modal.webp)](./frontend/assets/mockups/connections_5_edit_connection_modal.webp)

<p>
  <a href="./frontend/assets/mockups/connections_2_create_connection_modal.webp"><img src="./frontend/assets/mockups/connections_2_create_connection_modal.webp" alt="SQLite Hub create connection modal" width="49%"></a>
  <a href="./frontend/assets/mockups/connections_4_open_connection_modal.webp"><img src="./frontend/assets/mockups/connections_4_open_connection_modal.webp" alt="SQLite Hub open connection modal" width="49%"></a>
</p>

### Discover and SQLite Wrapped

Choose **Find Installed Databases** on the start page, then **Start scan**. You can also use **Workspace → Discover** or **Connections**. No active database is required. The default scan covers common app folders on macOS, Windows and Linux. Change the locations to narrow or extend the search.

SQLite Hub checks file headers locally. Each matching main-file path counts once, including extensionless files and already connected databases. Symlinks and SQLite sidecars are excluded. Review private matches, preview a schema on request and confirm a selection to add read-only connections. Filtering and importing leave the totals unchanged.

**SQLite Wrapped** shows the count, total size, largest file, extensionless files and an app estimate when identifiable. It flags limited coverage. Copy the completed summary as text or save a locally generated PNG without paths, names or contents.

![SQLite Wrapped PNG exported from synthetic data](./docs/images/sqlite-wrapped.png)

Run `npx sqlite-hub wrapped --json` or `npx sqlite-hub scan` without starting the GUI. An MCP client can call `get_sqlite_wrapped({})` for the default folders and may pass the numbers to its AI provider. See the [Discovery guide](./docs/find-installed-databases.md), [CLI options](./docs/CLI.md#sqlite-wrapped) and [agent example](./docs/MCP.md#sqlite-wrapped).

### Local-first

Built around local SQLite files, not hosted dashboards or team complexity. The server binds explicitly to the IPv4 loopback interface, and API middleware rejects foreign hosts and cross-origin mutations while still allowing same-origin browser and local CLI requests.

## CLI

SQLite Hub ships with a built-in CLI for starting the app, inspecting imported
databases, executing raw or saved SQL, exporting query results, exporting single
rows as JSON, generating schema types, and working with Markdown documents. See the
[CLI documentation](./docs/CLI.md) for resources, actions, options, and examples.

## API

SQLite Hub also provides a local JSON API for app info, database metadata, tables, saved queries, exports, documents, and schema type generation. `/api/v1/info` returns the same app/version status as `sqlite-hub info`; database data is protected by database-specific API tokens created in Settings. See the [API documentation](./docs/API.md) for authentication, endpoints, and examples.

## MCP

SQLite Hub includes a local MCP server for agents such as Codex. Clients launch it directly with `sqlite-hub mcp` over STDIO. No HTTP server, port, or tunnel is required. It exposes the shared API/CLI service layer as guarded tools for adding or creating database connections, schema inspection, Table Advisor analysis, read-only queries, inserting JSON rows, updating rows by primary key, query-plan explanation, backups, type generation, documents, and chart creation. MCP can insert new rows and update selected existing rows, while deleting rows and dropping tables remain blocked. See the [MCP documentation](./docs/MCP.md) for setup, tool names, and security boundaries.

## Running the tests

Use Node.js 26 and run `npm ci` and `npm run build` in the checkout. CI runs all the suites below on pull requests and pushes to `main`.

- `npm test` runs the Node suite, including app-state migrations. Use `npm run test:migrations` to run just the upgrade scenarios.
- `npm run test:browser` exercises the app in headless Chromium against a temporary database. Install the browser once with `npx playwright install --only-shell chromium`. On Linux, add `--with-deps` if system libraries are missing.
- `npm run test:install` builds an npm tarball and installs it into a temporary prefix with its own cache. The test needs npm registry access and leaves the global SQLite Hub installation untouched.

## Changelog

[Changelog](./docs/changelog.md)
