const { isAsyncFunction } = require("node:util/types");

// Keep validation, changes and postconditions on the same connection. better-sqlite3
// uses a savepoint inside an existing transaction and rolls back on commit errors too.
function withWriteTransaction(db, operation, { deferred = false } = {}) {
  if (isAsyncFunction(operation)) {
    throw new TypeError("SQLite transactions require a synchronous operation.");
  }
  const transaction = db.transaction(operation);
  // User SQL may be read-only. Let SQLite acquire its write lock on the first write.
  return deferred ? transaction.deferred() : transaction.immediate();
}

module.exports = { withWriteTransaction };
