const { randomBytes } = require("node:crypto");
const { ValidationError, withStatementContext } = require("../../utils/errors");
const { getFirstKeyword, getPragmaName, getSavepointName, transactionControls } = require("./sqlStatements");
const { withWriteTransaction } = require("./writeTransaction");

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

// A transaction already open in the editor belongs to an earlier request.
// Keep the rollback point until COMMIT or RELEASE has actually succeeded.
function editorCheckpoint(db) {
  const marker = "sqlite_hub_" + randomBytes(16).toString("hex");
  const nested = [];
  db.exec(`SAVEPOINT ${marker}`);
  return {
    survives(keyword, name) {
      if (!db.inTransaction) return false;
      if (keyword === "SAVEPOINT") nested.push(name);
      if (keyword === "RELEASE" || keyword === "ROLLBACK") {
        const target = nested.lastIndexOf(name);
        // Releasing or rewinding an older savepoint also removed our marker.
        if (target === -1) return false;
        nested.length = keyword === "ROLLBACK" ? target + 1 : target;
      }
      return true;
    },
    finish(failed) {
      if (!db.inTransaction) return;
      // Releasing a marker below a user's open savepoint would close it too.
      // In that case SQLite will discard both when the transaction ends.
      if (!failed && nested.length) return;
      if (failed) db.exec(`ROLLBACK TO ${marker}`);
      db.exec(`RELEASE ${marker}`);
    },
  };
}

// Each run of ordinary statements is atomic. Explicit transaction commands
// remain boundaries and can also span multiple editor requests.
function executeSqlBatch(db, statements, execute, { requireClosedTransaction = false, onTransactionStart } = {}) {
  const keywords = statements.map(getFirstKeyword);
  const foreignKeys = keywords.includes("PRAGMA") ? db.pragma("foreign_keys", { simple: true }) : null;
  let openedAt = null;
  let checkpoint = null;
  let index = 0;
  try {
    while (index < statements.length) {
      const keyword = keywords[index];
      const control = transactionControls.has(keyword);
      if (db.inTransaction && openedAt === null) {
        // A control by itself can use SQLite's own atomicity. In particular,
        // opening a lasting savepoint requires no additional marker below it.
        if (!control || (keyword === "SAVEPOINT" && index + 1 < statements.length)) {
          checkpoint ??= editorCheckpoint(db);
        }
        const statement = statements[index];
        if (checkpoint && control) db.prepare(statement);
        const name = checkpoint && control ? getSavepointName(statement) : null;
        execute(statement, index, keyword);
        if (checkpoint && !checkpoint.survives(keyword, name)) checkpoint = null;
        index += 1;
        continue;
      }
      if (control) {
        const wasOpen = db.inTransaction;
        execute(statements[index], index, keyword);
        if (!wasOpen && db.inTransaction) {
          openedAt = index;
          onTransactionStart?.();
        }
        if (!db.inTransaction) openedAt = null;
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
        while (index < statements.length && !transactionControls.has(keywords[index])) {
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
    checkpoint?.finish(false);
    if (requireClosedTransaction && openedAt !== null) {
      throw withStatementContext(new ValidationError(
        "The transaction is still open. Finish it within this request using COMMIT, RELEASE or ROLLBACK.",
        { code: "SQL_TRANSACTION_OPEN" }
      ), openedAt, statements.length);
    }
  } catch (error) {
    // Do not discard work from a transaction opened by a previous request.
    // SQLite itself may already have rolled back (e.g. INSERT OR ROLLBACK).
    if (openedAt !== null && db.inTransaction) db.exec("ROLLBACK");
    checkpoint?.finish(true);
    if (foreignKeys !== null && !db.inTransaction) db.pragma(`foreign_keys = ${foreignKeys}`);
    if (index < statements.length) throw withStatementContext(error, index, statements.length);
    throw error;
  }
}

module.exports = { executeSqlBatch };
