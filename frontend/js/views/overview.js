import { renderMetricCard } from "../components/metricCard.js";
import { dataTablePath } from "../router.js";
import { formatStorageSize, renderDatabaseSizes } from "../components/databaseStorage.js";
import { renderPageHeader } from "../components/pageHeader.js";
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

function renderOverviewMetrics(overview) {
  const logical = `Logical size ${formatStorageSize(overview.estimatedSizeBytes)}`;
  const wal = overview.sqlite?.journalMode?.toLowerCase() === "wal";

  const metrics = [
    {
      label: "Main file",
      value: formatStorageSize(overview.file?.sizeBytes),
      subtext: wal ? `WAL ${formatStorageSize(overview.file?.walSizeBytes)} · ${logical}` : logical,
      accent: true,
    },
    {
      label: "Tables",
      value: formatCount(overview.counts?.tables),
      subtext: `Views ${formatCount(overview.counts?.views)}`,
    },
    {
      label: "Indexes",
      value: formatCount(overview.counts?.indexes),
      subtext: `Triggers ${formatCount(overview.counts?.triggers)}`,
    },
    {
      label: "Journal Mode",
      value: overview.sqlite?.journalMode?.toUpperCase() ?? "Unknown",
      subtext: overview.sqlite?.foreignKeys == null ? "FK unknown" : overview.sqlite.foreignKeys ? "FK enabled" : "FK disabled",
    },
  ];

  return `
    <div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
      ${metrics.map((metric) => renderMetricCard(metric)).join("")}
    </div>
  `;
}

function renderTopTables(overview, connectionId) {
  const sizeMap = new Map(
    (overview.topTablesByEstimatedSize ?? []).map((entry) => [entry.name, entry.sizeBytes])
  );

  return `
    <section class="shell-section">
      <div class="flex items-center justify-between bg-surface-container-highest px-4 py-2">
        <span class="text-[10px] font-bold uppercase tracking-[0.25em]">Top Tables</span>
        <span class="material-symbols-outlined text-xs text-on-surface-variant">table_rows</span>
      </div>
      <div class="custom-scrollbar overflow-auto">
        <table data-top-tables aria-label="Top Tables" class="w-full text-left font-mono text-xs">
          <thead>
            <tr class="border-b border-outline-variant/10 text-on-surface/40">
              <th class="p-4 font-normal">TABLE_NAME</th>
              <th class="p-4 font-normal">ROWS</th>
              <th class="p-4 font-normal">INDEXES</th>
              <th class="p-4 font-normal">ESTIMATED_SIZE</th>
            </tr>
          </thead>
          <tbody>
            ${overview.topTablesByRowCount
              .map(
                (table, index) => `
                  <tr
                    class="${
                      index % 2 === 0 ? "bg-surface-container" : "bg-surface-container-lowest/30"
                    } border-b border-outline-variant/5"
                  >
                    <td class="p-4 text-primary-container">
                      <a href="#${dataTablePath('browse', table.name, connectionId)}"
                         aria-label="Open ${escapeHtml(table.name)} in Browse">${escapeHtml(table.name)}</a>
                    </td>
                    <td class="p-4">${formatCount(table.rowCount)}</td>
                    <td class="p-4">${formatCount(table.indexCount)}</td>
                    <td class="p-4">${escapeHtml(
                      sizeMap.has(table.name) ? formatStorageSize(sizeMap.get(table.name)) : "n/a"
                    )}</td>
                  </tr>
                `
              )
              .join("")}
          </tbody>
        </table>
      </div>
      ${(overview.warnings ?? []).map(warning => `
        <p class="break-words px-4 py-2 text-xs text-on-surface-variant">${escapeHtml(warning)}</p>
      `).join("")}
    </section>
  `;
}

