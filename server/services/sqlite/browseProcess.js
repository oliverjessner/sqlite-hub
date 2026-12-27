const Database = require("better-sqlite3");
const { ConflictError, errorResponse } = require("../../utils/errors");
const { getDatabaseFileId } = require("../../utils/fileValidation");
const { getTableData } = require("./dataBrowserService");

async function read({ filePath, fileId, tableName, options, requestId, timeout }) {
  const db = new Database(filePath, { readonly: true, fileMustExist: true, timeout });
  try {
    if (getDatabaseFileId(filePath) !== fileId) {
      throw new ConflictError("The database changed. Reload the table.", { code: "BROWSE_DATABASE_CHANGED" });
    }
    // Hold one read snapshot across the page and its totals. Flush even a large
    // page to the server before synchronous COUNT queries can block this process.
    db.exec("BEGIN");
    const counts = await getTableData(db, tableName, options, page => new Promise((resolve, reject) => {
      process.send({ type: "browse-page", requestId, page }, error => error ? reject(error) : resolve());
    }));
    db.exec("COMMIT");
    return counts;
  } finally {
    db.close();
  }
}

process.on("message", async request => {
  if (request?.type !== "browse-read") return;
  const { requestId } = request;
  try {
    const counts = await read(request);
    process.send({ type: "browse-reply", requestId, counts });
  } catch (error) {
    if (process.connected) process.send({ type: "browse-reply", requestId, error: errorResponse(error).error });
  }
});
