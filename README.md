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

## Start SQLite Hub

Run `sqlite-hub serve --open` to open **Connections** at `http://127.0.0.1:4173` in your default browser. Running `sqlite-hub` alone starts the server without opening a browser.

### Alternative port

```bash
sqlite-hub serve --port 4174
```

## Why SQLite Hub?

Many database tools are powerful, but feel oversized when all you want is to inspect a local SQLite file, edit a few rows, and run a query fast.

- open existing databases or create new SQLite files with a native save dialog
- manage recent connections with labels, color-coded database icons, tag filters and read-only mode
- find SQLite files in app folders or directories you choose and share aggregate results with SQLite Wrapped
- filter, sort and page through rows in Browse or edit cells directly in Sheets
- inspect database health, storage metrics, and schema connectivity from one overview
- inspect schema, structure, and relationships
- recognize virtual and shadow tables with visual badges and Structure graph links
- analyze individual tables with a deterministic local advisor
- generate TypeScript, Rust, Kotlin, Swift, or Go types from table schemas
- edit records in place with typed value previews and an SQL diff preview before saving
- export tables and query results as CSV, TSV, Markdown, JSON, Parquet, or duplicate them as a table
- copy result columns with formatting, headers, first-10 previews, TXT export, and Markdown todo export
- switch between recent databases with sidebar quick picks
- create verified local backups of the active database and get safety prompts before risky operations
- run and format SQL in a syntax-highlighted editor with history, messages, and performance metrics
- keep large interactive query results bounded while full exports remain available
- turn query-history results into local charts
- create and edit tables with a live SQL preview

## Features

### Structure view

[![SQLite Hub relationship graph](./frontend/assets/mockups/structure_1.webp)](./frontend/assets/mockups/structure_1.webp)

Inspect tables, views, indexes, triggers, columns, declared types, primary keys, nullability, foreign keys, and DDL without losing pace. The searchable object list and relationship graph support fit, relayout, selection clearing, direct navigation to table data, and a hideable inspector/sidebar. Virtual tables and SQLite shadow tables are visually marked; shadow tables are grouped separately and connected to their owning virtual table in the graph.

The table inspector shows outgoing foreign keys under **References** and incoming ones under **Referenced by**. Each foreign key draws one arrow, even if it spans several columns. Select an arrow to see all column pairs, with the source in turquoise and the target in yellow, and copy the SQL `JOIN` from the inspector.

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

Sheets provides a spreadsheet-like view at `#/sheets`. It keeps column headers and row numbers visible and lets you edit writable cells directly. Locks indicate editing restrictions and links mark foreign keys. Focus a cell to see its position and any editing restriction below the grid. Each column has a settings menu for sorting, inserting a column to either side, renaming and deleting.

Sheets sizes each column from its heading and up to 32 loaded rows. Drag a column border to override its width. Sheets remembers manual widths per database and table in the current browser.

Choose **Add row** in the Sheets header to insert a row using SQLite defaults without scrolling to the end. **Show new row** opens the latest addition in the Row Editor, even if it falls outside the current filter. **Add row** is disabled when a required column has no usable default. SQLite checks constraints and triggers when you insert the row.

For more than 100 matching rows, drag the scrollbar to jump directly to a distant row. Sheets renders the visible rows with a small buffer and caches up to five pages of 100 rows. It reloads older pages on demand and keeps the active cell and its draft even when you scroll away. Browser Find searches only the rows currently on the page. Use a Browse filter to search the entire table before opening Sheets.

Browse, Sheets and SQL results show badges for SQL `NULL` and empty strings (`EMPTY STRING`). The text `NULL` and the number `0` appear as plain values. In an editable, nullable column, choose **Set NULL** in Sheets (or press **Alt+Enter**) to save SQL `NULL` immediately. In the Row Editor, check **Set NULL** and review the change before applying it. Uncheck it to enter a value or save empty text.

Use `Generate` in Browse to create local synthetic test rows from the current table schema. The generator respects required columns, foreign keys, simple `CHECK` constraints, and shows a preview before insertion.

[![SQLite Hub synthetic data generator](./frontend/assets/mockups/browse_3_generate_data_modal.webp)](./frontend/assets/mockups/browse_3_generate_data_modal.webp)

