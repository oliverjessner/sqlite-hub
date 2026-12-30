import { dataTablePath } from "../router.js";
import { formatStorageSize } from "../components/databaseStorage.js";
import { renderStatusBadge } from "../components/badges.js";
import { escapeHtml, formatDateTime, formatNumber } from "../utils/format.js";

function renderMissingDatabase() {
  return `
    <div class="border border-dashed border-outline-variant/20 bg-surface-container-low px-8 py-12 text-center">
      <span class="material-symbols-outlined mb-3 text-5xl text-on-surface-variant/25">database_off</span>
      <p class="font-body text-xl font-black uppercase tracking-tight text-primary-container">
        No Active SQLite Database
      </p>
      <p class="mx-auto mt-3 max-w-xl text-sm leading-7 text-on-surface-variant/65">
        Open a local SQLite file to load real overview metrics, object counts, and storage details.
      </p>
    </div>
  `;
}

function formatCount(value) {
  return Number.isFinite(value) ? formatNumber(value) : "Unknown";
}

function countLabel(value, singular, plural = `${singular}s`) {
  return `${formatCount(value)} ${value === 1 ? singular : plural}`;
}

function renderSize(kind, bytes, description) {
  const known = Number.isFinite(bytes) && bytes >= 0;
  const title = known ? `${description} (${formatNumber(bytes)} bytes)` : description;
  return `<span data-db-${kind}-size data-size-bytes="${known ? bytes : ""}" title="${title}">${formatStorageSize(bytes)}</span>`;
}

function renderHeader(active, overview) {
  const name = active?.label || overview?.file?.filename || "Database overview";
  return `
    <header class="overview-header">
      <div class="min-w-0">
        <h1>${escapeHtml(name)}</h1>
        ${overview ? `
          <ul class="overview-summary" aria-label="Database summary">
            <li><span class="sr-only">Main file </span>${renderSize("main", overview.file?.sizeBytes, "Main file")}</li>
            <li>${countLabel(overview.counts?.tables, "table")}</li>
            <li>${countLabel(overview.counts?.indexes, "index", "indexes")}</li>
            <li><span class="sr-only">Journal mode </span>${escapeHtml(overview.sqlite?.journalMode?.toUpperCase() ?? "Unknown")}</li>
          </ul>` : ""}
      </div>
      <button class="signature-button" data-action="navigate" data-to="/editor" type="button">
        <span class="material-symbols-outlined text-sm" aria-hidden="true">terminal</span>
        <span class="text-[13px] normal-case tracking-normal">Run query</span>
      </button>
    </header>
  `;
}

