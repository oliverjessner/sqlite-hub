const { createBackupsRouter } = require("./backups");
const { createChartsRouter } = require("./charts");
const { createConnectionsRouter } = require("./connections");
const { createDataRouter } = require("./data");
const { createDocumentsRouter } = require("./documents");
const { createExportRouter } = require("./export");
const { createExternalApiRouter } = require("./externalApi");
const { createLogsRouter } = require("./logs");
const { createMediaTaggingRouter } = require("./mediaTagging");
const { createOverviewRouter } = require("./overview");
const { createSettingsRouter } = require("./settings");
const { createSqlRouter } = require("./sql");
const { createStructureRouter } = require("./structure");
const { createTableDesignerRouter } = require("./tableDesigner");
const { createTextToStructRouter } = require("./textToStruct");

function registerApiRoutes(app, services) {
  const { appStateStore, connectionManager, apiTokenService, databaseCommandService } = services;

  // auth: public liveness route for local CLI and browser startup checks.
  app.get("/api/health", (req, res) => {
    res.json({
      success: true,
      message: "SQLite Hub backend is running.",
      data: { connected: Boolean(connectionManager.getActiveConnection()) },
      metadata: {},
      warnings: [],
    });
  });

  app.use("/api/connections", createConnectionsRouter(services));
  app.use("/api/backups", createBackupsRouter(services));
  app.use("/api/db", createOverviewRouter(services));
  app.use("/api/sql", createSqlRouter(services));
  app.use("/api/charts", createChartsRouter(services));
  app.use("/api/structure", createStructureRouter(services));
  app.use("/api/data", createDataRouter(services));
  app.use("/api/table-designer", createTableDesignerRouter(services));
  app.use("/api/media-tagging", createMediaTaggingRouter(services));
  app.use("/api/settings", createSettingsRouter({
    appStateStore,
    connectionManager,
    tokenService: apiTokenService,
  }));
  app.use("/api/export", createExportRouter(services));
  app.use("/api/documents", createDocumentsRouter(services));
  app.use("/api/logs", createLogsRouter(services));
  app.use("/api/text-to-struct", createTextToStructRouter(services));
  app.use("/api/v1", createExternalApiRouter({
    databaseService: databaseCommandService,
    queryService: services.queryWorker,
    tokenService: apiTokenService,
    appStateStore,
  }));
}

module.exports = { registerApiRoutes };
