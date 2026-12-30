# v4.1.0

- **Connections** is now the start page. Open SQLite Hub or click its logo to see the active database first, followed by recently used connections. With no saved databases, choose **Open Database**, **Create Database** or **Find Installed Databases**. Existing deep links still open their destinations.
- Compact connection cards show a colored database icon, filename, size, tags and when the file was last opened. Click a card to switch databases or open the active database's **Overview**. The three-dot menu contains **Edit**, **Copy path** and **Remove from list**.
- The sidebar and edit dialog show automatic initials in one of 12 colors. Each connection keeps its color across restarts and label changes. SQLite Hub no longer serves previously uploaded images and leaves those files untouched.
- **Workspace → Discover** replaces the Find Installed Databases dialog. Start a local scan without an active connection, return to it as it runs, review paged matches and confirm read-only imports.
- Discovery results scroll independently, keeping the search and import controls in view. The sidebar now ends with the database picker. Find **Overview** under **Insights** and **Backups** under **Workspace**.
- **SQLite Wrapped** summarizes the selected folders, including connected and extensionless files. Share the completed snapshot as a locally rendered PNG or caption without disclosing names or paths.
- Use `sqlite-hub wrapped` or `sqlite-hub scan` for terminal summaries and JSON output. MCP agents can request, poll and cancel default-folder scans with `get_sqlite_wrapped` and `cancel_sqlite_wrapped`.
- In **SQL Editor**, open **Performance details** beside **Results** and **Messages** to inspect the whole run. **Result Size** shows the size of the serialized result.

### Documents removed

The Markdown workspace and its API, CLI and MCP commands have been removed. Old links open Connections. Markdown exports from tables and SQL results, saved query notes, row JSON and chart PNGs remain available.

Existing documents and folders stay in `sqlite-hub-state.db`. New installations omit both tables. To recover older notes, close SQLite Hub and copy the app-state directory. On macOS it is `~/Library/Application Support/sqlite-hub`, on Windows `%APPDATA%\sqlite-hub` and on Linux `$XDG_STATE_HOME/sqlite-hub` or `~/.local/state/sqlite-hub`. Open the copy read-only in a SQLite viewer. Export `filename` and `content` from `database_documents` for the relevant `database_key`. If present, `folder_id` refers to `database_document_folders.id`. Keep the original app state intact.

# v4.0.0