In Browse, choose **Export**, select a format and edit the file name. The extension follows the format. The export button shows the row count when available. **Duplicate table…** opens a separate draft in Table Designer. Both actions include all matching rows across all pages in the current sort order. On narrow screens, find both actions under **More**.

Browse also supports searchable and hideable table navigation, page sizes up to 250 rows, and advanced filters with column/operator/value controls. Text filters support case-insensitive `contains`, `not contains`, and exact `equals` matching. Browse and Sheets remember hidden table navigation independently.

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

Write queries in a syntax-highlighted editor. Use **Editor → Format** to format SQL and **Execute** or `Shift + Enter` to run it. Export result sets as CSV, TSV, Markdown, JSON or Parquet, or duplicate them as a table.

Opening a named query from History shows its title in the tab. Before the first run, a single status line leaves room for SQL. Once results or an error appear, drag the divider or focus it and press ↑ or ↓ to resize the panes.

Query drafts survive reloads, query history can be searched and saved, and direct single-table `SELECT` results can be edited or deleted from the result grid when a stable row identity is available.

Use **+** beside the SQL tabs or **Editor → New tab** to start a blank query. The cursor moves to the new tab and your other drafts stay open. SQLite Hub saves the tabs and your selection separately for each database.

Use **×** to close a SQL tab. Closing the last tab leaves an empty editor. **Editor → Reopen closed tab** restores the last nonempty draft you closed. This option is available until you reload the page or switch databases.

For results over 100 rows, the grid renders a window of rows as you scroll. Use ↑, ↓, Home and End to move between rows. Enter opens an editable row and Escape returns to it. Sorting, column actions and exports from **Displayed rows** use the entire loaded result. The browser’s Find command can only search rows currently in the page.

You can navigate to another view while a query runs. Leaving the editor does not cancel the query. The server runs SQL, chart queries, and exports in submission order on a background worker. The editor keeps its transaction and temporary tables across runs until you switch or close the database. The data browser uses a separate connection and sees committed changes.

While **Transaction open** is visible, use **COMMIT** to save changes or **ROLLBACK** to discard them. Both actions keep the SQL draft. Switching databases asks you to commit, roll back, or cancel the switch and keep working. If the commit fails, SQLite Hub stays on the current database.

In **Export**, choose a source, format and file name. Changing the format updates the file extension and shows sample data or an example schema for Parquet. The example uses no query data and runs no SQL. **Query modified** means the SQL draft differs from the query that produced the grid.

- **Displayed rows** is selected whenever a result set is available, even with zero rows. The export button shows the row count. Exporting keeps the grid order, the 5,000-row preview limit and any BLOB previews without running SQL again. CSV, TSV, Markdown and JSON are generated in the browser. For Parquet, only the displayed columns and values go to the local server, subject to the 10 MiB JSON request limit.
- **Run full query** is selected when there is no grid result. Confirm with **Run query & export CSV** or the corresponding button for your format. SQLite Hub runs the current SQL in read-only mode on the active database and exports all results, including full BLOBs, in query order. This can pick up later changes.

Displayed rows may contain uncommitted changes. **Run full query** and Browse exports use the editor connection and can also include uncommitted changes, even when Browse displays only committed rows. Both export dialogs warn you while a transaction is open. Rolling back later cannot remove changes from a downloaded file.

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
- Query history lives in a separate database. A history warning after successful SQL execution means the SQL already ran. Retrying a write could duplicate it.

### Error diagnostics

On failure, HTTP clients can use `error.code` for branching and `error.message` for display. The optional `error.sqliteCode` identifies the SQLite driver error. The `error.diagnostics` object includes the category, HTTP status, retry guidance and a hint when available. Use its `requestId` (also in `X-Request-Id`) to correlate an error with server diagnostics.

The editor shows which statement failed when SQLite can identify it. For example, `statementIndex: 2` and `statementCount: 3` indicate the second statement in a three-statement batch. Check for earlier explicit commits before retrying a write. CLI commands with JSON output report failures on stderr. MCP tool errors preserve the JSON-RPC error code and include diagnostics in the error data.

### Query history

[![SQLite Hub query history details](./frontend/assets/mockups/sql_editor_2_query_detail.webp)](./frontend/assets/mockups/sql_editor_2_query_detail.webp)

SQLite Hub stores query history per database. Switch between **Recent**, **Saved**, **Unsaved** and **Failed**. Search SQL, titles and notes, load older entries, reopen a query in the editor or run it again. You can add a title and notes, save a query for reuse from the CLI or delete an individual entry.

