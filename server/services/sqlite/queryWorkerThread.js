const { parentPort, workerData } = require("node:worker_threads");
const { ConflictError, mapSqliteError } = require("../../utils/errors");
const { AppStateStore } = require("../storage/appStateStore");
const { DatabaseCommandService } = require("../databaseCommandService");
const { ConnectionManager } = require("./connectionManager");
const { SqlExecutor } = require("./sqlExecutor");
const { ExportService } = require("./exportService");

const appStateStore = new AppStateStore(workerData.statePath, { alreadyInitialized: true });
const connectionManager = new ConnectionManager({ appStateStore });
const sqlExecutor = new SqlExecutor({ connectionManager, appStateStore });
const exportService = new ExportService({ connectionManager, appStateStore, sqlExecutor });

function assertSameTarget(target, connection) {
  if (target?.id !== connection.id || target.path !== connection.filePath || target.readOnly !== connection.readOnly) {
    throw new ConflictError("The database changed while the query was queued.");
  }
}

function execute({ operation, connection, args }) {
  if (operation === "release") return connectionManager.closeCurrent();

  if (["executeRawQuery", "executeSavedQuery", "exportSavedQuery"].includes(operation)) {
    // API commands use independent connections, never the editor's open transaction.
    const target = appStateStore.getRecentConnection(connection.id);
    assertSameTarget(target, connection);
    const databaseService = new DatabaseCommandService({ appStateStore, pinnedConnection: target });
    return databaseService[operation](connection.id, ...args);
  }

  // Keep the editor's transaction, temp schema, PRAGMAs and attachments across requests.
  const active = connectionManager.getActiveConnection();
  if (active) {
    assertSameTarget(active, connection);
  } else {
    connectionManager.openConnection({ ...connection, makeActive: false });
  }
  switch (operation) {
    case "execute":
      return sqlExecutor.execute(...args);
    case "exportQuery":
    case "exportQueryDownload":
    case "exportTable":
    case "exportTableDownload":
      return exportService[operation](...args);
    default:
      throw new Error("Unsupported SQLite worker operation.");
  }
}

function reply(payload) {
  parentPort.postMessage({ ...payload, inTransaction: connectionManager.current?.db.inTransaction ?? false });
}

async function handle(message) {
  if (message.operation === "shutdown") {
    connectionManager.closeCurrent();
    appStateStore.db.close();
    parentPort.close();
    return;
  }
  try {
    const result = await execute(message);
    reply({ result });
  } catch (error) {
    const { message, statusCode, code, sqliteCode, details, warnings } = mapSqliteError(error);
    reply({
      error: { message, statusCode, code, sqliteCode, details: details instanceof Error ? { ...details } : details, warnings },
    });
  }
}

// Async download encoders must also finish before the next request can use this connection.
let queue = Promise.resolve();
parentPort.on("message", (message) => {
  queue = queue.then(() => handle(message));
});
