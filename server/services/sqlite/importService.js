const fs = require("node:fs");
const { quoteIdentifier } = require("../../utils/identifier");
const { ReadOnlyError, ValidationError, mapSqliteError, withStatementContext } = require("../../utils/errors");
const { resolveUserPath, validateSqlDumpPath } = require("../../utils/fileValidation");
const {
  getFirstKeyword, getPragmaDetails, getPragmaName, getSavepointName, splitSqlStatements, transactionControls,
} = require("./sqlStatements");
const { withWriteTransaction } = require("./writeTransaction");

const LARGE_IMPORT_ROW_THRESHOLD = 1000;
const LARGE_IMPORT_FILE_SIZE_THRESHOLD = 5 * 1024 * 1024;

// Never execute a dump boundary against the caller's transaction. Keep a local
// stack so duplicate names resolve to the innermost matching savepoint.
function applyBoundary(db, scopes, statement, keyword, index) {
  const name = getSavepointName(statement);
  if (keyword === "BEGIN" || keyword === "SAVEPOINT") {
    if (keyword === "BEGIN" && scopes.length) throw new ValidationError("Nested BEGIN in SQL dump.");
    const id = `sqlite_hub_dump_${index}`;
    db.exec(`SAVEPOINT ${id}`);
    scopes.push({ name, id, keyword, index });
    return;
  }

  const target = name === null ? 0 : scopes.findLastIndex(scope => scope.name === name);
  const scope = scopes[target];
  if (!scope) throw new ValidationError(`Unmatched ${keyword} in SQL dump.`);
  if (keyword === "ROLLBACK") db.exec(`ROLLBACK TO ${scope.id}`);
  // ROLLBACK TO retains the named savepoint. All other endings release it.
  const keep = keyword === "ROLLBACK" && name !== null;
  if (!keep) db.exec(`RELEASE ${scope.id}`);
  scopes.length = keep ? target + 1 : target;
}

function executeDump(db, statements, start, protectDeferred) {
  const scopes = [];
  for (let index = start; index < statements.length; index += 1) {
    try {
      const statement = statements[index];
      const keyword = getFirstKeyword(statement);
      // SQLite applies this pragma at prepare time. Even setting OFF when
      // already OFF discards pending DEFERRABLE checks in the caller.
      if (protectDeferred && (keyword === "PRAGMA" || keyword === "EXPLAIN")) {
        const { name, hasArgument } = getPragmaDetails(statement);
        if (name === "DEFER_FOREIGN_KEYS" && hasArgument) {
          throw new ValidationError("Cannot change foreign key deferral with pending foreign key violations.");
        }
      }
      const prepared = db.prepare(statement);
      if (transactionControls.has(keyword)) {
        applyBoundary(db, scopes, statement, keyword, index);
      } else if (prepared.reader) {
        // Consume all rows so a late expression error aborts the import.
        for (const _row of prepared.iterate()) { /* discard output */ }
      } else {
        prepared.run();
      }
    } catch (error) {
      throw withStatementContext(error, index, statements.length);
    }
  }
  if (scopes.length) {
    const { keyword, index } = scopes[0];
    const error = new ValidationError(`Unclosed ${keyword} in SQL dump.`, { code: "SQL_TRANSACTION_OPEN" });
    throw withStatementContext(error, index, statements.length);
  }
}