**Query History → ⋯ → Delete all unsaved queries…** covers the entire active database, even when a search or tab hides some entries. The confirmation shows the number of unsaved queries and recorded runs, plus any affected charts. Deletion also removes their published chart PNGs. Saved queries, their runs and charts stay intact. If the selection changes, review the new counts before confirming again.

### Logs

Logs combines SQL runs and access events for the active database. Server-wide MCP errors also appear here. The first page shows up to 80 entries. **Load More** keeps the original time window and excludes later arrivals so that new entries do not shift page boundaries. Select **Apply** to include the latest activity.

### Charts

[![SQLite Hub charts](./frontend/assets/mockups/charts_1.webp)](./frontend/assets/mockups/charts_1.webp)

**New chart** suggests bars for categories and lines for time series. You can choose a different type. Repeated labels are numbered in query order so each row stays distinct after sorting. Column suffixes such as `_pct` and `_ms` identify units without changing the values.

The source query appears above the charts. Each card shows the last run time and offers **Open PNG** and **Export PNG**. If the query returns more than 5,000 rows, the chart uses only the first 5,000. A yellow **Partial data** notice appears on the card and in both downloaded and published PNGs. Refine or aggregate the query to chart the full dataset.

In Query History, open the info button to switch between **Results** and **SQL**. **Expand** uses the full width on larger screens. The preview places fields used by the charts first. The original query and export column order stay unchanged.

Create bar, line, pie/donut, and scatter charts from chartable `SELECT` query-history entries. Charts can be saved per query, edited, deleted, resized, reopened later, rendered from live query results, and exported as PNG. Chart configuration supports compatible column selection, sorting, labels, legends, line smoothing, scatter series, and optional scatter point sizing.

Each rendered chart is also available **without an API token** on the local server at `/<databaseId>/chart/<chartId>.png`. SQLite Hub stores the image in `public/<databaseId>/charts/<chartId>.png` inside its application-state directory. Opening the image does not rerun the query.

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

In SQL Editor, open **Export** and choose **Duplicate as table** for the displayed result or **Run query & duplicate as table** for a fresh read. In Browse, **Duplicate table…** uses all rows matching the current filter. The draft preserves SQLite values and their order, including `NULL`, empty strings, whitespace and numeric-looking text. Mixed columns use BLOB affinity so SQLite can store different types in the same column. The draft copies values and column names. It does not recreate source indexes, keys or constraints.

Compare the source and target row counts before saving. Turn off **Fill** to create an empty table. If a displayed BLOB is incomplete, choose **Run full query** for a fresh read of the full value. The original data stays untouched. Saving a draft is subject to the 10 MiB JSON request limit.

CSV, TSV, and JSON file imports use separate type inference and can also fill a new table.

To add a foreign key, choose a table and then a column under **References**. **SQL preview** opens on the first change and closes when the draft is saved or discarded. If you open or close it yourself, SQLite Hub remembers your choice. Use **Copy SQL** to copy the preview.

### Settings

[![SQLite Hub settings](./frontend/assets/mockups/settings_1.webp)](./frontend/assets/mockups/settings_1.webp)

- **Information** shows the installed SQLite Hub and SQLite runtime versions. Choose **Check for updates** to check the latest release on npm.
- **API Tokens** lets you copy the active database ID and create or delete tokens for that database. Copy a new token when it appears. It is shown only once.
- **MCP** shows connected clients, recent tool activity and available tools. **Copy Config** copies the Codex setup.

### Backup Manager

<p>
  <a href="./frontend/assets/mockups/backups_1.webp"><img src="./frontend/assets/mockups/backups_1.webp" alt="SQLite Hub backups" width="49%"></a>
  <a href="./frontend/assets/mockups/backups_2_compare_drawer.webp"><img src="./frontend/assets/mockups/backups_2_compare_drawer.webp" alt="SQLite Hub backup compare drawer" width="49%"></a>
</p>

Create verified local backups of the active SQLite database, compare backup contents with the current database, review backup metadata, edit backup notes, download backup files, restore verified backups, and delete managed backups from the Backups view. SQLite Hub stores backup files under its local app-state backup directory by connection id and keeps a `manifest.json` beside each database's backup files. Each backup is created through SQLite's backup API, hashed with SHA-256, and verified with `PRAGMA quick_check` before it is marked as verified.

