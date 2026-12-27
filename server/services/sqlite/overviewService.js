const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { Worker } = require("node:worker_threads");
const { AppError, BusyError, ConflictError, DatabaseRequiredError, ValidationError } = require("../../utils/errors");
const { getDatabaseFileId, getFileMetadata } = require("../../utils/fileValidation");
const { getOverviewDetails } = require("./overviewDetails");

const execFileAsync = promisify(execFile);

function readDatabaseFile(filePath) {
  try {
    return getFileMetadata(filePath);
  } catch {
    // The open handle can outlive the file at this path.
    return { path: filePath ?? null, sizeBytes: null, createdAt: null, lastModifiedAt: null };
  }
}

function readWalSize(filePath, journalMode) {
  if (!filePath || journalMode !== "wal") return null;
  try {
    return fs.statSync(`${filePath}-wal`).size;
  } catch (error) {
    return error.code === "ENOENT" ? 0 : null;
  }
}

class OverviewService {
  constructor({ connectionManager }) {
    this.connectionManager = connectionManager;
    this.jobs = new Map();
  }

  get busy() {
    return this.isReading(this.connectionManager.activeSession?.fileId);
  }

  isReading(fileId) {
    return [...this.jobs.values()].some(job => job.fileId === fileId);
  }

  async close() {
    await Promise.all([...this.jobs.values()].map(job => job.worker.terminate()));
  }

  safePragmaValue(db, pragmaName) {
    try {
      return db.pragma(pragmaName, { simple: true }) ?? null;
    } catch {
      return null;
    }
  }

  // Synchronous metadata reads must not stall every HTTP request behind an external writer.
  withoutBusyWait(db, read) {
    const timeout = this.safePragmaValue(db, "busy_timeout");
    try {
      if (timeout > 0) this.safePragmaValue(db, "busy_timeout = 0");
      return read();
    } finally {
      if (timeout > 0) this.safePragmaValue(db, `busy_timeout = ${timeout}`);
    }
  }

  getStorageInfo(db, active) {
    const sqlite = {
      journalMode: this.safePragmaValue(db, "journal_mode"),
      pageSize: this.safePragmaValue(db, "page_size"),
      pageCount: this.safePragmaValue(db, "page_count"),
    };
    const metadata = readDatabaseFile(active.path);
    const { pageSize, pageCount } = sqlite;
    return {
      connection: { ...active, ...metadata },
      file: {
        ...metadata,
        filename: active.path ? path.basename(active.path) : null,
        walSizeBytes: readWalSize(active.path, sqlite.journalMode),
      },
      sqlite,
      estimatedSizeBytes: Number.isFinite(pageSize) && Number.isFinite(pageCount)
        ? pageSize * pageCount
        : null,
    };
  }

  getMetadata() {
    const active = this.connectionManager.getActiveConnection();
    const db = this.connectionManager.getActiveDatabase();
    const session = this.connectionManager.activeSession;
    if (session) this.requireSession(session.id, active);
    return this.withoutBusyWait(db, () => this.readMetadata(db, active));
  }

  readMetadata(db, active) {
    const storage = this.getStorageInfo(db, active);
    const foreignKeys = this.safePragmaValue(db, "foreign_keys");
    const counts = { tables: 0, views: 0, indexes: 0, triggers: 0 };
    const keys = { table: "tables", view: "views", index: "indexes", trigger: "triggers" };
    for (const { type, total } of db.prepare(`
      SELECT type, COUNT(*) AS total FROM main.sqlite_schema
      WHERE name NOT LIKE 'sqlite_%' GROUP BY type
    `).all()) {
      if (Object.hasOwn(keys, type)) counts[keys[type]] = total;
    }
    return {
      ...storage,
      counts,
      sqlite: {
        ...storage.sqlite,
        version: db.prepare("SELECT sqlite_version() AS version").get().version,
        freelistCount: this.safePragmaValue(db, "freelist_count"),
        foreignKeys: foreignKeys === null ? null : Boolean(foreignKeys),
        autoVacuum: this.safePragmaValue(db, "auto_vacuum"),
        encoding: this.safePragmaValue(db, "encoding"),
        userVersion: this.safePragmaValue(db, "user_version"),
        schemaVersion: this.safePragmaValue(db, "schema_version"),
      },
    };
  }

