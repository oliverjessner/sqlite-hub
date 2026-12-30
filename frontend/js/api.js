import { downloadBlob } from "./utils/download.js";

function requestError(response, message, error = {}, warnings = []) {
  const diagnostics = { ...error.diagnostics };
  const requestId = response?.headers.get("x-request-id");
  if (requestId) diagnostics.requestId ??= requestId;
  return Object.assign(new Error(message), {
    status: response?.status ?? 0,
    code: typeof error.code === "string" && error.code ? error.code : "REQUEST_FAILED",
    details: error.details ?? null,
    sqliteCode: typeof error.sqliteCode === "string" ? error.sqliteCode : null,
    warnings: Array.isArray(warnings) ? warnings : [],
    diagnostics,
  });
}

function networkError(response) {
  return requestError(response, "Could not connect to SQLite Hub. Check that the server is running.", {
    code: "NETWORK_ERROR",
    diagnostics: { category: "network", hint: "Check for changes before trying again." },
  });
}

function unexpectedResponse(response) {
  return requestError(response, "SQLite Hub returned an unexpected response.", {
    code: "INVALID_RESPONSE",
    diagnostics: { category: "response", hint: "Check the server connection and verify any changes before trying again." },
  });
}

async function parseResponse(response, validateData) {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw unexpectedResponse(response);
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    throw error instanceof SyntaxError ? unexpectedResponse(response) : networkError(response);
  }

  if (payload?.success === false) {
    const message = [payload.message, payload.error?.message].find(
      value => typeof value === "string" && value.trim()
    );
    throw requestError(response, message || "Request failed.", payload.error ?? {}, payload.warnings);
  }
  if (!response.ok || payload?.success !== true || (validateData && !validateData(payload.data))) {
    throw unexpectedResponse(response);
  }
  return payload;
}

async function fetchResponse(path, options) {
  const init = {
    method: options.method ?? "GET",
    ...(options.signal ? { signal: options.signal } : {}),
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  };
  try {
    return await fetch(path, init);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw networkError();
  }
}

async function request(path, options = {}) {
  return parseResponse(await fetchResponse(path, options), options.validateData);
}

async function download(path, options = {}) {
  const response = await fetchResponse(path, options);
  const disposition = response.headers.get("content-disposition") ?? "";
  // JSON exports are attachments too. Only parse the API envelope for non-file responses.
  if (!response.ok || !/^attachment\b/i.test(disposition)) {
    return parseResponse(response, () => false);
  }

  let blob;
  try {
    blob = await response.blob();
  } catch {
    throw networkError(response);
  }
  const match = disposition.match(/filename="([^"]+)"/i);
  const filename = String(options.filename ?? "").trim() || match?.[1] || options.fallbackFilename || "export.csv";
  return downloadBlob(blob, filename);
}

export function getHealth() {
  return request("/api/health");
}

export function convertTextToStruct(payload) {
  return request("/api/text-to-struct/convert", {
    method: "POST",
    body: payload,
  });
}

export function getRecentConnections() {
  return request("/api/connections/recent");
}

export function getConnectionTags() {
  return request("/api/connections/tags");
}

export function getActiveConnection() {
  return request("/api/connections/active");
}

export function openConnection(payload) {
  return request("/api/connections/open", {
    method: "POST",
    body: payload,
  });
}

export function createConnection(payload) {
  return request("/api/connections/create", {
    method: "POST",
    body: payload,
  });
}

export function chooseOpenDatabasePath() {
  return request("/api/connections/choose-open-path", {
    method: "POST",
  });
}

export function chooseCreateDatabasePath() {
  return request("/api/connections/choose-create-path", {
    method: "POST",
  });
}

export function chooseDiscoveryDirectory() {
  return request("/api/connections/choose-directory", { method: "POST" });
}

export function getDatabaseDiscoveryLocations() {
  return request("/api/connections/discovery/locations");
}

export function startDatabaseDiscovery(payload) {
  return request("/api/connections/discovery/scan", { method: "POST", body: payload });
}

export function getDatabaseDiscoveryScan(sessionId, offset, signal) {
  return request(`/api/connections/discovery/scan/${encodeURIComponent(sessionId)}?offset=${offset}&limit=200`, { signal });
}