- In the **SQL Editor**, use **+** or **Editor → New tab** to start a blank query. Close a tab with **×**. Use **Editor → Reopen closed tab** to recover the last closed draft until you reload or switch databases.
- **Media Tagging** starts with **Media Source**. A checklist shows the remaining steps as you create each table and keeps your source selected. Expand **Technical details** for diagnostics. If the default join table would link to the wrong source or a non-unique key, you can still preview its SQL.
- The safety dialog shows the age and creation date of the last verified backup for the active database. Before restoring, choose **Preview changes** to see which tables and rows would be added, changed or removed. Return to the confirmation dialog to decide whether to proceed.
- **Charts** shows the source query and last run time on each card. When SQLite Hub limits the result, a yellow **Partial data** notice also appears in PNG downloads and linked charts in **Documents**.
- **Table Advisor** shows **Issue severity** by each finding and **Change risk** with the recommendation. Full analyses explain how each finding affects the **Table health score**.
- **Logs** loads one page at a time from SQLite. **Load More** keeps the original time window and excludes newer entries until you refresh or apply a filter again.
- **Backups** compares tables in key order without keeping both tables in memory. Follow the current table and row count or cancel the comparison. Large integer keys retain their exact values.
- **Charts**, **Structure** and **Documents** load their local rendering libraries on first use and reuse them across page changes. Structure no longer loads the unused ELK layout engine.
- SQLite Hub opens the requested page directly and loads connections and settings once at startup. Without an active database, the home page now makes four API requests, down from ten.
- **Sheets** keeps **Add row** in the table header at every scroll position. Use **Show new row** to edit the latest addition even when a filter hides it. If the table requires values or is read-only, the header explains why adding a row is unavailable.
- Table reads and row changes check the active database so switching databases in another tab cannot redirect a row edit. **Add row** stops on a uniqueness conflict even if the table specifies `ON CONFLICT REPLACE`.
- **Sheets** now jumps directly to distant rows, renders the visible area and keeps up to five 100-row pages in memory. Scrolling away from an edit preserves the draft and its row identity. Filtered and sorted sheets use the same scrolling behavior.
- The **SQL Editor** renders large results as you scroll. Sort, copy a column or export displayed rows across the entire loaded result. Use ↑, ↓, Home and End to navigate, Enter to edit an editable row and Escape to return to it.
- **Browse** searches after a 200 ms pause or immediately on Enter. Changing the search stops the previous SQLite read. Matching rows appear first, with totals following in the background.
- Fixed a server crash during SQL execution under `npm run dev`. Node's file watcher can no longer interfere with SQL requests, Overview checks or Table Advisor results.
- **Table Advisor** shows schema findings immediately. Choose **Analyze data** for a full profile or sample up to 1,000 rows. Follow progress by column, cancel a running analysis and see when the table was last analyzed. Only a full profile earns a score.
- **Overview** shows file information and object counts first, then loads table statistics and the schema map in the background. Use **Run integrity check** to check the file on demand. SQLite Hub remembers the last result and time for each database. Document Magic Snippets fetch metadata without scanning tables.
- Escape closes one menu at a time and returns focus to its button, including column menus in **Sheets**. If a dialog or drawer contains unsaved multiline text, press Escape again to discard the changes.
- In **Browse**, Tab into the table and move between rows with ↑ and ↓. Press Enter to open the Row Editor and Escape to return to the row. Screen readers can now announce the applied sort direction.
- Dialogs now announce their title to screen readers, focus the first field or a safe action and keep Tab and Shift+Tab inside. Workspace shortcuts pause until the dialog closes, then focus returns to the control that opened it.
- On phones, use the menu in the top bar to navigate and switch databases. In narrow windows, **Tables** opens over Browse or Sheets. Browse groups actions under **More** and keeps active filters visible when you collapse **Filter**.
- **Query History** starts closed in narrow SQL Editor windows. Use **Back to Editor** or Escape to return to your draft and selection. Wide windows keep their saved history setting.
- **Browse** and **Sheets** now reopen the selected table after a reload. Table links ask before switching databases and flag missing tables. Existing `#/data/…` links still work.
- Open **Overview** and **Backups** directly below the active database in the sidebar. In Overview, click any **Top Tables** row or press Enter on the table name to open it in Browse.
- Sidebar arrows expand and collapse groups without leaving the current view. Group names still open the last page you visited. Use Enter or Space on the arrow, Tab to reach the links and Escape to close the group.
- The start page now offers **Open Database**, **Create Database** and **Find Installed Databases**, just like Connections. It shows the full path and access mode of the active database or lets you reopen the last database you used.
- **Generate Synthetic Data** keeps **Preview** available on read-only databases. **Insert Rows** is disabled with an explanation next to the button.
- The status bar shows journal mode and file size as soon as you open a database, including directly in the SQL Editor. It refreshes after writes. For WAL databases, the status bar and Overview show the main file, WAL file and logical size separately. Use **Refresh sizes** in Overview to check external changes.
- Sheets marks foreign keys with a link icon. Hover over it to see the referenced table and column. Locks show why a column cannot be edited.
- Browse and Sheets show the table name, matching and total row counts, active filter and sort order. Clear the filter in either view. The Export dialog shows which rows Export and Duplicate include across all pages.
- The SQL Editor restores your tabs and active draft for each database in this browser. Opening a table from Browse reuses an empty tab or creates a new one, keeping existing SQL intact.
- Table Designer keeps unsaved changes for each database and table while you navigate in the same tab. Imported rows, column settings and the SQL preview stay available. Replacing or discarding a draft requires confirmation.
- Documents saves pending edits before you switch documents, views or databases. If saving fails, the draft stays open so you can **Retry**, **Keep Editing** or **Discard Changes**.
- In Browse and SQL results, **Review Changes** opens the Row Editor preview. **Back to Edit** and Escape keep your edits, including empty text and **Set NULL** choices. Only **Apply Changes** writes to the database.
- **Open Database** keeps the path, label and read-only choice after a failed attempt. File errors appear next to the path field, which regains focus for correction.
- Before you delete a chart, delete a query or use **Clear Recent**, SQLite Hub shows how many charts will be deleted, warns about published PNGs and lists the documents whose chart links will break.
- Documents now link to the latest published chart image across SQLite Hub port changes. The preview also recognizes older local links and offers **Relink chart** when an image is unavailable.
- Text2Struct now marks outdated results and requires a fresh conversion before opening them in the SQL editor. SQL downloads and editor tabs use the table name from the conversion.
- Fixed **Duplicate as table** in the SQL editor and Browse. Table Designer now shows source and target row counts and preserves SQLite values, including `NULL`, empty text and numeric-looking strings, without a CSV round trip.
- Added **Query modified** and separate **Export displayed rows** and **Run and export all** options. The default uses the current grid order and preview whenever results are available.
- Added **Transaction open** with Commit and Rollback controls, a decision before switching databases and export warnings for uncommitted changes.
- Distinguished SQL `NULL` from empty text and the literal string `NULL` in Browse, Sheets and query results. Nullable fields now have an explicit action to set `NULL`.
- Fixed keyboard navigation in Sheets so leaving an untouched `NULL` cell preserves its value.
- Updated the MCP SDK, Marked and Playwright and added npm 12 support