  // Preserve the complete response of the explicit get_database_overview MCP command.
  getOverview() {
    const metadata = this.getMetadata();
    const db = this.connectionManager.getActiveDatabase();
    return {
      ...metadata,
      ...getOverviewDetails(db),
      sqlite: {
        ...metadata.sqlite,
        integrityCheck: this.safePragmaValue(db, "integrity_check"),
        quickCheck: this.safePragmaValue(db, "quick_check"),
      },
    };
  }

  getSummary() {
    const metadata = this.getMetadata();
    const { id, fileId } = this.connectionManager.activeSession;
    return {
      ...metadata,
      overviewId: id,
      checking: this.jobs.get("integrity")?.overviewId === id,
      integrity: this.connectionManager.appStateStore.getLastIntegrityCheck(metadata.connection.id, fileId),
    };
  }

  requireSession(overviewId, active = this.connectionManager.getActiveConnection()) {
    if (!overviewId || typeof overviewId !== "string") throw new ValidationError("An overview ID is required.");
    const session = this.connectionManager.activeSession;
    if (!active || session?.id !== overviewId || getDatabaseFileId(active.path) !== session.fileId) {
      throw new ConflictError("The database changed. Reopen the overview before continuing.", {
        code: "OVERVIEW_CHANGED",
      });
    }
    return { connectionId: active.id, filePath: active.path, fileId: session.fileId };
  }

  async read(overviewId, operation) {
    const target = this.requireSession(overviewId);
    // One reader of each kind per server. Multiple tabs can share an in-flight
    // result, but a check must never run on a newly selected database.
    const running = this.jobs.get(operation);
    if (running) {
      if (running.overviewId === overviewId) return running.promise;
      if (operation === "integrity") {
        throw new BusyError("An integrity check is still running for another database. Try again shortly.");
      }
      await running.promise.catch(() => {});
      return this.read(overviewId, operation);
    }

    const worker = new Worker(path.join(__dirname, "overviewWorkerThread.js"), {
      workerData: { operation, filePath: target.filePath, fileId: target.fileId },
    });
    const promise = new Promise((resolve, reject) => {
      // Dependency reports can arrive before the one actual reply under node --watch.
      worker.on("message", message => {
        if (message?.type !== "overview-reply") return;
        const { result, error } = message;
        if (error) reject(new AppError(error.message, error.diagnostics.statusCode, error));
        else resolve(result);
      });
      worker.once("error", reject);
      worker.once("exit", () => reject(new AppError("The overview worker stopped before responding.")));
    }).then(result => {
      this.requireSession(overviewId);
      if (operation === "details") return { overviewId, ...result };
      this.connectionManager.appStateStore.saveIntegrityCheck(target.connectionId, target.fileId, result);
      return { overviewId, integrity: result };
    }).finally(() => this.jobs.delete(operation));
    this.jobs.set(operation, { overviewId, fileId: target.fileId, worker, promise });
    return promise;
  }

  // A reload can rejoin a manual check, but GET must never initiate one.
  async getIntegrity(overviewId) {
    const { connectionId, fileId } = this.requireSession(overviewId);
    const running = this.jobs.get("integrity");
    if (running?.overviewId === overviewId) return running.promise;
    return { overviewId, integrity: this.connectionManager.appStateStore.getLastIntegrityCheck(connectionId, fileId) };
  }

  getStatus() {
    const active = this.connectionManager.getActiveConnection();
    if (!active) return { connected: false, activeConnection: null, readOnly: false };

    const db = this.connectionManager.getActiveDatabase();
    const { connection, ...storage } = this.withoutBusyWait(db, () => this.getStorageInfo(db, active));
    return {
      connected: true,
      activeConnection: connection,
      readOnly: active.readOnly ?? false,
      ...storage,
    };
  }

  async revealActiveDatabaseInFinder() {
    const active = this.connectionManager.getActiveConnection();
    const targetPath = active?.path;

    if (!targetPath) {
      throw new DatabaseRequiredError();
    }

    if (!fs.existsSync(targetPath)) {
      throw new AppError("The active database file could not be found on disk.", 404, {
        code: "DATABASE_FILE_NOT_FOUND",
      });
    }

    if (process.platform === "darwin") {
      await execFileAsync("open", ["-R", targetPath]);
      return;
    }

    if (process.platform === "win32") {
      await execFileAsync("explorer.exe", ["/select,", targetPath]);
      return;
    }

    await execFileAsync("xdg-open", [path.dirname(targetPath)]);
  }
}

module.exports = {
  OverviewService,
};
