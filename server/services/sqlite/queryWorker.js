const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { AppError, BusyError, ConflictError, DatabaseRequiredError, NotFoundError, ValidationError } = require("../../utils/errors");
const { getFirstKeyword, splitSqlStatements } = require("./sqlStatements");

const MAX_PENDING = 16;

// Only inspect queued SQL when a switch is requested. Ordinary queries remain
// pinned to their original connection and can finish in the background.
function mayOpenTransaction(job) {
  if (typeof job.sql !== "string" || job.sql.includes("\0")) return false;
  return splitSqlStatements(job.sql).some(statement => ["BEGIN", "SAVEPOINT"].includes(getFirstKeyword(statement)));
}

// One FIFO per HTTP runtime. Never replay a failed request: it may have committed a write.
class QueryWorker {
  constructor({ appStateStore, connectionManager }) {
    this.appStateStore = appStateStore;
    this.connectionManager = connectionManager;
    this.pending = [];
    this.nextRequestId = 1;
    this.worker = null;
    this.closed = false;
    this.restoring = false;
    this.hasSession = false;
    this.transactionId = null;
    connectionManager.on("close", () => {
      this.releaseSession().catch(() => {
        // A failed worker has already dropped its connection.
      });
    });
  }

  get inTransaction() {
    return this.transactionId !== null;
  }

  get busy() {
    return this.pending.length > 0 || this.inTransaction;
  }

  assertCanSwitch() {
    if (this.restoring || this.pending.some(job => job.operation === "finishTransaction" || mayOpenTransaction(job))) {
      throw new BusyError("Wait for the current database operation to finish before switching.");
    }
    if (this.inTransaction) {
      throw new ConflictError("Commit or roll back the open editor transaction first.", {
        code: "TRANSACTION_OPEN",
        details: { connectionId: this.connectionManager.getActiveConnection()?.id, transactionId: this.transactionId },
      });
    }
  }

  start() {
    const worker = new Worker(path.join(__dirname, "queryWorkerThread.js"), {
      workerData: { statePath: this.appStateStore.filePath },
    });
    this.worker = worker;

    worker.on("message", message => {
      // Node --watch reports module loads on this same channel. Only the
      // current FIFO head can complete a request or change transaction state.
      if (worker !== this.worker || message?.type !== "query-reply") return;
      const job = this.pending[0];
      if (!job || message.requestId !== job.requestId) return;
      this.pending.shift();
      const { result, error, transactionId } = message;
      this.transactionId = transactionId;
      if (!this.pending.length && !this.closed) worker.unref();
      if (error) {
        job.reject(new AppError(error.message, error.statusCode, error));
      } else {
        if (result?.content instanceof Uint8Array) result.content = Buffer.from(result.content);
        job.resolve(result);
      }
    });

    worker.once("error", () => this.fail(worker));
    worker.once("exit", () => this.fail(worker));
  }

  fail(worker) {
    if (worker !== this.worker) return;
    this.worker = null;
    this.hasSession = false;
    this.transactionId = null;
    const error = new AppError("The SQL worker stopped before responding.", 500, { code: "SQLITE_WORKER_EXIT" });
    for (const job of this.pending.splice(0)) job.reject(error);
  }

  send(message) {
    if (!this.worker) this.start();
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      const requestId = this.nextRequestId++;
      worker.postMessage({ ...message, requestId });
      worker.ref();
      this.pending.push({
        requestId, resolve, reject, operation: message.operation,
        sql: message.operation === "execute" ? message.args[0] : null,
      });
    });
  }

  async run(operation, args, databaseId) {
    if (this.closed) throw new AppError("The SQL worker has shut down.", 503, { code: "SQLITE_WORKER_CLOSED" });
    if (this.restoring || this.pending.length >= MAX_PENDING ||
        this.pending.some(job => job.operation === "finishTransaction")) {
      throw new BusyError("The SQLite query queue is busy. Please try again.");
    }

    // Displayed rows are self-contained and never need a database or editor session.
    if (operation === "exportDisplayedParquet") return this.send({ operation, args });

    // Snapshot the target before yielding. The active database can change during execution.
    const external = databaseId !== undefined;
    const connection = external
      ? this.appStateStore.getRecentConnection(databaseId)
      : this.connectionManager.getActiveConnection();
    if (!connection) {
      if (external) throw new NotFoundError(`Database not found: ${databaseId}`);
      throw new DatabaseRequiredError();
    }
    const { id, path: filePath, readOnly } = connection;
    if (!external) this.hasSession = true;
    return this.send({ operation, args, connection: { id, filePath, readOnly } });
  }

  execute(sql, options) {
    return this.run("execute", [sql, options]);
  }

  async finishTransaction({ action, connectionId, transactionId }) {
    if (!["commit", "rollback"].includes(action)) {
      throw new ValidationError("Choose commit or rollback.");
    }
    if (this.restoring || this.pending.length) {
      throw new BusyError("Wait for running queries to finish before ending the transaction.");
    }
    if (!this.transactionId || this.transactionId !== transactionId ||
        this.connectionManager.getActiveConnection()?.id !== connectionId) {
      throw new ConflictError("The editor transaction has changed.", { code: "TRANSACTION_CHANGED" });
    }
    return this.run("finishTransaction", [action, transactionId]);
  }

  exportQuery(sql, options) {
    return this.run("exportQuery", [sql, options]);
  }

  exportQueryDownload(sql, options) {
    return this.run("exportQueryDownload", [sql, options]);
  }

  exportDisplayedParquet(snapshot) {
    return this.run("exportDisplayedParquet", [snapshot]);
  }

  exportTable(tableName, options) {
    return this.run("exportTable", [tableName, options]);
  }

  exportTableDownload(tableName, options) {
    return this.run("exportTableDownload", [tableName, options]);
  }

  executeRawQuery(databaseId, sql, options) {
    return this.run("executeRawQuery", [sql, options], databaseId);
  }

  executeSavedQuery(databaseId, name, options) {
    return this.run("executeSavedQuery", [name, options], databaseId);
  }

  exportSavedQuery(databaseId, name, format) {
    return this.run("exportSavedQuery", [name, format], databaseId);
  }

  async releaseSession() {
    if (!this.hasSession || this.closed) return;
    this.hasSession = false;
    await this.send({ operation: "release" });
  }

  async withRestore(callback) {
    this.assertCanSwitch();
    if (this.pending.length) {
      throw new BusyError("Wait for running queries to finish before restoring a backup.");
    }
    this.restoring = true;
    try {
      const db = this.connectionManager.getActiveDatabase();
      await this.releaseSession();
      if (!db.open) throw new ConflictError("The active database changed before restore.");
      return await callback();
    } finally {
      this.restoring = false;
    }
  }

  close() {
    if (this.closed) return this.closing;
    this.closed = true;
    if (!this.worker) return;
    const worker = this.worker;
    this.closing = new Promise((resolve) => worker.once("exit", resolve));
    worker.ref();
    worker.postMessage({ operation: "shutdown" });
    return this.closing;
  }
}

module.exports = { QueryWorker };
