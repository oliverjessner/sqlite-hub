const Database = require("better-sqlite3");
const { ConflictError, ValidationError, errorResponse } = require("../../utils/errors");
const { getDatabaseFileId } = require("../../utils/fileValidation");
const { buildBackupDiff, readQuickCheckResult } = require("./backupDiff");

function readSnapshot(file, fileId, timeout, read) {
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout });
  try {
    if (getDatabaseFileId(file) !== fileId) {
      throw new ConflictError("The database or backup changed. Start the comparison again.", {
        code: "BACKUP_DIFF_DATABASE_CHANGED",
      });
    }
    // A non-binary index or changed schema can require a temporary sort.
    db.pragma("temp_store = FILE");
    return db.transaction(() => read(db))();
  } finally {
    db.close();
  }
}

function compare({ backup, backupFileId, currentConnection, fileId, sampleLimit, timeout }) {
  const progress = message => process.send({ type: "backup-diff-progress", progress: message });
  progress({ phase: "checking" });
  return readSnapshot(backup.path, backupFileId, timeout, backupDb => {
    const quickCheck = readQuickCheckResult(backupDb);
    if (quickCheck !== "ok") throw new ValidationError(`Backup verification failed: ${quickCheck}`);

    let nextUpdate = 0;
    return readSnapshot(currentConnection.path, fileId, timeout, currentDb => buildBackupDiff({
      backupDb, currentDb, backup, currentConnection, sampleLimit, comparedAt: new Date(),
      onProgress(update) {
        const now = Date.now();
        if (now < nextUpdate) return;
        nextUpdate = now + 150;
        progress(update);
      },
    }));
  });
}

process.on("message", request => {
  if (request?.type !== "backup-diff") return;
  try {
    process.send({ type: "backup-diff-reply", result: compare(request) });
  } catch (error) {
    if (process.connected) process.send({ type: "backup-diff-reply", error: errorResponse(error).error });
  } finally {
    if (process.connected) process.disconnect();
  }
});
