const { parentPort, workerData } = require("node:worker_threads");
const Database = require("better-sqlite3");
const { ConflictError, errorResponse } = require("../../utils/errors");
const { getDatabaseFileId } = require("../../utils/fileValidation");
const { getOverviewDetails, checkIntegrity } = require("./overviewDetails");

function read({ filePath, fileId, operation }) {
  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    if (getDatabaseFileId(filePath) !== fileId) {
      throw new ConflictError("The database file changed. Reopen it before continuing.");
    }
    // Keep all table statistics on one committed snapshot, separate from the editor.
    if (operation === "details") {
      return db.transaction(() => getOverviewDetails(db, { includeIsolatedTableNames: true }))();
    }
    if (operation === "integrity") return checkIntegrity(db);
    throw new Error("Unsupported overview operation.");
  } finally {
    db.close();
  }
}

try {
  parentPort.postMessage({ type: "overview-reply", result: read(workerData) });
} catch (error) {
  parentPort.postMessage({ type: "overview-reply", error: errorResponse(error).error });
}
