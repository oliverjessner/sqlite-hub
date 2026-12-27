const { randomUUID } = require("node:crypto");
const { parentPort, workerData } = require("node:worker_threads");
const { ConflictError, errorResponse } = require("../../utils/errors");
const { AppStateStore } = require("../storage/appStateStore");
const { DatabaseCommandService } = require("../databaseCommandService");
const { ConnectionManager } = require("./connectionManager");
const { SqlExecutor } = require("./sqlExecutor");
const { ExportService } = require("./exportService");

const appStateStore = new AppStateStore(workerData.statePath, { alreadyInitialized: true });
const connectionManager = new ConnectionManager({ appStateStore });
const sqlExecutor = new SqlExecutor({ connectionManager, appStateStore });
const exportService = new ExportService({ connectionManager, appStateStore, sqlExecutor });
let transactionId = null;

function assertSameTarget(target, connection) {
  if (target?.id !== connection.id || target.path !== connection.filePath || target.readOnly !== connection.readOnly) {
    throw new ConflictError("The database changed while the query was queued.");
  }
}

function execute({ operation, connection, args }) {
  if (operation === "release") return connectionManager.closeCurrent();
  if (operation === "exportDisplayedParquet") return exportService.exportDisplayedParquet(args[0]);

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
      return sqlExecutor.execute(args[0], {
        ...args[1],
        // A single batch can end one transaction and open another.
        onTransactionStart() { transactionId = randomUUID(); },
      });
    case "finishTransaction":
      if (!connectionManager.getActiveDatabase().inTransaction || transactionId !== args[1]) {
        throw new ConflictError("The editor transaction has changed.", { code: "TRANSACTION_CHANGED" });
      }
      return sqlExecutor.execute(args[0] === "commit" ? "COMMIT" : "ROLLBACK");
    case "exportQuery":
    case "exportQueryDownload":
    case "exportTable":
    case "exportTableDownload":
      return exportService[operation](...args);
    default:
      throw new Error("Unsupported SQLite worker operation.");
  }
}

function reply(message, payload) {
  if (message.operation !== "exportDisplayedParquet") {
    // SQLite can keep the transaction open after a failed COMMIT, or roll it back on a conflict.
    if (!connectionManager.current?.db.inTransaction) transactionId = null;
    else transactionId ??= randomUUID();
  }
  parentPort.postMessage({ type: "query-reply", requestId: message.requestId, ...payload, transactionId });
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
    reply(message, { result });
  } catch (error) {
    const response = errorResponse(error);
    reply(message, { error: { ...response.error, statusCode: response.error.diagnostics.statusCode, warnings: response.warnings } });
  }
}

// Async download encoders must also finish before the next request can use this connection.
let queue = Promise.resolve();
parentPort.on("message", (message) => {
  queue = queue.then(() => handle(message));
});
