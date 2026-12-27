const path = require("node:path");
const { fork } = require("node:child_process");
const { AppError, BusyError, ConflictError, DatabaseRequiredError } = require("../../utils/errors");
const { getDatabaseFileId } = require("../../utils/fileValidation");

const MAX_READERS = 4;
const IDLE_MS = 30_000;

function changedDatabase() {
  return new ConflictError("The database changed. Reload the table.", { code: "BROWSE_DATABASE_CHANGED" });
}

// Each live search owns its reader so cancelling one tab never interrupts another.
// Keep at most one idle process for subsequent keystrokes, with no database open.
class BrowseJobs {
  constructor({ connectionManager }) {
    this.connectionManager = connectionManager;
    this.readers = new Set();
    this.nextRequestId = 1;
    connectionManager.on("close", () => this.close());
  }

  isReading(fileId) {
    return [...this.readers].some(reader => reader.job && reader.job.fileId === fileId);
  }

  close() {
    return Promise.all([...this.readers].map(reader => this.stop(reader, changedDatabase())));
  }

  stop(reader, error) {
    if (!reader.stopping) {
      reader.stopping = true;
      reader.failure = error;
      clearTimeout(reader.timer);
      // A synchronous SQLite statement cannot handle an IPC cancellation request.
      reader.child.kill("SIGKILL");
    }
    return reader.closed;
  }

  acquire() {
    const idle = [...this.readers].find(reader => !reader.job && !reader.stopping && reader.child.connected);
    if (idle) {
      clearTimeout(idle.timer);
      idle.child.ref();
      idle.child.channel.ref();
      return idle;
    }
    if (this.readers.size >= MAX_READERS) {
      throw new BusyError("Several table searches are running. Try again shortly.");
    }
    const child = fork(path.join(__dirname, "browseProcess.js"), [], {
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const reader = { child, job: null };
    this.readers.add(reader);
    reader.closed = new Promise(resolve => child.once("close", () => {
      clearTimeout(reader.timer);
      this.readers.delete(reader);
      reader.job?.reject(reader.failure ?? new AppError("The table search stopped unexpectedly."));
      resolve();
    }));
    child.on("error", () => this.stop(reader));
    child.on("message", message => {
      const job = reader.job;
      if (!job || reader.stopping || message?.requestId !== job.requestId) return;
      try {
        if (message.type === "browse-page") {
          job.checkTarget();
          job.onPage(message.page);
        } else if (message.type === "browse-reply") {
          job.resolve(message);
        }
      } catch (error) {
        this.stop(reader, error);
      }
    });
    return reader;
  }

  release(reader) {
    reader.job = null;
    if (reader.stopping || !reader.child.connected ||
        [...this.readers].some(other => other !== reader && !other.job && !other.stopping)) {
      this.stop(reader);
      return;
    }
    reader.timer = setTimeout(() => this.stop(reader), IDLE_MS);
    reader.timer.unref();
    reader.child.channel.unref();
    reader.child.unref();
  }

  async run(tableName, options, { onPage, signal, connectionId }) {
    const manager = this.connectionManager;
    const active = manager.getActiveConnection();
    const session = manager.activeSession;
    if (!active || !session) throw new DatabaseRequiredError();
    // Another tab may switch databases during the debounce pause.
    if (connectionId !== undefined && connectionId !== active.id) throw changedDatabase();
    const { fileId } = session;
    const checkTarget = () => {
      if (manager.activeSession !== session) throw changedDatabase();
      try {
        if (getDatabaseFileId(active.path) === fileId) return;
      } catch {
        // A missing file also invalidates rows which are already on screen.
      }
      throw changedDatabase();
    };
    // A replacement search may arrive before the cancelled process releases its locks.
    if (this.readers.size >= MAX_READERS) {
      const stopping = [...this.readers].filter(reader => reader.stopping);
      if (stopping.length) await Promise.race(stopping.map(reader => reader.closed));
    }
    signal.throwIfAborted();
    checkTarget();
    const timeout = manager.appStateStore.getSettings().busyTimeoutMs;
    const reader = this.acquire();
    const requestId = this.nextRequestId++;
    const abort = () => this.stop(reader, signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      const reply = await new Promise((resolve, reject) => {
        reader.job = { requestId, fileId, checkTarget, onPage, resolve, reject };
        reader.child.send({ type: "browse-read", requestId, filePath: active.path, fileId, tableName, options, timeout });
      });
      checkTarget();
      if (reply.error) throw new AppError(reply.error.message, reply.error.diagnostics.statusCode, reply.error);
      return reply.counts;
    } finally {
      signal.removeEventListener("abort", abort);
      if (this.readers.has(reader)) this.release(reader);
    }
  }
}

module.exports = { BrowseJobs };