function renderOperationalSurface(overview) {
  const { pageSize, pageCount, freelistCount } = overview.sqlite ?? {};
  const lines = [
    `PATH: ${overview.file?.path ?? "n/a"}`,
    `LAST_MODIFIED: ${overview.file?.lastModifiedAt ? formatDateTime(overview.file.lastModifiedAt) : "Unknown"}`,
    `SQLITE_VERSION: ${overview.sqlite?.version ?? "n/a"}`,
    `PAGE_COUNT: ${formatCount(pageCount)}`,
    `PAGE_SIZE: ${Number.isFinite(pageSize) ? formatNumber(pageSize) + " bytes" : "Unknown"}`,
    `FREELIST_COUNT: ${formatCount(freelistCount)}`,
    `ENCODING: ${overview.sqlite?.encoding ?? "n/a"}`,
    `USER_VERSION: ${overview.sqlite?.userVersion ?? "Unknown"}`,
    `SCHEMA_VERSION: ${overview.sqlite?.schemaVersion ?? "Unknown"}`,
  ];

  return `
    <section class="shell-section overflow-hidden">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/10 bg-surface-container-highest px-4 py-2">
        <span class="text-[10px] font-bold uppercase tracking-[0.25em]">Storage Telemetry</span>
        <button class="standard-button" data-action="refresh-database-status" type="button">Refresh sizes</button>
      </div>
      <div data-overview-storage class="space-y-2 px-4 pt-4 font-mono text-xs">
        ${renderDatabaseSizes(overview)}
      </div>
      <div class="custom-scrollbar space-y-2 overflow-x-auto p-4 font-mono text-[10px] leading-relaxed">
        ${lines
          .map(
            (line) => `
              <div class="text-on-surface/40">
                <span class="text-[#00dce1]">INFO:</span> ${escapeHtml(line)}
              </div>
            `
          )
          .join("")}
      </div>
      ${
        overview.file?.path
          ? `
            <div class="border-t border-outline-variant/10 px-4 py-3">
              <button
                class="standard-button"
                data-action="open-overview-in-finder"
                type="button"
              >
                Open In Finder
              </button>
            </div>
          `
          : ""
      }
    </section>
  `;
}

function pluralize(count, singular, plural = `${singular}s`) {
  return Number(count) === 1 ? singular : plural;
}

function getSchemaMapNarrative({ relationshipCount, fkClusters, isolatedTables, tableCount }) {
  if (![relationshipCount, fkClusters, isolatedTables, tableCount].every(Number.isFinite)) {
    return { title: "Schema overview", body: "Some relationship counts are unavailable." };
  }
  const connectedTables = Math.max(0, tableCount - isolatedTables);

  if (relationshipCount === 0 || fkClusters === 0) {
    return {
      title: "Mostly standalone schema",
      body:
        "There are no meaningful foreign-key groups yet. The Structure view will read more like a list of isolated tables than a connected graph.",
    };
  }

  if (isolatedTables === 0) {
    return {
      title: "Connected schema",
      body: `Foreign keys tie the whole schema together in ${formatNumber(
        fkClusters
      )} ${pluralize(fkClusters, "cluster")}. Structure is useful here because dependencies and joins are visible at a glance.`,
    };
  }

  return {
    title: "One connected core, several islands",
    body: `${formatNumber(connectedTables)} ${pluralize(
      connectedTables,
      "table"
    )} are connected through foreign keys, while ${formatNumber(
      isolatedTables
    )} ${pluralize(
      isolatedTables,
      "table"
    )} stand alone. Structure helps most when you want to inspect the connected core and ignore the isolated tables.`,
  };
}