export function cancelDatabaseDiscoveryScan(sessionId, offset) {
  return request(`/api/connections/discovery/scan/${encodeURIComponent(sessionId)}/cancel?offset=${offset}&limit=200`, { method: "POST" });
}

export function previewDiscoveredDatabase(sessionId, resultId) {
  return request(`/api/connections/discovery/scan/${encodeURIComponent(sessionId)}/preview/${encodeURIComponent(resultId)}`);
}

export function importDiscoveredDatabases(sessionId, resultIds) {
  return request(`/api/connections/discovery/scan/${encodeURIComponent(sessionId)}/import`, {
    method: "POST",
    body: { resultIds },
  });
}

export function revealDiscoveredDatabase(sessionId, resultId) {
  return request(`/api/connections/discovery/scan/${encodeURIComponent(sessionId)}/reveal/${encodeURIComponent(resultId)}`, { method: "POST" });
}

export function importSql(payload) {
  return request("/api/connections/import-sql", {
    method: "POST",
    body: payload,
  });
}

export function previewImportSql(payload) {
  return request("/api/connections/import-sql/preview", {
    method: "POST",
    body: payload,
  });
}

export function selectActiveConnection(id) {
  return request("/api/connections/select-active", {
    method: "POST",
    body: { id },
  });
}

export function removeRecentConnection(id) {
  return request(`/api/connections/recent/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function updateRecentConnection(id, payload) {
  return request(`/api/connections/recent/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: payload,
  });
}

export function createActiveConnectionBackup() {
  return request("/api/connections/backup-active", {
    method: "POST",
  });
}

export function getBackups(options = {}) {
  const params = new URLSearchParams();

  if (options.all) {
    params.set("all", "true");
  }

  const query = params.toString();
  return request(`/api/backups${query ? `?${query}` : ""}`);
}

function backupSessionHeaders(sessionId) {
  return sessionId ? { "X-Database-Session": sessionId } : {};
}

export function getLatestVerifiedBackup(connectionId, sessionId) {
  return request(`/api/backups/latest-verified?connectionId=${encodeURIComponent(connectionId)}`, {
    headers: backupSessionHeaders(sessionId),
    validateData: data => data === null || (data?.id != null && typeof data.createdAt === "string"),
  });
}

export function getBackup(backupId) {
  return request(`/api/backups/${encodeURIComponent(backupId)}`);
}

export async function getBackupDiff(backupId, options = {}) {
  const params = new URLSearchParams();

  if (options.onProgress) params.set("stream", "1");
  if (options.connectionId) params.set("connectionId", options.connectionId);
  if (options.sampleLimit !== undefined) {
    params.set("sampleLimit", String(options.sampleLimit));
  }

  const query = params.toString();
  const path = `/api/backups/${encodeURIComponent(backupId)}/diff${query ? `?${query}` : ""}`;
  const response = await fetchResponse(path, { signal: options.signal, headers: backupSessionHeaders(options.sessionId) });
  if (!response.ok || !options.onProgress || response.headers.get("content-type")?.includes("application/json")) {
    return parseResponse(response);
  }
  const data = await readDataStream(response, options.signal, event => {
    if (!event?.progress) throw unexpectedResponse(response);
    options.onProgress(event.progress);
  });
  return { data };
}

export function createBackup(payload = {}, sessionId) {
  return request("/api/backups", {
    method: "POST",
    headers: backupSessionHeaders(sessionId),
    body: payload,
  });
}

export function updateBackup(backupId, payload = {}) {
  return request(`/api/backups/${encodeURIComponent(backupId)}`, {
    method: "PATCH",
    body: payload,
  });
}

export function restoreBackup(backupId, sessionId) {
  return request(`/api/backups/${encodeURIComponent(backupId)}/restore`, {
    method: "POST",
    headers: backupSessionHeaders(sessionId),
  });
}

export function verifyBackup(backupId) {
  return request(`/api/backups/${encodeURIComponent(backupId)}/verify`, {
    method: "POST",
  });
}

export function deleteBackup(backupId) {
  return request(`/api/backups/${encodeURIComponent(backupId)}`, {
    method: "DELETE",
  });
}

export function downloadBackup(backupId) {
  return download(`/api/backups/${encodeURIComponent(backupId)}/download`, {
    fallbackFilename: "backup.sqlite",
  });
}

export function getOverview() {
  return request("/api/db/overview");
}

