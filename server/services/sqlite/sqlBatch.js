const { ValidationError, withStatementContext } = require("../../utils/errors");
const { getFirstKeyword, getPragmaName } = require("./sqlStatements");
const { withWriteTransaction } = require("./writeTransaction");

const controls = new Set(["BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE"]);
const standalone = new Set(["SELECT", "VALUES", "EXPLAIN", "VACUUM", "ATTACH", "DETACH"]);
const connectionPragmas = new Set([
  "FOREIGN_KEYS", "DEFER_FOREIGN_KEYS", "JOURNAL_MODE", "SYNCHRONOUS", "WAL_CHECKPOINT",
  "LOCKING_MODE", "TEMP_STORE", "BUSY_TIMEOUT", "QUERY_ONLY", "PAGE_SIZE", "ENCODING",
]);

function isStandalone(statement, keyword) {
  if (keyword !== "PRAGMA") return standalone.has(keyword);
  // Database headers such as user_version must roll back with the migration.
  return connectionPragmas.has(getPragmaName(statement));
}

// Each run of ordinary statements is atomic. Explicit transaction commands
// remain boundaries and can also span multiple editor requests.
function executeSqlBatch(db, statements, execute) {
  const keywords = statements.map(getFirstKeyword);
  const foreignKeys = keywords.includes("PRAGMA") ? db.pragma("foreign_keys", { simple: true }) : null;
  let openedHere = false;
  let index = 0;
  try {
    while (index < statements.length) {
      const keyword = keywords[index];
      if (controls.has(keyword)) {
        const wasOpen = db.inTransaction;
        execute(statements[index], index, keyword);
        if (!wasOpen && db.inTransaction) openedHere = true;
        if (!db.inTransaction) openedHere = false;
        index += 1;
        continue;
      }

      // Initial connection settings and maintenance commands may need autocommit.
      if (isStandalone(statements[index], keyword)) {
        execute(statements[index], index, keyword);
        index += 1;
        continue;
      }

      const hadTransaction = db.inTransaction;
      withWriteTransaction(db, () => {
        while (index < statements.length && !controls.has(keywords[index])) {
          execute(statements[index], index, keywords[index]);
          index += 1;
        }
        // A malformed or unmatched boundary must not commit the preceding work.
        if (index < statements.length) {
          db.prepare(statements[index]);
          if (!hadTransaction && !["BEGIN", "SAVEPOINT"].includes(keywords[index])) {
            throw new ValidationError(`Unmatched ${keywords[index]} in SQL batch.`);
          }
        }
      }, { deferred: true });
    }
  } catch (error) {
    // Do not discard work from a transaction opened by a previous request.
    // SQLite itself may already have rolled back (e.g. INSERT OR ROLLBACK).
    if (openedHere && db.inTransaction) db.exec("ROLLBACK");
    if (foreignKeys !== null && !db.inTransaction) db.pragma(`foreign_keys = ${foreignKeys}`);
    if (index < statements.length) throw withStatementContext(error, index, statements.length);
    throw error;
  }
}

module.exports = { executeSqlBatch };
