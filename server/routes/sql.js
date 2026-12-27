const express = require("express");
const { DatabaseRequiredError, route, successResponse } = require("../utils/errors");

function parseBooleanFlag(value) {
  if (typeof value === "boolean") {
    return value;
  }

  const normalized = String(value ?? "")
    .trim()
    .toLowerCase();

  return ["1", "true", "yes", "on"].includes(normalized);
}

function parseListLimit(value, fallback = 30, max = 100) {
  const numericValue = Number(value);

  if (!Number.isFinite(numericValue) || numericValue < 1) {
    return fallback;
  }

  return Math.min(max, Math.round(numericValue));
}

function parseOffset(value) {
  const numericValue = Number(value);

  if (!Number.isFinite(numericValue) || numericValue < 0) {
    return 0;
  }

  return Math.round(numericValue);
}

function getActiveDatabaseKey(connectionManager) {
  return connectionManager.getActiveConnection()?.id ?? null;
}

function requireActiveDatabaseKey(connectionManager) {
  const databaseKey = getActiveDatabaseKey(connectionManager);

  if (!databaseKey) {
    throw new DatabaseRequiredError();
  }

  return databaseKey;
}

function createSqlRouter({ appStateStore, chartImageService, connectionManager, sqlExecutor }) {
  const router = express.Router();

  router.post(
    "/execute",
    route(async (req, res) => {
      const result = await sqlExecutor.execute(req.body?.sql, { resultMode: "editor" });
      res.json(
        successResponse({
          message: "SQL executed successfully.",
          data: result,
          metadata: { transactionId: sqlExecutor.transactionId ?? null },
          warnings: result.warnings,
          timingMs: result.timingMs,
        })
      );
    })
  );

  router.post(
    "/transaction",
    route(async (req, res) => {
      const result = await sqlExecutor.finishTransaction(req.body ?? {});
      res.json(
        successResponse({
          message: req.body.action === "commit" ? "Transaction committed." : "Transaction rolled back.",
          data: result,
          metadata: { transactionId: sqlExecutor.transactionId },
          warnings: result.warnings,
          timingMs: result.timingMs,
        })
      );
    })
  );

  router.get(
    "/history",
    route((req, res) => {
      const databaseKey = requireActiveDatabaseKey(connectionManager);
      const tab = String(req.query.tab ?? "recent").trim().toLowerCase();
      const options = {
        databaseKey,
        limit: parseListLimit(req.query.limit, 30, 100),
        offset: parseOffset(req.query.offset),
        search: String(req.query.search ?? ""),
        queryType: String(req.query.queryType ?? "").trim() || null,
        onlySaved: parseBooleanFlag(req.query.onlySaved),
        onlyFavorites: parseBooleanFlag(req.query.onlyFavorites),
      };
      const result =
        tab === "failed"
          ? appStateStore.getFailedQueries(options)
          : appStateStore.getRecentQueries({
              ...options,
              onlySaved: tab === "saved" ? true : options.onlySaved,
              onlyUnsaved: tab === "unsaved",
            });

      res.json(
        successResponse({
          data: result,
          metadata: {
            databaseKey,
            tab,
          },
        })
      );
    })
  );

  router.delete(
    "/history",
    route((req, res) => {
      const databaseKey = requireActiveDatabaseKey(connectionManager);
      const charts = appStateStore.getQueryHistoryChartsForDatabase(databaseKey, { onlyUnsaved: true });
      const deletedCount = appStateStore.clearRecentQueryHistoryForDatabase(databaseKey);

      charts.forEach((chart) => chartImageService?.deleteChartImage(databaseKey, chart.id));

      res.json(
        successResponse({
          message: deletedCount
            ? "Recent query history cleared for the active database. Saved queries were kept."
            : "No non-saved query history was found for the active database.",
          data: {
            deletedCount,
          },
          metadata: {
            databaseKey,
          },
        })
      );
    })
  );

  router.get(
    "/history/:historyId/runs",
    route((req, res) => {
      const databaseKey = requireActiveDatabaseKey(connectionManager);
      res.json(
        successResponse({
          data: appStateStore.getQueryRunsByHistoryId(
            req.params.historyId,
            parseListLimit(req.query.limit, 8, 50),
            databaseKey
          ),
          metadata: { databaseKey },
        })
      );
    })
  );

  router.patch(
    "/history/:historyId/favorite",
    route((req, res) => {
      const nextValue = parseBooleanFlag(req.body?.value);
      const databaseKey = requireActiveDatabaseKey(connectionManager);
      res.json(
        successResponse({
          message: nextValue ? "Query favorited." : "Query removed from favorites.",
          data: appStateStore.toggleFavorite(req.params.historyId, nextValue, databaseKey),
          metadata: { databaseKey },
        })
      );
    })
  );

  router.patch(
    "/history/:historyId/saved",
    route((req, res) => {
      const nextValue = parseBooleanFlag(req.body?.value);
      const databaseKey = requireActiveDatabaseKey(connectionManager);
      res.json(
        successResponse({
          message: nextValue ? "Query saved." : "Query removed from saved queries.",
          data: appStateStore.toggleSaved(req.params.historyId, nextValue, databaseKey),
          metadata: { databaseKey },
        })
      );
    })
  );

  router.patch(
    "/history/:historyId/title",
    route((req, res) => {
      const databaseKey = requireActiveDatabaseKey(connectionManager);
      res.json(
        successResponse({
          message: "Query title updated.",
          data: appStateStore.renameQuery(req.params.historyId, req.body?.title, databaseKey),
          metadata: { databaseKey },
        })
      );
    })
  );

  router.patch(
    "/history/:historyId/notes",
    route((req, res) => {
      const databaseKey = requireActiveDatabaseKey(connectionManager);
      res.json(
        successResponse({
          message: "Query notes updated.",
          data: appStateStore.updateQueryNotes(req.params.historyId, req.body?.notes, databaseKey),
          metadata: { databaseKey },
        })
      );
    })
  );

  router.delete(
    "/history/:historyId",
    route((req, res) => {
      const databaseKey = requireActiveDatabaseKey(connectionManager);
      const query = appStateStore.getQueryHistoryItemById(req.params.historyId, databaseKey);
      const charts = appStateStore.getQueryHistoryChartsByHistoryId(query.id);
      appStateStore.deleteQueryHistoryItem(req.params.historyId, databaseKey);
      charts.forEach((chart) => chartImageService?.deleteChartImage(databaseKey, chart.id));
      res.json(
        successResponse({
          message: "Query history item deleted.",
          data: {
            id: Number(req.params.historyId),
          },
          metadata: { databaseKey },
        })
      );
    })
  );

  router.get(
    "/history/:historyId",
    route((req, res) => {
      const databaseKey = requireActiveDatabaseKey(connectionManager);
      res.json(
        successResponse({
          data: appStateStore.getQueryHistoryItemById(req.params.historyId, databaseKey),
          metadata: { databaseKey },
        })
      );
    })
  );

  return router;
}

module.exports = {
  createSqlRouter,
};
