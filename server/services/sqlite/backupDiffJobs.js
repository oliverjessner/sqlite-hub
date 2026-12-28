const path = require("node:path");
const { fork } = require("node:child_process");
const { AppError, BusyError, ConflictError } = require("../../utils/errors");
const { getDatabaseFileId } = require("../../utils/fileValidation");

function changedDatabase() {
  return new ConflictError("The database or backup changed. Start the comparison again.", {
    code: "BACKUP_DIFF_DATABASE_CHANGED",
  });
}

class BackupDiffJobs {
  constructor(connectionManager) {
    this.connectionManager = connectionManager;
    this.job = null;
    connectionManager.on("close", () => this.close());
  }

  isReading(fileId) {
    return Boolean(this.job && this.job.fileId === fileId);
  }

  close() {
    this.job?.cancel(changedDatabase());
    return this.job?.closed;
  }

  async run(backup, currentConnection, { sampleLimit, signal, onProgress }) {
    const session = this.connectionManager.activeSession;
    const backupFileId = getDatabaseFileId(backup.path);
    const checkFiles = () => {
      if (!session || this.connectionManager.activeSession !== session ||
          getDatabaseFileId(currentConnection.path) !== session.fileId ||
          getDatabaseFileId(backup.path) !== backupFileId) throw changedDatabase();
    };
    // A quick reopen may arrive before the cancelled process releases its locks.
    if (this.job?.cancelled) await this.job.closed;
    signal?.throwIfAborted();
    if (this.job) throw new BusyError("A backup comparison is already running.");
    checkFiles();

    const timeout = this.connectionManager.appStateStore.getSettings().busyTimeoutMs;
    const child = fork(path.join(__dirname, "backupDiffProcess.js"), [], {
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const job = {
      backupId: backup.id,
      fileId: session.fileId,
      closed: new Promise(resolve => child.once("close", resolve)),
      cancel(error) {
        if (job.cancelled) return;
        job.cancelled = error;
        // A synchronous SQLite sort or quick_check cannot process IPC cancellation.
        child.kill("SIGKILL");
      },
    };
    this.job = job;
    const abort = () => job.cancel(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    let reply;
    child.once("error", () => job.cancel(new AppError("Could not run the backup comparison.")));
    child.on("message", message => {
      if (job.cancelled) return;
      if (message?.type === "backup-diff-progress") {
        try {
          onProgress?.(message.progress);
        } catch (error) {
          job.cancel(error);
        }
      } else if (message?.type === "backup-diff-reply") {
        reply = message;
      }
    });
    try {
      try {
        child.send({
          type: "backup-diff", backup, backupFileId, currentConnection, fileId: session.fileId,
          sampleLimit, timeout,
        });
      } catch (error) {
        job.cancel(error);
      }
      const code = await job.closed;
      if (job.cancelled) throw job.cancelled;
      if (code !== 0 || !reply) throw new AppError("The backup comparison stopped unexpectedly.");
      if (reply.error) throw new AppError(reply.error.message, reply.error.diagnostics.statusCode, reply.error);
      checkFiles();
      return reply.result;
    } finally {
      signal?.removeEventListener("abort", abort);
      this.job = null;
    }
  }
}

module.exports = { BackupDiffJobs };