export function getDatabaseMetadata() {
  return request("/api/db/overview/metadata");
}

export function getOverviewDetails(overviewId) {
  return request(`/api/db/overview/details?overviewId=${encodeURIComponent(overviewId)}`);
}

export function getOverviewIntegrity(overviewId) {
  return request(`/api/db/overview/integrity?overviewId=${encodeURIComponent(overviewId)}`);
}

export function runIntegrityCheck(overviewId) {
  return request("/api/db/overview/integrity", { method: "POST", body: { overviewId } });
}

export function openOverviewInFinder() {
  return request("/api/db/overview/open-in-finder", {
    method: "POST",
  });
}

export function getDbStatus() {
  return request("/api/db/status");
}

export function getLogs(options = {}) {
  const params = new URLSearchParams();

  [
    "kind",
    "range",
    "actor",
    "status",
    "queryType",
    "destructive",
    "from",
    "to",
    "snapshot",
    "connectionId",
    "search",
    "limit",
    "offset",
  ].forEach((key) => {
    const value = options[key];

    if (value !== undefined && value !== null && value !== "") {
      params.set(key, String(value));
    }
  });

  const query = params.toString();
  return request(`/api/logs${query ? `?${query}` : ""}`);
}

export function executeSql(sql) {
  return request("/api/sql/execute", {
    method: "POST",
    body: { sql },
    validateData: data =>
      Array.isArray(data?.statements) &&
      data.statements.every(statement => statement && typeof statement === "object") &&
      Array.isArray(data.rows ?? []) &&
      Array.isArray(data.columns ?? []),
  });
}

export function resolveTransaction(action, connectionId, transactionId) {
  return request("/api/sql/transaction", {
    method: "POST",
    body: { action, connectionId, transactionId },
  });
}

export function getQueryHistory(options = {}) {
  const params = new URLSearchParams();

  if (options.tab) {
    params.set("tab", String(options.tab));
  }

  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }

  if (options.offset !== undefined) {
    params.set("offset", String(options.offset));
  }

  if (options.search) {
    params.set("search", String(options.search));
  }

  if (options.queryType) {
    params.set("queryType", String(options.queryType));
  }

  if (options.onlySaved) {
    params.set("onlySaved", "true");
  }

  if (options.onlyFavorites) {
    params.set("onlyFavorites", "true");
  }

  const query = params.toString();
  return request(`/api/sql/history${query ? `?${query}` : ""}`);
}

function deletionTarget(path) {
  return {
    preview: () => request(`${path}/deletion-impact`, {
      validateData: data => Number.isSafeInteger(data?.chartCount) && data.chartCount >= 0 &&
        Array.isArray(data.documents) && data.documents.every(doc => typeof doc?.filename === "string") &&
        typeof data.token === "string" && data.token.length > 0,
    }),
    remove: token => request(path, { method: "DELETE", headers: { "If-Match": `"${token}"` } }),
  };
}

export const recentHistoryDeletion = deletionTarget("/api/sql/history");

export function getQueryHistoryItem(historyId) {
  return request(`/api/sql/history/${encodeURIComponent(historyId)}`);
}

export function getChartsQueryHistory() {
  return request("/api/charts/query-history");
}

export function getChartsQueryHistoryDetail(historyId) {
  return request(`/api/charts/query-history/${encodeURIComponent(historyId)}`);
}

export function getQueryHistoryCharts() {
  return request("/api/charts");
}

export function executeChartsQueryHistory(historyId) {
  return request(`/api/charts/query-history/${encodeURIComponent(historyId)}/execute`, {
    method: "POST",
  });
}

export function createQueryHistoryChart(payload) {
  return request("/api/charts", {
    method: "POST",
    body: payload,
  });
}

export function updateQueryHistoryChart(chartId, payload) {
  return request(`/api/charts/${encodeURIComponent(chartId)}`, {
    method: "PATCH",
    body: payload,
  });
}

export function publishQueryHistoryChartPng(chartId, png) {
  return request(`/api/charts/${encodeURIComponent(chartId)}/png`, {
    method: "POST",
    body: { png },
  });
}

export function chartDeletion(chartId) {
  return deletionTarget(`/api/charts/${encodeURIComponent(chartId)}`);
}

export function getQueryHistoryRuns(historyId, options = {}) {
  const params = new URLSearchParams();

  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }

  const query = params.toString();

  return request(
    `/api/sql/history/${encodeURIComponent(historyId)}/runs${query ? `?${query}` : ""}`
  );
}