function renderTopTables(overview, connectionId) {
  const sizeMap = new Map(
    (overview.topTablesByEstimatedSize ?? []).map((entry) => [entry.name, entry.sizeBytes])
  );

  return `
    <section class="overview-tables">
      <h2>Top tables</h2>
      <div class="custom-scrollbar overflow-auto">
        <table data-top-tables aria-label="Top Tables">
          <thead>
            <tr>
              <th scope="col">Table</th>
              <th scope="col">Rows</th>
              <th scope="col">Indexes</th>
              <th scope="col">Est. size</th>
            </tr>
          </thead>
          <tbody>
            ${overview.topTablesByRowCount.map(table => `
              <tr>
                <td><a href="#${dataTablePath('browse', table.name, connectionId)}"
                       aria-label="Open ${escapeHtml(table.name)} in Browse"><code>${escapeHtml(table.name)}</code></a></td>
                <td>${formatCount(table.rowCount)}</td>
                <td>${formatCount(table.indexCount)}</td>
                <td>${sizeMap.has(table.name) ? formatStorageSize(sizeMap.get(table.name)) : "n/a"}</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
      ${(overview.warnings ?? []).map(warning => `
        <p class="break-words py-2 text-xs text-on-surface-variant">${escapeHtml(warning)}</p>
      `).join("")}
    </section>
  `;
}

function renderStorage(overview, readOnly) {
  const { file, counts } = overview;
  const sqlite = overview.sqlite ?? {};
  const rows = [
    ...(sqlite.journalMode?.toLowerCase() === "wal"
      ? [["WAL file", renderSize("wal", file?.walSizeBytes, "Write-ahead log")]] : []),
    ["Logical size", renderSize("logical", overview.estimatedSizeBytes, "Page count × page size, including free pages")],
    ["Pages", formatCount(sqlite.pageCount)],
    ["Page size", Number.isFinite(sqlite.pageSize) ? `${formatNumber(sqlite.pageSize)} bytes` : "Unknown"],
    ["Free pages", formatCount(sqlite.freelistCount)],
  ];
  const details = [
    ["Last modified", file?.lastModifiedAt ? formatDateTime(file.lastModifiedAt) : "Unknown"],
    ["Access", readOnly == null ? "Unknown" : readOnly ? "Read only" : "Read and write"],
    ["Foreign keys", sqlite.foreignKeys == null ? "Unknown" : sqlite.foreignKeys ? "Enabled" : "Disabled"],
    ["Views", formatCount(counts?.views)],
    ["Triggers", formatCount(counts?.triggers)],
    ["Encoding", sqlite.encoding],
    ["SQLite version", sqlite.version],
    ["User version", sqlite.userVersion],
    ["Schema version", sqlite.schemaVersion],
  ];

  return `
    <aside class="overview-storage shell-section" aria-label="Database file">
      <div class="overview-row">
        <h2>Storage</h2>
        <button class="standard-button" data-action="refresh-database-status" type="button">
          <span class="font-body text-[13px] normal-case tracking-normal">Refresh sizes</span>
        </button>
      </div>
      <dl>
        ${rows.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join("")}
      </dl>
      <h2>File details</h2>
      <dl>
        ${details.map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value ?? "Unknown")}</dd>`).join("")}
      </dl>
      ${file?.path ? `
        <div class="overview-path">
          <code>${escapeHtml(file.path)}</code>
          <button class="standard-button" data-action="open-overview-in-finder" type="button">
            <span class="font-body text-[13px] normal-case tracking-normal">Open in Finder</span>
          </button>
        </div>` : ""}
    </aside>
  `;
}

function renderRelationships({ relationshipCount, fkClusters, isolatedTables, tableCount, isolatedTableNames = [] }) {
  const linked = Number.isFinite(tableCount) && Number.isFinite(isolatedTables)
    ? Math.max(0, tableCount - isolatedTables) : null;
  const summary = [
    countLabel(linked, "linked table"),
    countLabel(relationshipCount, "column mapping"),
    countLabel(fkClusters, "group"),
  ];
  return `
    <section class="overview-relationships">
      <div class="overview-row">
        <h2>Foreign keys</h2>
        <a class="overview-link" href="#/structure">View schema<span aria-hidden="true"> →</span></a>
      </div>
      ${linked === 0 && isolatedTables > 0 ? "" : `<p>${tableCount === 0 ? "No tables yet" : summary.join(" · ")}</p>`}
      ${isolatedTables > 0 ? `
        <div data-isolated-tables>
          <span>${countLabel(isolatedTables, "table")} without links</span>
          <ul class="custom-scrollbar" aria-label="Tables without foreign key links">
            ${isolatedTableNames.map(name => `
              <li><a class="overview-link" href="#/structure/${encodeURIComponent(name)}"
                     aria-label="Open ${escapeHtml(name)} in Structure"><code>${escapeHtml(name)}</code></a></li>`).join("")}
          </ul>
        </div>` : ""}
    </section>
  `;
}

function renderOverviewDetails(overview, { detailsLoading, detailsError }, connectionId) {
  if (detailsLoading) {
    return `
      <div class="shell-section flex items-center gap-2 p-4 text-sm text-on-surface-variant"
           role="status" data-overview-details-loading>
        <span class="material-symbols-outlined text-base" aria-hidden="true">progress_activity</span>
        Loading table statistics and relationships…
      </div>
    `;
  }
  if (detailsError) {
    return `
      <div class="shell-section space-y-3 p-4">
        <p class="break-words text-sm text-error" role="alert">
          Could not load table statistics and relationships. ${escapeHtml(detailsError.message)}
        </p>
        <button class="standard-button" data-action="retry-overview-details" type="button">Retry statistics</button>
      </div>
    `;
  }
  return `
    ${overview.schemaMap ? renderRelationships(overview.schemaMap) : ""}
    ${overview.topTablesByRowCount?.length ? renderTopTables(overview, connectionId) : ""}
  `;
}