# v3.0.0

- Preserved earlier editor work on failed commits, rejected unfinished CLI and API transactions, checked SQL dump savepoints and foreign keys, and blocked writes through chart and query exports.
- Added automated Chromium, app-state migration and packaged npm installation tests to CI.
- Unified API, CLI and MCP error reporting. The SQL editor now shows the failing statement number, a troubleshooting hint when available and a request ID.
- Added automatic rollback for failed SQL batches, imports, table edits, media tagging and app-state updates. Existing editor transactions use savepoints to preserve earlier work.
- Moved SQL editor queries, chart queries, exports and HTTP API queries to a background worker so you can keep using the app during long queries.
- Updated Cytoscape, ELK, Marked, Material Symbols, Helmet and Express Rate Limit.
- Updated the MCP SDK's transitive `cross-spawn` dependency to 7.1.2 to address three Windows command and argument injection advisories.
- Hardened column creation and renaming in Sheets. Column names must be non-empty strings and can still contain quotes and punctuation.

# v2.7.4

- deps update

# v2.7.3

- Added the insert-only MCP tool `insert_rows` with atomic JSON batches, bound values, conflict protection, and trigger/read-only guards. Saved-query execution over MCP is restricted to read-only SQL.
- Added `update_rows` for atomic updates selected by complete primary keys, with bound values, immutable keys, and trigger/cascade/conflict protection. MCP deletes and drops remain blocked.

# v2.7.1

- improved the table advisor
- adding the table advisor to the mcp

# v2.7.0

- sheets feature, a excel like way to edit your tables
- no it remembers the last oben sub menu

# v2.6.3

- Clicking Logs again now returns to the previously opened menu.

- Fixed Homebrew architecture audits by removing unused better-sqlite3 prebuilds for other platforms and CPUs during installation.

- Replaced HTTP MCP with native STDIO through `sqlite-hub mcp`, using the official MCP SDK and the existing tools and database registry. Updated client setup, error logging, and clean shutdown handling.

# v2.6.1

- Resolved more than 80 security findings, including potential XSS and SQL injection paths, inefficient O(n²) regular expressions, and missing request-body size limits.

# v2.6.0

- version in ouput
- updating all deps
- pie chart fix
- limited the body size to 100kb
- Charts accessible via address
- Charts can be inserted directly into Documents as published PNG images
- clear recent in query history

# v2.5.1

- connection limit from 12 databases to 32
- better mcp: create_stored_query, add_database
- new cli grammar!

# v2.4.4

- favicon
- better tab titles
- export button for text2struct
- export txt in documents
- fixing wrong package
- text2struct implementation

# v2.3.5

- security fixes

# v2.3.3

- go structs https://github.com/oliverjessner/sqlite-hub/issues/2

# v2.3.2