export function toggleQueryHistorySaved(historyId, value) {
  return request(`/api/sql/history/${encodeURIComponent(historyId)}/saved`, {
    method: "PATCH",
    body: { value },
  });
}

export function renameQueryHistoryItem(historyId, title) {
  return request(`/api/sql/history/${encodeURIComponent(historyId)}/title`, {
    method: "PATCH",
    body: { title },
  });
}

export function updateQueryHistoryNotes(historyId, notes) {
  return request(`/api/sql/history/${encodeURIComponent(historyId)}/notes`, {
    method: "PATCH",
    body: { notes },
  });
}

export function queryHistoryDeletion(historyId) {
  return deletionTarget(`/api/sql/history/${encodeURIComponent(historyId)}`);
}

export function getStructureOverview() {
  return request("/api/structure");
}

export function getStructureDetail(tableName) {
  return request(`/api/structure/${encodeURIComponent(tableName)}`);
}

export function generateStructureTypes(tableName, payload = {}) {
  return request(`/api/structure/${encodeURIComponent(tableName)}/types`, {
    method: "POST",
    body: payload,
  });
}

export function getTableDesignerOverview() {
  return request("/api/table-designer");
}

export function getTableDesignerTable(tableName) {
  return request(`/api/table-designer/${encodeURIComponent(tableName)}`);
}

export function saveTableDesignerDraft(payload) {
  const { draft } = payload;
  if (draft?.importFormat === "duplicate") {
    // The preview is derived from these rows and may contain large literals.
    // A schema-only save needs no row data.
    payload = { ...payload, draft: {
      ...draft, sqlPreview: undefined, importRows: draft.fillImportedRows ? draft.importRows : [],
    } };
  }
  return request("/api/table-designer/save", {
    method: "POST",
    body: payload,
  });
}

export function validateTableDesignerCheck(payload) {
  return request("/api/table-designer/validate-check", {
    method: "POST",
    body: payload,
  });
}

export function getMediaTaggingState() {
  return request("/api/media-tagging");
}

export function previewMediaTaggingConfig(payload) {
  return request("/api/media-tagging/preview", {
    method: "POST",
    body: payload,
  });
}

export function saveMediaTaggingConfig(payload) {
  return request("/api/media-tagging/config", {
    method: "POST",
    body: payload,
  });
}

export function createMediaTaggingTagTable(payload) {
  return request("/api/media-tagging/tag-table/create", {
    method: "POST",
    body: payload,
  });
}

export function createMediaTaggingMappingTable(payload) {
  return request("/api/media-tagging/mapping-table/create", {
    method: "POST",
    body: payload,
  });
}

export function createMediaTag(payload) {
  return request("/api/media-tagging/tags", {
    method: "POST",
    body: payload,
  });
}

export function deleteMediaTag(payload) {
  return request("/api/media-tagging/tags/delete", {
    method: "POST",
    body: payload,
  });
}

export function applyMediaTagging(payload) {
  return request("/api/media-tagging/apply", {
    method: "POST",
    body: payload,
  });
}

export function skipMediaTagging(payload) {
  return request("/api/media-tagging/skip", {
    method: "POST",
    body: payload,
  });
}

export function getDataTables() {
  return request("/api/data");
}

export function getDataTable(tableName, options = {}) {
  const params = new URLSearchParams();

  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }

  if (options.offset !== undefined) {
    params.set("offset", String(options.offset));
  }

  if (options.sortColumn) {
    params.set("sortColumn", String(options.sortColumn));
  }

  if (options.sortDirection) {
    params.set("sortDirection", String(options.sortDirection));
  }

  const filterColumn = String(options.filterColumn ?? "").trim();
  const filterValue = String(options.filterValue ?? "");

  if (filterColumn && filterValue.trim()) {
    params.set("filterColumn", filterColumn);
    params.set("filterOperator", String(options.filterOperator ?? "="));
    params.set("filterValue", filterValue);
    if (options.stream) params.set("stream", "1");
  }
  if (options.connectionId) params.set("connectionId", options.connectionId);

  const query = params.toString();
  const path = `/api/data/${encodeURIComponent(tableName)}${query ? `?${query}` : ""}`;
  if (params.has("stream")) return browsePage(path, options.signal);
  return request(path, { signal: options.signal });
}

