// One read-only process per requested profile. A synchronous SQLite statement
// can run for minutes, so cancellation must not depend on its JS event loop.
const Database = require("better-sqlite3");
const { ConflictError, ValidationError, errorResponse } = require("../../utils/errors");
const { getDatabaseFileId } = require("../../utils/fileValidation");
const { analyzeTable } = require("./tableAdvisor");

function profile({ filePath, fileId, tableName, schemaVersion, sample }) {
  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    return db.transaction(() => {
      if (getDatabaseFileId(filePath) !== fileId || db.pragma("schema_version", { simple: true }) !== schemaVersion) {
        throw new ConflictError("The database or schema changed. Refresh the schema before analyzing data.");
      }
      const result = analyzeTable(db, tableName, {
        sample,
        onProgress: progress => process.send({ type: "advisor-progress", progress }),
      });
      if (!result.canAnalyze) throw new ValidationError("Only schema checks are available for this table.");
      // The view uses issue evidence. Do not send all the underlying column values over IPC or HTTP.
      delete result.columnProfiles;
      return result;
    })();
  } finally {
    db.close();
  }
}

process.once("message", request => {
  try {
    process.send({ type: "advisor-reply", result: profile(request) });
  } catch (error) {
    process.send({ type: "advisor-reply", error: errorResponse(error).error });
  } finally {
    process.disconnect();
  }
});
