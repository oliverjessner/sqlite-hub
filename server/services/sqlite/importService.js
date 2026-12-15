const fs = require("node:fs");
const { randomBytes } = require("node:crypto");
const { ReadOnlyError, ValidationError, mapSqliteError, withStatementContext } = require("../../utils/errors");
const { resolveUserPath, validateSqlDumpPath } = require("../../utils/fileValidation");
const { getFirstKeyword, getPragmaName, skipSqlComments, splitSqlStatements } = require("./sqlStatements");
const { withWriteTransaction } = require("./writeTransaction");

const LARGE_IMPORT_ROW_THRESHOLD = 1000;
const LARGE_IMPORT_FILE_SIZE_THRESHOLD = 5 * 1024 * 1024;

function rollsBackToSavepoint(statement) {
  const body = skipSqlComments(statement).slice("ROLLBACK".length);
  const rest = skipSqlComments(body).replace(/^TRANSACTION\b/i, "");
  return getFirstKeyword(rest) === "TO";
}

// A dump is one operation, even when it contains several BEGIN/COMMIT blocks.
// Validate the original SQL with SQLite and scope each block to a savepoint.
function executeDump(db, statements, start = 0) {
  const nested = db.inTransaction;
  const block = "sqlite_hub_" + randomBytes(16).toString("hex");
  return withWriteTransaction(db, () => {
    let inBlock = false;
    for (let index = start; index < statements.length; index += 1) {
      try {
        const statement = statements[index];
        const keyword = getFirstKeyword(statement);
        const prepared = db.prepare(statement);
        const rollbackTo = keyword === "ROLLBACK" && rollsBackToSavepoint(statement);
        if (keyword === "BEGIN") {
          if (inBlock) throw new ValidationError("Nested BEGIN in SQL dump.");
          db.exec(`SAVEPOINT ${block}`);
          inBlock = true;
        } else if (keyword === "COMMIT" || keyword === "END" || (keyword === "ROLLBACK" && !rollbackTo)) {
          if (!inBlock) throw new ValidationError(`Unmatched ${keyword} in SQL dump.`);
          if (keyword === "ROLLBACK") db.exec(`ROLLBACK TO ${block}`);
          db.exec(`RELEASE ${block}`);
          inBlock = false;
        } else {
          if (nested && (rollbackTo || keyword === "RELEASE")) {
            throw new ValidationError("Cannot modify named savepoints during a nested import.");
          }
          if (prepared.reader) {
            // Consume all rows so a late expression error aborts the import.
            for (const _row of prepared.iterate()) { /* discard output */ }
          } else {
            prepared.run();
          }
        }
      } catch (error) {
        throw withStatementContext(error, index, statements.length);
      }
    }
    if (inBlock) throw new ValidationError("Unclosed BEGIN in SQL dump.");
  });
}

function importStatements(db, statements) {
  // SQLite dumps disable foreign keys while loading tables out of dependency
  // order. This pragma only takes effect outside a transaction.
  const first = statements[0];
  if (db.inTransaction || getPragmaName(first) !== "FOREIGN_KEYS") {
    return executeDump(db, statements);
  }
  const foreignKeys = db.pragma("foreign_keys", { simple: true });
  try {
    try {
      db.prepare(first).run();
    } catch (error) {
      throw withStatementContext(error, 0, statements.length);
    }
    return executeDump(db, statements, 1);
  } finally {
    db.pragma(`foreign_keys = ${foreignKeys}`);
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