async function browsePage(path, signal) {
  const response = await fetchResponse(path, { signal });
  // A server from before streaming returns the complete page as JSON.
  if (!response.ok || response.headers.get("content-type")?.includes("application/json")) {
    return parseResponse(response);
  }
  // Resolve as soon as the page arrives. The caller can render and navigate
  // while the same response continues to deliver the matching and total counts.
  return new Promise((resolve, reject) => {
    let receivedPage = false;
    const counts = readDataStream(response, signal, event => {
      if (receivedPage || !Array.isArray(event?.page?.rows)) throw unexpectedResponse(response);
      receivedPage = true;
      resolve({ data: event.page, counts });
    }).then(data => {
      if (!receivedPage || !Number.isInteger(data.rowCount) || !Number.isInteger(data.totalRowCount) ||
          !Number.isInteger(data.pageCount)) throw unexpectedResponse(response);
      return { rowCount: data.rowCount, totalRowCount: data.totalRowCount, pageCount: data.pageCount };
    });
    // Failures before the page reject this request. Later failures belong to counts.
    counts.catch(reject);
  });
}

export function getTableAdvisorSchema(tableName) {
  return request(`/api/data/${encodeURIComponent(tableName)}/advisor`);
}

export async function analyzeTableAdvisor(tableName, body, { signal, onProgress }) {
  const response = await fetchResponse(`/api/data/${encodeURIComponent(tableName)}/advisor`, {
    method: "POST", body, signal,
  });
  if (!response.ok) return parseResponse(response);
  return readDataStream(response, signal, event => {
    if (!event?.progress) throw unexpectedResponse(response);
    onProgress(event.progress);
  });
}