In **Backups**, choose **Create backup** to see the active database and a suggested name with the local date and time. You can edit the name and add optional notes. Select **Create backup** in the dialog to save it.

**Compare with current** reads a consistent snapshot of the committed database in a separate read-only process. **Since backup** shows schema changes and rows added, changed or removed since the selected backup. For tables with a shared primary key or a non-null unique key, it compares rows in key order and keeps up to 25 examples per change type and table by default. The totals cover all rows in the compared tables. The summary flags tables skipped because they lack an unambiguous key. Their rows are excluded from the counts. You can follow the table and row counters, choose **Cancel**, or press Escape to stop the comparison.

If the database or backup changes during a comparison or restore preview, choose **Reload comparison**. SQLite Hub checks the active database and the selected backup again before reopening the same tab. This does not restore any data. Expand **Technical details** to copy the error code.

Before confirming **Delete backup**, check the backup name, creation time, and filename. Confirming permanently deletes the backup file from disk. **Cancel** is selected by default.

#### Safety backups

SQLite Hub offers a safety backup before restoring a managed backup or running `DROP TABLE`, `ALTER TABLE`, `CREATE TABLE`, `CREATE INDEX`, `CREATE VIEW`, `CREATE TRIGGER`, `DROP INDEX`, `DROP VIEW`, `DROP TRIGGER`, `REINDEX` or `VACUUM` in the SQL Editor.

If a batch contains several statements and any of them triggers a backup prompt, SQLite Hub suggests **Before migration**. A `DROP TABLE` prompt takes priority.

The safety dialog shows the age and creation date of the most recent verified backup still available for the active database. Rechecking an older backup does not reset its age. The dialog distinguishes a missing backup from a failed lookup.

Before a restore, **Preview changes** shows the reverse comparison under **After restore**. Rows listed as removed would be lost on restore. The preview excludes skipped tables from row counts, but restoring replaces those tables too. **Back to restore** or Escape returns to the safety dialog without changing the database.

Check the target database in the title and the selected backup’s name and creation time. **Back up & restore** replaces the database only after the new safety backup passes verification. **Restore without backup** immediately replaces it without saving the current state. **Cancel** leaves the database unchanged.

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
- tables ranked by row count, with estimated sizes where available
- database path, modification time, SQLite version, page size, freelist count, and encoding
- schema-map statistics for foreign-key links, connected clusters, and isolated tables
- the last manual integrity check, access mode, user version, and schema version
- shortcuts to the SQL Editor, Structure view, and the database location in your system file manager

File information and object counts appear first. Table statistics and the schema map load in the background.

Select **Run integrity check** to run SQLite's full `integrity_check` on a separate read-only connection. The check sees committed data and may take time on large files. **Not checked** means there is no recorded result for this file. SQLite Hub stores the last completed result and timestamp in its local app state. Run the check again after changes to verify the latest data.

If a backup restore reports that Browse, Overview, Table Advisor or a backup comparison is still reading the database, retry when the reader finishes.

### Connections

SQLite Hub opens **Connections** at `#/connections`. The app URL without a hash and `#/` take you there directly. Click the **SQLite Hub** logo to return from any view. Bookmarks such as `#/editor` and `#/browse` still open their target views.

On first use, choose **Open Database** for an existing file, **Create Database** for a new file or **Find Installed Databases** to scan local folders. Once you have saved connections, these actions move to the page header. With an active database, you can also choose **Create Backup** there.

[![Connections before the first database is added](./frontend/assets/mockups/connections_3_empty_state.webp)](./frontend/assets/mockups/connections_3_empty_state.webp)

[![SQLite Hub connections](./frontend/assets/mockups/connections_1.webp)](./frontend/assets/mockups/connections_1.webp)

The active database appears first, followed by the most recently used databases. Files added through Discover stay below previously opened files until you open them. Select a card or choose **Set Active** to switch databases. The active card opens **Overview**.

Each card shows the filename, file size, tags, last opening time and a lock for read-only access. Hover over the path or focus its copy button to see the full path. Search covers the full path, label and tags. The page actions, search field and tag filter stay visible while you scroll through the cards.

Open the three-dot menu to **Edit** the path, label, tags or read-only setting, **Copy path** or **Remove from list**. Removing a connection leaves the database file in place.