function renderSchemaMapPreview(preview) {
  const narrative = getSchemaMapNarrative(preview);
  const stats = [
    { label: "FK Links", value: formatCount(preview.relationshipCount) },
    { label: "FK Clusters", value: formatCount(preview.fkClusters) },
    { label: "Isolated Tables", value: formatCount(preview.isolatedTables) },
  ];

  return `
    <section class="shell-section overflow-hidden bg-[radial-gradient(circle_at_top_left,rgba(45,250,255,0.12),transparent_34%),radial-gradient(circle_at_bottom_right,rgba(252,227,0,0.12),transparent_42%),linear-gradient(135deg,#1b1b19,#101111)]">
      <div class="flex items-center justify-between border-b border-outline-variant/10 bg-surface-container-highest/60 px-4 py-2">
        <span class="text-[10px] font-bold uppercase tracking-[0.25em]">Schema Map</span>
        <span class="material-symbols-outlined text-xs text-on-surface-variant">account_tree</span>
      </div>
      <div class="space-y-5 p-4">
        <div class="flex flex-col gap-5 xl:flex-row xl:items-end xl:justify-between">
          <div>
            <div class="font-body text-xl font-black uppercase tracking-tight text-primary-container">
              ${escapeHtml(narrative.title)}
            </div>
            <p class="mt-2 max-w-3xl text-sm leading-6 text-on-surface-variant/70">
              ${escapeHtml(narrative.body)}
            </p>
          </div>
          <div class="flex justify-start xl:justify-end">
            <button
              class="standard-button"
              data-action="navigate"
              data-to="/structure"
              type="button"
            >
              <span class="material-symbols-outlined text-sm">account_tree</span>
              Open Structure
            </button>
          </div>
        </div>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
          ${stats
            .map(
              (stat) => `
                <div class="border border-outline-variant/10 bg-surface-container-lowest/70 px-3 py-3">
                  <div class="text-[9px] font-mono uppercase tracking-[0.18em] text-on-surface-variant/55">
                    ${escapeHtml(stat.label)}
                  </div>
                  <div class="mt-2 font-body text-2xl font-black uppercase tracking-tight text-on-surface">
                    ${escapeHtml(stat.value)}
                  </div>
                </div>
              `
            )
            .join("")}
        </div>
        <div class="border border-outline-variant/10 bg-surface-container-lowest/70 px-4 py-4">
          <div class="text-[10px] font-mono uppercase tracking-[0.18em] text-primary-container/70">
            Why It Helps
          </div>
          <div class="mt-3 grid gap-3 md:grid-cols-3">
            <div class="border border-outline-variant/10 bg-surface-container px-3 py-3">
              <div class="text-[9px] font-mono uppercase tracking-[0.16em] text-on-surface-variant/55">
                FK Links
              </div>
              <div class="mt-2 text-sm leading-6 text-on-surface-variant/70">
                Shows how many actual relationships exist between tables.
              </div>
            </div>
            <div class="border border-outline-variant/10 bg-surface-container px-3 py-3">
              <div class="text-[9px] font-mono uppercase tracking-[0.16em] text-on-surface-variant/55">
                FK Clusters
              </div>
              <div class="mt-2 text-sm leading-6 text-on-surface-variant/70">
                Tells you whether the schema is one connected area or split into separate groups.
              </div>
            </div>
            <div class="border border-outline-variant/10 bg-surface-container px-3 py-3">
              <div class="text-[9px] font-mono uppercase tracking-[0.16em] text-on-surface-variant/55">
                Isolated Tables
              </div>
              <div class="mt-2 text-sm leading-6 text-on-surface-variant/70">
                Highlights how many tables have no FK links and can usually be ignored during relationship analysis.
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  `;
}

function renderOverviewDetails(overview, { detailsLoading, detailsError }, connectionId) {
  if (detailsLoading) {
    return `
      <div class="shell-section flex items-center gap-2 p-4 text-sm text-on-surface-variant"
           role="status" data-overview-details-loading>
        <span class="material-symbols-outlined text-base" aria-hidden="true">progress_activity</span>
        Loading table statistics and schema map…
      </div>
    `;
  }
  if (detailsError) {
    return `
      <div class="shell-section space-y-3 p-4">
        <p class="break-words text-sm text-error" role="alert">
          Could not load table statistics and schema map. ${escapeHtml(detailsError.message)}
        </p>
        <button class="standard-button" data-action="retry-overview-details" type="button">Retry statistics</button>
      </div>
    `;
  }
  return `
    ${Array.isArray(overview.topTablesByRowCount) ? renderTopTables(overview, connectionId) : ""}
    ${overview.schemaMap ? renderSchemaMapPreview(overview.schemaMap) : ""}
  `;
}