- Improve Windows compatibility [https://github.com/oliverjessner/sqlite-hub/pull/1](https://github.com/oliverjessner/sqlite-hub/pull/1)

# v2.3.1

- Advisor findings can include schema-validated, executable SQLite fix suggestions with affected objects and impact warnings.
- Advisor SQL opens in a dedicated SQL Editor tab marked as "Generated by Advisor" and is never executed automatically.
- Critical Advisor fixes can create a safety backup before being inserted into the editor.
- Virtual, shadow, and internal SQLite tables are protected from generic automatic fixes.
- Connections can discover installed SQLite databases in common macOS, Windows, and Linux application locations and user-selected folders.
- Discovery validates SQLite file headers, supports extensionless databases, skips sidecars and symlinks, and reports progress without uploading file contents.
- Discovered databases include read-only schema previews, filters, multi-selection, duplicate detection, and safe read-only imports.

# v2.2.0

- better documents features, magic snippets, better auto save, complette overhaul
- directories for documents
- better logging

# v2.1.0

- tags for databases
- search for database
- table designer accepts json, csv, tsv
- drawer headers are unified
- more mcp functions
- badges for shadow and virtual tables
- structure visual support for shadow tables

# v2.0.0

- mcp
- mcp http endpoint starts with sqlite hub

# v1.5.0

- synthetic data generation
- logs for everything in the log menu
- in api tokens you can now see last used and amount of api calls
- removed legacy tables
- new menu/view order

# v1.4.0

- Schema Diff / Database Diff in backups

# v1.3.0

- remove unused css and duplicates, css code rework
- UX Audit from @corneliakocher
- edit name and notes for backup
- generate types from schema to typescript, kotlin, rust, swift
- open row editor drawer with id hash http://127.0.0.1:4180/#/data#14a06a1ffa23e08ae86becec0c5d8b38

# v1.1.2

- documents overhaul
- introducing the SQLite Hub dropdown button
- backup manager

# v1.1.1

- table designer overhaul

# v1.1.0

- making the UI more consistent
- structure overhaul, better UI
- chart overhaul, better UI, search, etz
- store last position of structure
- join preview in structure
- export JSON for Data, SQL Editor
- export parquet for Data, SQL Editor
- check updates for new versions in settings
- Global Database Search

# v1.0.0

- Removed external Tailwind.
- Fixed vibe-coding issues with https://github.com/oliverjessner/ItWorksBut.
- Persisted saved/recent chart tabs in localStorage.
- Updated dependencies.
- Replaced innerHTML with DOM functions.
- Display execution time in seconds when it exceeds 10 seconds.
- The Performance panel in the SQL Editor shows query memory size.
- The Structure view remembers the last selected table.
- Removed pixel shift bug in SQL Editor on the bottom cards
- title name changing depending on the menu
- in messages you can see your executed query
- secure execute for destructive queries
- 250 page size, advanced search in data
- export TSV, CSV, markdown, duplicate as table
- copy from and export column function, with separator and wrapper
- quick picks for database
- export row as json
- row editor shows urls and opens in browser, path detection, timestamp detection
- format button in SQLEditor
- API

# v0.9.3

- Improved re-rendering.
- Fixed the sorting bug in Charts.
- Stored the data row size in localStorage.
- Saved charts.

# v0.9.1

- Tagging queue improvements.
- Rotate right and rotate left.

# v0.9.0

- Tagging view.
- Filtered Create, Update, and Delete queries out of the chart section.

# v0.8.8

- Fixed the delete-query modal window.
- CSV export filenames are based on query names.
- Unsaved query history tab.

# v0.8.7

- UX fixes.
- Fixed a lot of vibe slop.
- Started building reusable components.

# v0.8.0

- DDL copy button.
- Open in Charts button in query details.
- Clear makes the editor active.
- UI fixes.
- Overview improvements.

# v0.7.0

- Hide Query History and Hide Editor controls.
- Better CLI interface.
- Plotting and graphs.
- Removed UI inconsistencies.

# v0.6.0

- Table Designer: create tables in SQLite Hub.

# v0.5.1

- Bug fix in the SQL Editor.

# v0.5.0

- SQL query history.
- Open in Finder from Overview.
- Sort columns in Data and the SQL Editor.
- JSON view in the row editor.

# v0.4.0

- Search in Data.
- Shift + Enter.
- Database logos.
- Cleaned up some chaotic code.

# v0.3.2

- Delete rows.
- Modal windows for rows.

# v0.3.1

- Visualize tables.
- Export CSV from Data and the SQL Editor.
- Backup mode.

# v0.2.0

- Database fix.

# v0.1.3

- Edit in the SQL Editor.