// Compare SQLite's violation identities, not just totals. WITHOUT ROWID tables
// return NULL rowids, so repeated violations of the same key must be counted.
function foreignKeyViolations(db) {
  const counts = new Map();
  for (const { name } of db.pragma("database_list")) {
    const check = db.prepare(`PRAGMA ${quoteIdentifier(name)}.foreign_key_check`).raw().safeIntegers();
    for (const [table, rowid, parent, key] of check.iterate()) {
      const id = JSON.stringify([name, table, rowid?.toString(), parent, Number(key)]);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

function importStatements(db, statements) {
  const nested = db.inTransaction;
  const foreignKeys = db.pragma("foreign_keys", { simple: true });
  const deferred = db.pragma("defer_foreign_keys", { simple: true });
  const configuresKeys = getPragmaName(statements[0]) === "FOREIGN_KEYS";
  const start = configuresKeys && !nested ? 1 : 0;
  try {
    // A leading FK pragma must run outside the transaction to take effect.
    if (start) {
      try {
        db.prepare(statements[0]).run();
      } catch (error) {
        throw withStatementContext(error, 0, statements.length);
      }
    }
    const verify = foreignKeys && (configuresKeys || nested ||
      statements.some(statement => getPragmaName(statement) === "DEFER_FOREIGN_KEYS"));
    return withWriteTransaction(db, () => {
      const before = verify ? foreignKeyViolations(db) : null;
      // SQLite cannot switch enforcement off in a caller transaction. Defer
      // row checks instead, so children may precede their parents.
      const protectDeferred = nested && before?.size > 0;
      if (nested && configuresKeys && foreignKeys && !protectDeferred) db.pragma("defer_foreign_keys = ON");
      executeDump(db, statements, start, protectDeferred);
      if (!before) return;
      for (const [id, count] of foreignKeyViolations(db)) {
        if (count > (before.get(id) ?? 0)) {
          throw new ValidationError("The SQL dump introduces a foreign key violation.", {
            code: "SQLITE_CONSTRAINT_FOREIGNKEY", sqliteCode: "SQLITE_CONSTRAINT_FOREIGNKEY",
          });
        }
      }
    });
  } finally {
    if (start) db.pragma(`foreign_keys = ${foreignKeys}`);
    if (db.pragma("defer_foreign_keys", { simple: true }) !== deferred) {
      db.pragma(`defer_foreign_keys = ${deferred}`);
    }
  }
}

class ImportService {
  constructor({ connectionManager }) {
    this.connectionManager = connectionManager;
  }

  inspectSqlImport({ sqlFilePath }) {
    const dumpPath = validateSqlDumpPath(sqlFilePath);
    const stat = fs.statSync(dumpPath);
    const sql = fs.readFileSync(dumpPath, "utf8");
    const statementCount = splitSqlStatements(sql).length;

    return {
      sourceDumpPath: dumpPath,
      sizeBytes: stat.size,
      statementCount,
      requiresSafetyBackup:
        stat.size > LARGE_IMPORT_FILE_SIZE_THRESHOLD ||
        statementCount > LARGE_IMPORT_ROW_THRESHOLD,
      thresholds: {
        rowCount: LARGE_IMPORT_ROW_THRESHOLD,
        sizeBytes: LARGE_IMPORT_FILE_SIZE_THRESHOLD,
      },
    };
  }

  importSql({
    sqlFilePath,
    targetPath,
    targetConnectionId,
    createNew = false,
    label,
  }) {
    const dumpPath = validateSqlDumpPath(sqlFilePath);
    const sql = fs.readFileSync(dumpPath, "utf8");
    const statements = splitSqlStatements(sql);

    if (!statements.length) {
      throw new ValidationError("SQL dump is empty.");
    }

    const startedAt = Date.now();
    const warnings = [];
    let importedTarget;
    const initialize = (db, target) => {
      if (db.readonly) throw new ReadOnlyError(`Cannot import SQL into a read-only database: ${db.name}`);
      try {
        importStatements(db, statements);
        importedTarget = target;
      } catch (error) {
        throw mapSqliteError(error);
      }
    };

    let activeConnection;
    if (createNew) {
      if (!targetPath) {
        throw new ValidationError("targetPath is required when createNew is true.");
      }

      activeConnection = this.connectionManager.createConnection({
        filePath: targetPath,
        label,
        initialize,
      });
    } else {
      activeConnection = this.connectionManager.getActiveConnection();
      const filePath = !targetConnectionId && targetPath ? resolveUserPath(targetPath) : null;
      const targetId = targetConnectionId || (filePath &&
        this.connectionManager.listRecentConnections().find((item) => item.path === filePath)?.id);
      const switching = targetId ? targetId !== activeConnection?.id : filePath && filePath !== activeConnection?.path;
      if (switching) {
        try {
          activeConnection = targetId
            ? this.connectionManager.selectActiveConnection(targetId, { initialize })
            : this.connectionManager.openConnection({ filePath, label, initialize });
        } catch (error) {
          if (!importedTarget) throw error;
          // The dump committed to an existing file before the separate registry write failed.
          activeConnection = { ...importedTarget, isActive: false };
          warnings.push("SQL was imported, but the target database could not be activated. Do not repeat the import.");
        }
      } else {
        if (!activeConnection) throw new ValidationError("An active SQLite database or explicit target is required for import.");
        if (activeConnection.readOnly) throw new ReadOnlyError("Cannot import SQL into a read-only database.");
        initialize(this.connectionManager.getActiveDatabase());
      }
    }

    return {
      importedInto: activeConnection,
      sourceDumpPath: dumpPath,
      statementCount: statements.length,
      timingMs: Date.now() - startedAt,
      warnings,
    };
  }
}

module.exports = {
  LARGE_IMPORT_FILE_SIZE_THRESHOLD,
  LARGE_IMPORT_ROW_THRESHOLD,
  ImportService,
};