function renderIntegrityCard({ integrity }, { checking, checkError }) {
  const result = checking || checkError ? null : integrity;
  let badge = renderStatusBadge("Not checked");
  if (checking) badge = renderStatusBadge("Checking…", "primary");
  else if (checkError) badge = renderStatusBadge("Check failed", "attention");
  else if (result?.ok === true) badge = renderStatusBadge("Passed", "success");
  else if (result?.ok === false) badge = renderStatusBadge("Issues found", "attention");

  return `
    <section class="overview-integrity" data-overview-integrity tabindex="-1" aria-labelledby="overview-integrity-title">
      <div class="overview-row">
        <div class="flex flex-wrap items-center gap-3">
          <h2 id="overview-integrity-title">Integrity check</h2>
          <div class="flex flex-wrap items-center gap-2 text-xs" role="status" aria-atomic="true">
            ${badge}
            ${result?.checkedAt ? `
              <span>Last checked <time datetime="${escapeHtml(result.checkedAt)}">${escapeHtml(formatDateTime(result.checkedAt))}</time></span>
            ` : ""}
          </div>
        </div>
        <button class="standard-button" data-action="run-integrity-check" type="button" aria-label="Run integrity check"
                aria-describedby="overview-integrity-scope" ${checking ? 'disabled aria-busy="true"' : ''}>
          <span class="font-body text-[13px] normal-case tracking-normal">Run check</span>
        </button>
      </div>
      <p id="overview-integrity-scope" class="sr-only">
        Checks the database file and its indexes for corruption. Large files can take a while.
      </p>
      ${!checking && checkError ? `<p class="break-words text-sm text-error" role="alert">${escapeHtml(checkError.message)}</p>` : ""}
      ${result?.ok === false && result.messages?.length ? `
        <ul class="custom-scrollbar max-h-44 list-disc space-y-1 overflow-auto pl-5 font-mono text-xs text-error"
            tabindex="0" aria-label="SQLite integrity check findings">
          ${result.messages.map(message => `<li class="whitespace-pre-wrap break-words">${escapeHtml(message)}</li>`).join("")}
        </ul>
      ` : ""}
    </section>
  `;
}

export function renderOverviewView(state) {
  const data = state.overview.data;
  const status = state.databaseStatus;
  const overview = data && status ? {
    ...data,
    file: { ...data.file, ...status.file },
    sqlite: { ...data.sqlite, ...status.sqlite },
    estimatedSizeBytes: status.estimatedSizeBytes,
  } : data;
  const active = state.connections.active;
  let content = renderMissingDatabase();
  if (state.overview.loading && !overview) {
    content = '<p role="status">Loading overview…</p>';
  } else if (state.overview.error && active) {
    content = `
      <div class="space-y-4 p-4">
        <p role="alert">${escapeHtml(state.overview.error.message ?? "Could not load the database overview.")}</p>
        <button class="standard-button" data-action="refresh-view" type="button">Retry</button>
      </div>`;
  } else if (overview && !state.overview.error) {
    content = `
      <div class="overview-columns">
        <div class="min-w-0">
          ${renderIntegrityCard(overview, state.overview)}
          ${renderOverviewDetails(overview, state.overview, active?.id)}
        </div>
        ${renderStorage(overview, active?.readOnly)}
      </div>`;
  }

  return {
    main: `
      <section class="overview-view view-surface">
        <div class="view-frame mx-auto max-w-7xl" ${overview && !state.overview.error ? "data-overview-storage" : ""}>
          ${renderHeader(active, state.overview.error ? null : overview)}
          ${content}
        </div>
      </section>
    `,
    panel: "",
  };
}
