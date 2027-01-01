const { AppError, DatabaseRequiredError, route, successResponse } = require("../utils/errors");

function registerDeletion(router, path, { connectionManager, preview, remove }) {
  function activeKey() {
    const databaseKey = connectionManager.getActiveConnection()?.id;
    if (!databaseKey) throw new DatabaseRequiredError();
    return databaseKey;
  }

  router.get(`${path}/deletion-impact`, route((req, res) => {
    const databaseKey = activeKey();
    const data = preview(databaseKey, req.params);
    res.set({ "Cache-Control": "no-store", ETag: `"${data.token}"` });
    res.json(successResponse({ data, metadata: { databaseKey } }));
  }));

  router.delete(path, route((req, res) => {
    const databaseKey = activeKey();
    // Older API clients can still delete directly. The UI always supplies the reviewed version.
    const expected = req.get("If-Match");
    const checkImpact = expected === undefined ? null : impact => {
      if (expected !== `"${impact.token}"`) {
        const message = impact.queryCount === undefined
          ? "The affected charts changed. Review the updated list before deleting."
          : "The history changed. Review the updated counts before deleting.";
        throw new AppError(message, 412, { code: "CHART_IMPACT_CHANGED" });
      }
    };
    const result = remove(databaseKey, req.params, checkImpact);
    res.json(successResponse({ ...result, metadata: { databaseKey } }));
  }));
}

function registerChartDeletion(router, path, { appStateStore, connectionManager, getCharts, remove }) {
  const impact = (key, params, charts) => appStateStore.getChartDeletionImpact(key, charts, JSON.stringify([path, params]));
  registerDeletion(router, path, {
    connectionManager,
    preview: (key, params) => impact(key, params, getCharts(key, params)),
    remove(key, params, checkImpact) {
      const charts = getCharts(key, params);
      checkImpact?.(impact(key, params, charts));
      return remove(key, charts, params);
    },
  });
}

module.exports = { registerChartDeletion, registerDeletion };