The database icon keeps its color when you rename a connection. The sidebar, Quick Picks and the edit dialog show up to two initials from the label or filename. For example, `customer_data.sqlite3` becomes **CD** and `Analytics.db` becomes **AN**.

[![Edit a saved connection with automatic initials, a label and tags](./frontend/assets/mockups/connections_5_edit_connection_modal.webp)](./frontend/assets/mockups/connections_5_edit_connection_modal.webp)

<p>
  <a href="./frontend/assets/mockups/connections_2_create_connection_modal.webp"><img src="./frontend/assets/mockups/connections_2_create_connection_modal.webp" alt="SQLite Hub create connection modal" width="49%"></a>
  <a href="./frontend/assets/mockups/connections_4_open_connection_modal.webp"><img src="./frontend/assets/mockups/connections_4_open_connection_modal.webp" alt="SQLite Hub open connection modal" width="49%"></a>
</p>

### Discover and SQLite Wrapped

Choose **Find Installed Databases** in **Connections** or open **Workspace → Discover**. Review the selected app folders and start the scan. The scan button shows how many folders you selected. No active database is required.

SQLite Hub checks file headers locally. Each matching main-file path counts once, including extensionless files and already connected databases. Symlinks and SQLite sidecars are excluded. Review private matches, preview a schema on request and confirm a selection to add read-only connections. Filtering and importing leave the totals unchanged.

**SQLite Wrapped** shows the file count, total size, largest file, extensionless files and an app estimate when available. It flags limited coverage.

After a scan, **Copy image** and **Save PNG** use the same local 1200 × 630 preview. The yellow part of the bar shows the share of SQLite files without an extension. The image omits names, paths, the operating system, the app estimate and the number of files checked. **Copy text** includes the platform and scan scope. If clipboard access is unavailable, SQLite Hub downloads the image or text instead.

![SQLite Wrapped PNG exported from synthetic data](./docs/images/sqlite-wrapped.png)

Run `npx sqlite-hub wrapped --json` or `npx sqlite-hub scan` without starting the GUI. An MCP client can call `get_sqlite_wrapped({})` for the default folders and may pass the numbers to its AI provider. See the [Discovery guide](./docs/find-installed-databases.md), [CLI options](./docs/CLI.md#sqlite-wrapped) and [agent example](./docs/MCP.md#sqlite-wrapped).

### Local-first

SQLite Hub stores connections and query history in `sqlite-hub-state.db` in your local application data directory. Managed backups live in the adjacent `backups/` directory. The server listens on `127.0.0.1` and rejects foreign hosts and cross-origin writes.

## CLI

Use the CLI to start the app, run SQLite Wrapped, inspect databases and tables, save or execute SQL, export query results, retrieve a row as JSON, list or create verified backups and generate schema types. See the [CLI documentation](./docs/CLI.md) for commands and examples.

## API

The local JSON API at `/api/v1` lets you inspect databases and tables, retrieve rows, execute SQL, manage saved queries, export results, list or create backups and generate schema types. `GET /api/v1/info` returns the same version information as `sqlite-hub info` without a token. Database requests under `/api/v1` require a token for the selected database. See the [API documentation](./docs/API.md) for authentication, endpoints and examples.

## MCP

Local clients such as Codex launch `sqlite-hub mcp` over STDIO. No HTTP server, port or tunnel is required. Agents can request SQLite Wrapped, inspect schemas, run Table Advisor, save queries, execute read-only SQL, explain query plans, generate types and create charts or backups.

Agents can also add or create databases, insert JSON rows and update rows by primary key. Deleting rows and dropping tables are blocked. A client can receive query results and may send them to its AI provider. See the [MCP documentation](./docs/MCP.md) for setup, tool names and access limits.

## Running the tests

Use Node.js 26 and run `npm ci` and `npm run build` in the checkout. CI runs all the suites below on pull requests and pushes to `main`.

- `npm test` runs the Node suite, including app-state migrations. Use `npm run test:migrations` to run just the upgrade scenarios.
- `npm run test:browser` exercises the app in headless Chromium against a temporary database. Install the browser once with `npx playwright install --only-shell chromium`. On Linux, add `--with-deps` if system libraries are missing.
- `npm run test:install` builds an npm tarball and installs it into a temporary prefix with its own cache. The test needs npm registry access and leaves the global SQLite Hub installation untouched.

## Changelog

[Changelog](./docs/changelog.md)
