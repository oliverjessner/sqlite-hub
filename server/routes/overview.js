const express = require("express");
const { route, successResponse } = require("../utils/errors");

function createOverviewRouter({ overviewService }) {
  const router = express.Router();

  router.get(
    "/overview",
    route((req, res) => {
      const data = overviewService.getSummary();
      res.json(
        successResponse({
          data,
          readOnly: data.connection.readOnly,
          warnings: data.warnings,
        })
      );
    })
  );

  router.get(
    "/overview/metadata",
    route((req, res) => {
      const data = overviewService.getMetadata();
      res.json(successResponse({ data, readOnly: data.connection.readOnly }));
    })
  );

  router.get(
    "/overview/details",
    route(async (req, res) => {
      const data = await overviewService.read(req.query.overviewId, "details");
      res.json(successResponse({ data, warnings: data.warnings }));
    })
  );

  router.get(
    "/overview/integrity",
    route(async (req, res) => {
      const data = await overviewService.getIntegrity(req.query.overviewId);
      res.json(successResponse({ data }));
    })
  );

  router.post(
    "/overview/integrity",
    route(async (req, res) => {
      const data = await overviewService.read(req.body?.overviewId, "integrity");
      res.json(successResponse({ data }));
    })
  );

  router.get(
    "/status",
    route((req, res) => {
      const data = overviewService.getStatus();
      res.json(
        successResponse({
          data,
          readOnly: data.readOnly,
        })
      );
    })
  );

  router.post(
    "/overview/open-in-finder",
    route(async (req, res) => {
      await overviewService.revealActiveDatabaseInFinder();
      res.json(
        successResponse({
          message: "Database file revealed in Finder.",
        })
      );
    })
  );

  return router;
}

module.exports = {
  createOverviewRouter,
};