async function readDataStream(response, signal, onEvent) {
  if (!response.headers.get("content-type")?.includes("application/x-ndjson") || !response.body) {
    throw unexpectedResponse(response);
  }

  // Network chunks can split a line, a UTF-8 character, or contain several events.
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw unexpectedResponse(response);
      const lines = (pending + value).split("\n");
      pending = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event?.success === false) throw requestError(response, event.message, event.error, event.warnings);
        if (event?.success === true && event.data) return event.data;
        onEvent(event);
      }
    }
  } catch (error) {
    if (signal?.aborted || error.diagnostics) throw error;
    throw error instanceof SyntaxError ? unexpectedResponse(response) : networkError(response);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function getDataTableRow(tableName, payload) {
  return request(`/api/data/${encodeURIComponent(tableName)}/row`, {
    method: "POST",
    body: payload,
  });
}

export function updateDataTableRow(tableName, payload) {
  return request(`/api/data/${encodeURIComponent(tableName)}/rows`, {
    method: "PATCH",
    body: payload,
  });
}

export function insertDataTableRow(tableName, payload = {}) {
  return request(`/api/data/${encodeURIComponent(tableName)}/rows`, {
    method: "POST",
    body: payload,
  });
}

export function addDataTableColumn(tableName, payload) {
  return request(`/api/data/${encodeURIComponent(tableName)}/columns`, {
    method: "POST",
    body: payload,
  });
}

export function renameDataTableColumn(tableName, columnName, payload) {
  return request(`/api/data/${encodeURIComponent(tableName)}/columns/${encodeURIComponent(columnName)}`, {
    method: "PATCH",
    body: payload,
  });
}

export function deleteDataTableColumn(tableName, columnName) {
  return request(`/api/data/${encodeURIComponent(tableName)}/columns/${encodeURIComponent(columnName)}`, {
    method: "DELETE",
  });
}

export function previewDataTableRowUpdate(tableName, payload) {
  return request(`/api/data/${encodeURIComponent(tableName)}/rows/preview-update`, {
    method: "POST",
    body: payload,
    validateData: data => typeof data?.sql === "string" && data.sql.length > 0 && Array.isArray(data.changes),
  });
}

export function previewSyntheticDataRows(tableName, payload) {
  return request(`/api/data/${encodeURIComponent(tableName)}/generate/preview`, {
    method: "POST",
    body: payload,
  });
}

export function insertSyntheticDataRows(tableName, payload) {
  return request(`/api/data/${encodeURIComponent(tableName)}/generate/insert`, {
    method: "POST",
    body: payload,
  });
}

export function deleteDataTableRow(tableName, payload) {
  return request(`/api/data/${encodeURIComponent(tableName)}/rows`, {
    method: "DELETE",
    body: payload,
  });
}

export function getSettings() {
  return request("/api/settings");
}

export function patchSettings(settings) {
  return request("/api/settings", {
    method: "PATCH",
    body: settings,
  });
}

export function checkAppVersion() {
  return request("/api/settings/version-check");
}

export function getSettingsMcpStatus() {
  return request("/api/settings/mcp");
}

export function createApiToken(name) {
  return request("/api/settings/api-tokens", {
    method: "POST",
    body: { name },
  });
}

export function deleteApiToken(tokenId) {
  return request(`/api/settings/api-tokens/${encodeURIComponent(tokenId)}`, {
    method: "DELETE",
  });
}

const TEXT_EXPORT_EXTENSIONS = {
  csv: "csv",
  tsv: "tsv",
  md: "md",
  json: "json",
  parquet: "parquet",
};

function normalizeTextExportFormat(format) {
  const normalized = String(format ?? "csv").toLowerCase();
  return TEXT_EXPORT_EXTENSIONS[normalized] ? normalized : "csv";
}

export function getQueryDuplicate(sql) {
  return request("/api/export/query.duplicate", { method: "POST", body: { sql } });
}

export function getQueryExport(sql, format = "csv") {
  return request("/api/export/query", {
    method: "POST",
    body: {
      sql,
      format: normalizeTextExportFormat(format),
    },
  });
}

export function downloadQueryExport(sql, format = "csv", options = {}) {
  const normalizedFormat = normalizeTextExportFormat(format);
  const extension = TEXT_EXPORT_EXTENSIONS[normalizedFormat];

  return download(`/api/export/query.${extension}`, {
    method: "POST",
    body: { sql },
    fallbackFilename: `query-results.${extension}`,
    filename: options.filename,
  });
}

export function downloadQueryCsv(sql) {
  return downloadQueryExport(sql, "csv");
}

export function downloadDisplayedParquet({ columns, rows }, filename) {
  return download("/api/export/displayed.parquet", {
    method: "POST",
    body: { columns, rows },
    filename,
    fallbackFilename: "displayed-results.parquet",
  });
}

function tableSelection(tableName, options) {
  return {
    tableName,
    sortColumn: options.sortColumn,
    sortDirection: options.sortDirection,
    filterColumn: options.filterColumn,
    filterOperator: options.filterOperator,
    filterValue: options.filterValue,
  };
}

function buildTableExportBody(tableName, options) {
  return { ...tableSelection(tableName, options), format: normalizeTextExportFormat(options.format) };
}

export function getTableDuplicate(tableName, options = {}) {
  return request("/api/export/table.duplicate", { method: "POST", body: tableSelection(tableName, options) });
}

export function getTableExport(tableName, options = {}) {
  return request("/api/export/table", {
    method: "POST",
    body: buildTableExportBody(tableName, options),
  });
}

export function downloadTableExport(tableName, options = {}) {
  const normalizedFormat = normalizeTextExportFormat(options.format);
  const extension = TEXT_EXPORT_EXTENSIONS[normalizedFormat];

  return download(`/api/export/table.${extension}`, {
    method: "POST",
    body: buildTableExportBody(tableName, { ...options, format: normalizedFormat }),
    fallbackFilename: `${tableName || "table"}.${extension}`,
    filename: options.filename,
  });
}

export function downloadTableCsv(tableName, options = {}) {
  return downloadTableExport(tableName, { ...options, format: "csv" });
}

export function getDocuments() {
  return request("/api/documents");
}

export function createDocument(payload = {}) {
  return request("/api/documents", {
    method: "POST",
    body: payload,
  });
}

export function createDocumentFolder(payload = {}) {
  return request("/api/documents/folders", {
    method: "POST",
    body: payload,
  });
}

export function getDocument(documentId) {
  return request(`/api/documents/${encodeURIComponent(documentId)}`);
}

export function updateDocument(documentId, payload = {}) {
  return request(`/api/documents/${encodeURIComponent(documentId)}`, {
    method: "PATCH",
    body: payload,
  });
}

export function deleteDocument(documentId) {
  return request(`/api/documents/${encodeURIComponent(documentId)}`, {
    method: "DELETE",
  });
}