function renderIntegrityCard({ integrity }, { checking, checkError }, readOnly) {
  const result = checking || checkError ? null : integrity;
  let badge = renderStatusBadge("Not checked");
  if (checking) badge = renderStatusBadge("Checking…", "primary");
  else if (checkError) badge = renderStatusBadge("Check failed", "attention");
  else if (result?.ok === true) badge = renderStatusBadge("Passed", "success");
  else if (result?.ok === false) badge = renderStatusBadge("Issues found", "attention");

  return `
    <section class="shell-section" data-overview-integrity tabindex="-1" aria-labelledby="overview-integrity-title">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/10 bg-surface-container-highest px-4 py-2">
        <h2 id="overview-integrity-title" class="text-[10px] font-bold uppercase tracking-[0.25em]">SQLite integrity_check</h2>
        ${readOnly == null ? "" : renderStatusBadge(readOnly ? "READ_ONLY" : "READ_WRITE", readOnly ? "muted" : "primary")}
      </div>
      <div class="space-y-3 p-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-wrap items-center gap-2 text-xs" role="status" aria-atomic="true">
            ${badge}
            ${result?.checkedAt ? `
              <span>Last checked <time datetime="${escapeHtml(result.checkedAt)}">${escapeHtml(formatDateTime(result.checkedAt))}</time></span>
            ` : ""}
          </div>
          <button class="standard-button" data-action="run-integrity-check" type="button"
                  aria-describedby="overview-integrity-scope" ${checking ? 'disabled aria-busy="true"' : ''}>Run integrity check</button>
        </div>
        <p id="overview-integrity-scope" class="text-xs leading-5 text-on-surface-variant">
          Checks the database file and its indexes for corruption. Large files can take a while.
        </p>
        ${!checking && checkError ? `<p class="break-words text-sm text-error" role="alert">${escapeHtml(checkError.message)}</p>` : ""}
        ${result?.ok === false && result.messages?.length ? `
          <ul class="custom-scrollbar max-h-44 list-disc space-y-1 overflow-auto pl-5 font-mono text-xs text-error"
              tabindex="0" aria-label="SQLite integrity check findings">
            ${result.messages.map(message => `<li class="whitespace-pre-wrap break-words">${escapeHtml(message)}</li>`).join("")}
          </ul>
        ` : ""}
      </div>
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
  const readOnly = state.connections.active?.readOnly;

  return {
    main: `
      <section class="view-surface min-h-full bg-surface-container">
        <div class="view-frame mx-auto max-w-7xl space-y-8">
          ${renderPageHeader({
            title: "DATABASE_OVERVIEW",
            subtitle: state.connections.active
              ? `System Registry: ${state.connections.active.label ?? "ACTIVE_SQLITE_DB"}`
              : "System Registry: NO_ACTIVE_DATABASE",
            actions: `
              <button
                class="signature-button"
                data-action="navigate"
                data-to="/editor"
                type="button"
              >
                <span class="material-symbols-outlined text-sm">terminal</span>
                Run Query
              </button>
            `,
          })}

          ${
            state.overview.loading && !overview
              ? `
                <div class="flex min-h-[280px] items-center justify-center border border-outline-variant/10 bg-surface-container-low">
                  <div class="text-center text-on-surface-variant/40">
                    <span class="material-symbols-outlined mb-3 text-4xl">progress_activity</span>
                    <p class="font-mono text-[10px] uppercase tracking-[0.22em]">LOADING_OVERVIEW</p>
                  </div>
                </div>
              `
              : state.overview.error
                ? state.connections.active
                  ? `<div class="space-y-4 p-4">
                      <p role="alert">${escapeHtml(state.overview.error.message ?? "Could not load the database overview.")}</p>
                      <button class="standard-button" data-action="refresh-view" type="button">Retry</button>
                    </div>`
                  : renderMissingDatabase()
                : overview
                  ? `
                      ${renderOverviewMetrics(overview)}
                      <div class="grid grid-cols-1 gap-6 xl:grid-cols-3">
                        <div class="min-w-0 space-y-6 xl:col-span-2">
                          ${renderIntegrityCard(overview, state.overview, readOnly)}
                          ${renderOverviewDetails(overview, state.overview, state.connections.active?.id)}
                        </div>
                        <div class="min-w-0">
                          ${renderOperationalSurface(overview)}
                        </div>
                      </div>
                    `
                  : renderMissingDatabase()
          }
        </div>
      </section>
    `,
    panel: "",
  };
}
