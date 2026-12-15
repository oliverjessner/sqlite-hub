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
  const connectionManager = new ConnectionManager({ appStateStore });

  function close() {
    try {
      connectionManager.closeCurrent();
    } finally {
      if (appStateStore.db.open) appStateStore.db.close();
    }
  }

  try {
    const services = createServices({ appStateStore, connectionManager });
    connectionManager.initialize();
    const app = createApp(services);
    return { app, services, close };
  } catch (error) {
    close();
    throw error;
  }
}

module.exports = { createRuntime };
