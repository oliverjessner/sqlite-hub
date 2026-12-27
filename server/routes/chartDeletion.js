const { AppError, DatabaseRequiredError, route, successResponse } = require("../utils/errors");

// Use the same selection for the warning and the actual deletion, including Clear Recent.
function registerChartDeletion(router, path, { appStateStore, connectionManager, getCharts, remove }) {
  function resolveTarget(req) {
    const databaseKey = connectionManager.getActiveConnection()?.id;
    if (!databaseKey) throw new DatabaseRequiredError();
    const charts = getCharts(databaseKey, req.params);
    const impact = () => appStateStore.getChartDeletionImpact(
      databaseKey, charts, JSON.stringify([path, req.params])
    );
    return { databaseKey, charts, impact };
  }

  router.get(`${path}/deletion-impact`, route((req, res) => {
    const { databaseKey, impact } = resolveTarget(req);
    const data = impact();
    res.set({ "Cache-Control": "no-store", ETag: `"${data.token}"` });
    res.json(successResponse({ data, metadata: { databaseKey } }));
  }));

  router.delete(path, route((req, res) => {
    const { databaseKey, charts, impact } = resolveTarget(req);
    // Older API clients can still delete directly. The UI always supplies the reviewed version.
    const expected = req.get("If-Match");
    if (expected !== undefined && expected !== `"${impact().token}"`) {
      throw new AppError("The affected charts or documents changed. Review the updated list before deleting.", 412, {
        code: "CHART_IMPACT_CHANGED",
      });
    }

    const result = remove(databaseKey, charts, req.params);
    res.json(successResponse({ ...result, metadata: { databaseKey } }));
  }));
}

module.exports = { registerChartDeletion };
