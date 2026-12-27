const path = require("node:path");
const { fork } = require("node:child_process");
const { AppError, BusyError, ConflictError, DatabaseRequiredError, ValidationError } = require("../../utils/errors");
const { getDatabaseFileId } = require("../../utils/fileValidation");
const { analyzeTableSchema } = require("./tableAdvisor");

function changedDatabase() {
  return new ConflictError("The active database changed. Refresh the schema before analyzing data.", {
    code: "ADVISOR_DATABASE_CHANGED",
  });
}

class TableAdvisorJobs {
  constructor({ connectionManager, appStateStore }) {
    this.connectionManager = connectionManager;
    this.appStateStore = appStateStore;
    this.job = null;
    connectionManager.on("close", () => this.cancel(changedDatabase()));
  }

  target(sessionId) {
    const active = this.connectionManager.getActiveConnection();
    const session = this.connectionManager.activeSession;
    if (!active || session?.id !== sessionId || getDatabaseFileId(active.path) !== session.fileId) {
      throw changedDatabase();
    }
    return { connectionId: active.id, filePath: active.path, fileId: session.fileId };
  }

  schema(tableName) {
    const sessionId = this.connectionManager.activeSession?.id;
    if (!sessionId) throw new DatabaseRequiredError();
    const { connectionId, fileId, filePath } = this.target(sessionId);
    const db = this.connectionManager.getActiveDatabase();
    const timeout = db.pragma("busy_timeout", { simple: true });
    try {
      if (timeout) db.pragma("busy_timeout = 0");
      const result = db.transaction(() => ({
        schemaVersion: db.pragma("schema_version", { simple: true }),
        ...analyzeTableSchema(db, tableName),
      }))();
      return {
        ...result,
        sessionId,
        connection: { id: connectionId, path: filePath },
        lastAnalysis: this.appStateStore.getLastTableAnalysis(connectionId, fileId, result.schemaVersion, tableName),
      };
    } finally {
      if (timeout) db.pragma(`busy_timeout = ${timeout}`);
    }
  }

  isReading(fileId) {
    return Boolean(this.job && this.job.fileId === fileId);
  }

  cancel(error) {
    const job = this.job;
    if (!job || job.cancelled) return;
    job.cancelled = error;
    job.child.kill("SIGKILL");
  }

  async close() {
    this.cancel(changedDatabase());
    await this.job?.closed;
  }

  async run(tableName, { sessionId, schemaVersion, sample = false }, { onProgress, signal }) {
    if (!sessionId || typeof sessionId !== "string" || !Number.isInteger(schemaVersion) || typeof sample !== "boolean") {
      throw new ValidationError("Refresh the table schema and choose a valid analysis scope.");
    }
    // Let an immediately restarted analysis follow its cancelled predecessor.
    // The slot stays occupied until the OS releases that reader's SQLite locks.
    if (this.job?.cancelled) await this.job.closed;
    const target = this.target(sessionId);
    if (this.job) throw new BusyError("A table analysis is already running. Try again when it finishes.");
    signal.throwIfAborted();
    const child = fork(path.join(__dirname, "tableAdvisorProcess.js"), [], {
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const job = { child, fileId: target.fileId };
    this.job = job;
    const abort = () => this.cancel(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    let reply;
    let failure;
    job.closed = new Promise(resolve => child.once("close", resolve));
    child.once("error", error => { failure = error; });
    child.on("message", message => {
      if (job.cancelled) return;
      if (message?.type === "advisor-progress") onProgress(message.progress);
      else if (message?.type === "advisor-reply") reply = message;
    });
    try {
      child.send({ ...target, tableName, schemaVersion, sample });
      const code = await job.closed;
      if (job.cancelled) throw job.cancelled;
      if (failure || code !== 0 || !reply) throw new AppError("The table analysis stopped unexpectedly.");
      if (reply.error) throw new AppError(reply.error.message, reply.error.diagnostics.statusCode, reply.error);
      this.target(sessionId);
      // Another connection can commit DDL while the reader holds a WAL snapshot.
      const currentVersion = this.connectionManager.getActiveDatabase().pragma("schema_version", { simple: true });
      if (currentVersion !== schemaVersion) {
        throw new ConflictError("The schema changed during analysis. Refresh the schema before retrying.");
      }
      const { analyzedAt, scope } = reply.result;
      this.appStateStore.saveTableAnalysis(target.connectionId, target.fileId, schemaVersion, tableName, { analyzedAt, scope });
      return { ...reply.result, sessionId, schemaVersion };
    } finally {
      signal.removeEventListener("abort", abort);
      this.job = null;
    }
  }
}

module.exports = { TableAdvisorJobs };
