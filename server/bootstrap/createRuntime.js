const path = require("node:path");
const { ConnectionManager } = require("../services/sqlite/connectionManager");
const { AppStateStore } = require("../services/storage/appStateStore");
const { resolveAppStatePaths } = require("../utils/appPaths");
const { createApp } = require("./createApp");
const { createServices } = require("./createServices");

const PACKAGE_ROOT = path.resolve(__dirname, "../..");

function createRuntime(paths = resolveAppStatePaths(PACKAGE_ROOT)) {
  const appStateStore = new AppStateStore(paths.appStateDbPath, {
    legacyFilePath: paths.legacyStatePath,
    legacyDatabasePaths: paths.legacyDatabasePaths,
  });
  let services;
  const connectionManager = new ConnectionManager({
    appStateStore,
    shouldFailFast: () => services?.queryWorker.busy || services?.overviewService.busy ||
      services?.tableAdvisorJobs.isReading(connectionManager.activeSession?.fileId) ||
      services?.backupService.diffJobs.isReading(connectionManager.activeSession?.fileId) ||
      services?.browseJobs.isReading(connectionManager.activeSession?.fileId),
    assertCanSwitch: () => services?.queryWorker.assertCanSwitch(),
  });

  function close() {
    services?.databaseDiscoveryService.dispose();
    try {
      connectionManager.closeCurrent();
    } finally {
      if (appStateStore.db.open) appStateStore.db.close();
    }
    return Promise.all([
      services?.queryWorker.close(), services?.overviewService.close(),
      services?.tableAdvisorJobs.close(), services?.browseJobs.close(),
      services?.backupService.diffJobs.close(),
    ]);
  }

  try {
    services = createServices({ appStateStore, connectionManager });
    connectionManager.initialize();
    const app = createApp(services);
    return { app, services, close };
  } catch (error) {
    close();
    throw error;
  }
}

module.exports = { createRuntime };
