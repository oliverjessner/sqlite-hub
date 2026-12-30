# Find Installed Databases and SQLite Wrapped

On **Connections**, choose **Find Installed Databases**. The same workspace opens from **Workspace → Discover** or `#/discovery`. You can start with an empty registry. Opening the page only loads the available locations.

**SQLite Wrapped** appears when the scan finds its first SQLite file. Use it to answer questions like “How many SQLite files in my app folders have no extension?” The scan covers only the selected folders and the entries your account can read.

![SQLite Wrapped poster from a synthetic scan of 3,137 SQLite files. Nearly 1 in 4 had no file extension.](images/sqlite-wrapped.png)

*Example exported with SQLite Hub using synthetic data.*

## Choose the scope

**App folders** lists all presets for your operating system. Only the standard folders are preselected. Check or clear a box to change the selection, or choose **Add custom folder** to include up to eight other folders. For a custom-only scan, deselect all the presets.

The scan button shows the number of selected folders, for example **Scan 3 folders**. Choose at least one folder to enable it. After a scan, use **Locations** to change the selection or **Scan again** to repeat the search. A new scan replaces the current results and file selection.

| OS | Standard locations | Additional presets |
| --- | --- | --- |
| macOS | Application Support, Containers and Group Containers under your Library | Caches, WebKit and system Application Support |
| Windows | Roaming AppData and Local AppData | ProgramData |
| Linux | User configuration, user data and Flatpak applications | User cache, Snap and system application data |

Windows uses the account's AppData variables. Linux respects XDG configuration, data and cache paths. Other platforms use the Linux preset layout. The profile is `default` for exactly the standard set, `custom` for a changed preset selection or custom folders alone, and `mixed` for presets plus additional custom folders. Selecting a folder twice does not add another root.

## Read the results

[Desktop results](images/discovery-desktop.png) and [the mobile Wrapped panel](images/discovery-mobile-wrapped.png) show the same synthetic six-thousand-file test scan.

- The live counters show detected SQLite files, regular files checked, directories visited and elapsed time. The scanner does not know the final number of files in advance.
- Leave Discover and return in the same tab to resume viewing a scan. The server continues while the view is away. Reloading the page loses the tab's reference. Sessions expire 30 minutes after starting, including completed sessions. **Resume updates** reconnects to the same job after a network interruption.
- **Cancel** stops a scan. Cancelled and failed scans can have partial results. If a completed scan missed entries, Discover and the copied text explain the limited coverage. The PNG describes it as a partial scan. For custom or mixed scans it refers to the folders you scanned without naming them. No matches means zero detected files in the covered area.
- Scroll the results independently of the search and import controls above them. Each page shows up to 40 matches. Changing pages or filters returns the list to the top.
- On narrow screens, switch between **Results**, **Wrapped** and **Details**. Search by file, app or path. Open **Sort & Filters** to sort by date, size, app, database name or path in either direction. Filter by folder, write access, WAL presence, modification within seven days and size.
- **Show already connected** reveals disabled rows. **Select all** includes importable matches on every filtered page. Changing a filter preserves your previous selections. **Clear selection** clears all pages.
- **Details** shows private metadata, the path and file-manager actions. **Preview schema read-only** explicitly opens a read-only SQLite connection with query-only mode and a short timeout to list up to twelve table names and the total user-table count. Busy or damaged files may have no preview.
- Choose **Import** and confirm **Import read-only** to register selected files in place. SQLite Hub rechecks each file, skips duplicates and leaves the active database unchanged. Successful additions appear in Connections. If some fail, those files stay selected for review.

## How counting works

All interfaces use the same local discovery service and the [version 1 JSON fields](CLI.md#agent-contract). The scanner reads metadata and the first 16 bytes of eligible files. It does not execute SQL or inspect contents to produce Wrapped. A matching SQLite 3 header on a regular file of at least 100 bytes qualifies even if its name looks unrelated to SQLite. This check cannot prove the rest of the file is intact. Files with an encrypted or otherwise unrecognizable header will be missed.

- Each normalized main-file path contributes once to `databaseCount`, even under overlapping roots. Comparison uses canonical paths and ignores case on macOS and Windows. Symbolic links and files ending in `-wal`, `-shm` or `-journal` are excluded from matches.
- `totalSizeBytes` and `largestDatabaseBytes` use the main files' byte lengths, excluding sidecars. Both are zero for an empty result. The interface formats sizes in powers of 1024.
- `extensionlessCount` uses the basename. A leading dot alone does not introduce an extension and an empty suffix after a trailing dot does not count as one.
- `estimatedAppCount` deduplicates known application mappings and recognizable app identifiers in macOS Containers or Flatpak directories. Plain labels, shared group folders, custom paths and unknown mappings do not contribute. The count can miss apps. The app shows the estimate when available. If no reliable mapping exists the value is `null`.
- `scannedFileCount` includes regular files encountered, even sidecars and rejected candidates. `inaccessibleCount` counts entries the scanner could not check, including unreadable or missing locations. One inaccessible directory can hide many files.
- Detection counts connected databases **before** filtering the private list. Searching, selecting, importing or inspecting a schema does not change the snapshot.

## Share only the summary

After completion, **Copy image** and **Save PNG** use the same locally rendered 1200 × 630 preview. The yellow part of the bar shows the exact share of SQLite files without an extension, even when the sentence above it uses an approximation. The PNG omits the operating system, app estimate and number of files checked.

**Copy text** copies a short caption including the platform and scan scope. If the browser denies clipboard access, the corresponding image or text downloads instead. Review what you choose to share. SQLite Hub does not upload, post or send telemetry for Wrapped.

The public summary includes only the schema version, status, platform, scope and aggregate figures. Paths, filenames, app identifiers, connection details, table names and errors stay out of the card and caption. The private view itself can contain sensitive data. Use the export buttons to share. Search terms and results stay out of browser storage and navigation links.

Use [`sqlite-hub wrapped --json`](CLI.md#sqlite-wrapped) or its `scan` alias for terminal automation. [MCP agents](MCP.md#sqlite-wrapped) can request the default profile and poll or cancel their own scans. The calling MCP client receives aggregate figures and may pass them to its AI provider.

## Private HTTP client compatibility

The private Connections API returns local details. Keep it on loopback. Start a session with `POST /api/connections/discovery/scan`. The workspace requests connected matches too, then controls visibility locally. An unpaged status request still returns the complete list. For incremental reads, use `GET /api/connections/discovery/scan/:sessionId?offset=0&limit=200`. Pass the returned `nextOffset` on the next request. While it is below `resultCount`, fetch the remaining pages even if scanning has finished. The optional limit is 1 to 1000, with a default of 250 for paged requests. The cancel endpoint supports the same query parameters. Only the nested `wrapped` field has the public summary contract.
