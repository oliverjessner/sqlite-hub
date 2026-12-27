const { ValidationError, errorResponse, mapSqliteError } = require("../../utils/errors");
const { normalizeDeclaredType, serializeRows, serializeTypedRows } = require("../../utils/sqliteTypes");
const { getTableDetail } = require("./introspection");
const { getFirstKeyword, getPragmaDetails, splitSqlStatements } = require("./sqlStatements");
const { executeSqlBatch } = require("./sqlBatch");

const DEFAULT_RESULT_ROW_LIMIT = 5000;
const pragmaReadersWithArguments = new Set([
  "TABLE_INFO", "TABLE_XINFO", "TABLE_LIST", "INDEX_INFO", "INDEX_XINFO", "INDEX_LIST",
  "FOREIGN_KEY_LIST", "FOREIGN_KEY_CHECK", "INTEGRITY_CHECK", "QUICK_CHECK",
]);
const maintenancePragmas = new Set(["OPTIMIZE", "WAL_CHECKPOINT", "INCREMENTAL_VACUUM", "SHRINK_MEMORY"]);

function prepareReadOnlyQuery(db, statement, index, options = {}) {
  const { keyword = getFirstKeyword(statement), code = "VALIDATION_ERROR" } = options;
  const message = `Statement ${index + 1} is blocked by the read-only query guard. Queries must return rows without changing data or settings.`;
  let journalModeQuery = false;
  if (keyword === "PRAGMA" || keyword === "EXPLAIN") {
    const { name, hasArgument } = getPragmaDetails(statement);
    if (maintenancePragmas.has(name) || (hasArgument && !pragmaReadersWithArguments.has(name))) {
      throw new ValidationError(message, { code });
    }
    journalModeQuery = name === "JOURNAL_MODE" && !hasArgument;
  }

  const prepared = db.prepare(statement);
  // RETURNING yields rows for writes. SQLite also flags EXPLAIN of writes and
  // the journal_mode getter as writable, although neither executes a write.
  if (!prepared.reader || (!prepared.readonly && keyword !== "EXPLAIN" && !journalModeQuery)) {
    throw new ValidationError(message, { code });
  }
  return prepared;
}

function normalizeResultRowLimit(value) {
  if (value === null || value === false) {
    return null;
  }

  const normalized = value === undefined ? DEFAULT_RESULT_ROW_LIMIT : Number(value);

  if (!Number.isInteger(normalized) || normalized < 1) {
    throw new ValidationError("SQL result row limit must be a positive integer or null.");
  }

  return normalized;
}

function readResultRows(prepared, rowLimit) {
  if (rowLimit === null) {
    return {
      rows: prepared.all(),
      truncated: false,
    };
  }

  const rows = [];
  let truncated = false;

  for (const row of prepared.iterate()) {
    if (rows.length >= rowLimit) {
      truncated = true;
      break;
    }

    rows.push(row);
  }

  return { rows, truncated };
}

function getSerializedMemoryBytes(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value ?? null), "utf8");
  } catch {
    return 0;
  }
}

function buildRowIdentity(tableDetail, row) {
  if (tableDetail.identityStrategy?.type === "rowid") {
    return {
      kind: "rowid",
      values: {
        rowid: row.rowid,
      },
    };
  }

  if (tableDetail.identityStrategy?.type === "primaryKey") {
    return {
      kind: "primaryKey",
      columns: tableDetail.identityStrategy.columns,
      values: Object.fromEntries(
        tableDetail.identityStrategy.columns.map((columnName) => [columnName, row[columnName]])
      ),
    };
  }

  return null;
}

function getEditableResultReason(tableDetail) {
  if (tableDetail.notSafelyUpdatable) {
    return "This result table has no stable identity column, so rows cannot be edited safely.";
  }

  if (tableDetail.identityStrategy?.type === "primaryKey") {
    return "Include all primary key columns in the query result to edit rows here.";
  }

  if (tableDetail.identityStrategy?.type === "rowid") {
    return "Include rowid in the query result to edit rows for tables without a primary key.";
  }

  return "Only direct single-table SELECT results can be edited here.";
}

function mapEditableColumns(tableDetail, columnDefinitions) {
  const tableColumnsByName = new Map(
    tableDetail.columns.map((column) => [column.name, column])
  );
  const foreignKeyColumnNames = new Set(
    (tableDetail.foreignKeys ?? []).flatMap((foreignKey) =>
      (foreignKey.mappings ?? [])
        .map((mapping) => String(mapping.from ?? "").trim())
        .filter(Boolean)
    )
  );
  const identityColumns = new Set(
    tableDetail.identityStrategy?.type === "primaryKey"
      ? tableDetail.identityStrategy.columns ?? []
      : tableDetail.identityStrategy?.type === "rowid"
        ? ["rowid"]
        : []
  );

  return columnDefinitions.map((definition) => {
    const isRowId = definition.column === "rowid";
    const columnMeta = isRowId ? null : tableColumnsByName.get(definition.column) ?? null;

    return {
      resultName: definition.name,
      sourceColumn: definition.column,
      sourceTable: definition.table,
      visible: isRowId ? true : Boolean(columnMeta?.visible),
      generated: Boolean(columnMeta?.generated),
      identity: identityColumns.has(definition.column),
      declaredType: columnMeta?.declaredType ?? "",
      affinity: columnMeta?.affinity ?? "",
      primaryKeyPosition: Number(columnMeta?.primaryKeyPosition ?? 0),
      foreignKey: foreignKeyColumnNames.has(definition.column),
      notNull: Boolean(columnMeta?.notNull),
      allowedValues: columnMeta?.allowedValues ?? [],
    };
  });
}

function buildTableMeta(tableDetail) {
  return {
    columns: (tableDetail.columns ?? []).map((column) => ({
      name: column.name,
      declaredType: column.declaredType,
      affinity: column.affinity,
      primaryKeyPosition: Number(column.primaryKeyPosition ?? 0),
      foreignKey: (tableDetail.foreignKeys ?? []).some((foreignKey) =>
        (foreignKey.mappings ?? []).some((mapping) => mapping.from === column.name)
      ),
    })),
    foreignKeys: tableDetail.foreignKeys ?? [],
  };
}

function hasRequiredIdentityColumns(tableDetail, editableColumns) {
  const availableSourceColumns = new Set(editableColumns.map((column) => column.sourceColumn));

  if (tableDetail.identityStrategy?.type === "primaryKey") {
    return (tableDetail.identityStrategy.columns ?? []).every((columnName) =>
      availableSourceColumns.has(columnName)
    );
  }

  if (tableDetail.identityStrategy?.type === "rowid") {
    return availableSourceColumns.has("rowid");
  }

  return false;
}

function buildIdentityRowFromResult(editableColumns, row) {
  return Object.fromEntries(
    editableColumns.map((column) => [column.sourceColumn, row[column.resultName]])
  );
}

function resolveEditableResult(db, columnDefinitions, serializedRows) {
  if (!columnDefinitions.length) {
    return null;
  }

  const directColumns = columnDefinitions.filter(
    (definition) => definition.table && definition.column && definition.database === "main"
  );

  if (directColumns.length !== columnDefinitions.length) {
    return {
      enabled: false,
      reason: "Only direct single-table SELECT results can be edited here.",
    };
  }

  const [firstColumn] = directColumns;
  const sameSourceTable = directColumns.every(
    (definition) =>
      definition.table === firstColumn.table && definition.database === firstColumn.database
  );

  if (!sameSourceTable) {
    return {
      enabled: false,
      reason: "Only direct single-table SELECT results can be edited here.",
    };
  }

  const tableDetail = getTableDetail(db, firstColumn.table, {
    includeRowCount: false,
  });

  if (tableDetail.type !== "table" || tableDetail.isShadow) {
    return {
      enabled: false,
      tableName: firstColumn.table,
      reason: tableDetail.isShadow ? "Shadow tables are read-only." : "Only table results can be edited here.",
    };
  }

  const editableColumns = mapEditableColumns(tableDetail, columnDefinitions);

  if (!hasRequiredIdentityColumns(tableDetail, editableColumns)) {
    return {
      enabled: false,
      tableName: tableDetail.name,
      reason: getEditableResultReason(tableDetail),
      columns: editableColumns,
      identityStrategy: tableDetail.identityStrategy,
      tableMeta: buildTableMeta(tableDetail),
    };
  }

  const rows = serializedRows.map((row) => {
    const identityRow = buildIdentityRowFromResult(editableColumns, row);

    return {
      ...row,
      __identity: buildRowIdentity(tableDetail, identityRow),
    };
  });

  return {
    enabled: true,
    tableName: tableDetail.name,
    reason: "",
    columns: editableColumns,
    identityStrategy: tableDetail.identityStrategy,
    tableMeta: buildTableMeta(tableDetail),
    rows,
  };
}

class SqlExecutor {
  constructor({ connectionManager, appStateStore }) {
    this.connectionManager = connectionManager;
    this.appStateStore = appStateStore;
  }

  execute(sql, options = {}) {
    if (typeof sql !== "string" || !sql.trim()) {
      throw new ValidationError("SQL text is required.");
    }

    const db = this.connectionManager.getActiveDatabase();
    const connection = this.connectionManager.getActiveConnection();
    const statements = splitSqlStatements(sql);
    const rowLimit = normalizeResultRowLimit(options.maxRows);

    if (statements.length === 0) {
      throw new ValidationError("No executable SQL statements were found.");
    }

    const startedAt = Date.now();
    const results = [];
    let lastResultSet = null;
    let resultMetadata;
    let totalChanges = 0;
    try {
      executeSqlBatch(db, statements, (statement, index, keyword) => {
        const prepared = options.requireReader
          ? prepareReadOnlyQuery(db, statement, index, { keyword })
          : db.prepare(statement);

        if (prepared.reader) {
          const typed = options.resultMode === "editor" || options.resultMode === "duplicate";
          if (typed) prepared.safeIntegers();
          const { rows, truncated } = readResultRows(prepared, rowLimit);
          const columnDefinitions = prepared.columns();
          const numericHints = options.resultMode === "editor" ? [] : undefined;
          const serializedRows = typed
            ? serializeTypedRows(rows, { blobMode: options.blobMode, numericHints })
            : serializeRows(rows, { blobMode: options.blobMode });
          if (typed) {
            resultMetadata = {
              columnAffinities: columnDefinitions.map(column => normalizeDeclaredType(column.type).affinity),
              ...(numericHints?.length ? { numericHints } : {}),
            };
          }
          const columns = columnDefinitions.map((column) => column.name);
          const editableResult = options.resultMode === "duplicate" || columns.includes("__identity")
            ? null
            : resolveEditableResult(db, columnDefinitions, serializedRows);
          const result = {
            index,
            sql: statement,
            keyword,
            kind: "resultSet",
            rowCount: serializedRows.length,
            truncated,
            rowLimit,
            columns,
            rows: editableResult?.rows ?? serializedRows,
            editing: editableResult
              ? {
                  enabled: editableResult.enabled,
                  tableName: editableResult.tableName ?? null,
                  reason: editableResult.reason ?? "",
                  columns: editableResult.columns ?? [],
                  identityStrategy: editableResult.identityStrategy ?? null,
                  tableMeta: editableResult.tableMeta ?? null,
                }
              : null,
          };
          results.push(result);
          lastResultSet = result;
          return;
        }

        const info = prepared.run();
        totalChanges += info.changes;
        results.push({
          index,
          sql: statement,
          keyword,
          kind: "mutation",
          changes: info.changes,
          lastInsertRowid:
            keyword === "INSERT" || keyword === "REPLACE"
              ? typeof info.lastInsertRowid === "bigint"
                ? Number(info.lastInsertRowid)
                : info.lastInsertRowid
              : null,
        });
      }, {
        requireClosedTransaction: options.requireClosedTransaction,
        onTransactionStart: options.onTransactionStart,
      });
    } catch (error) {
      const normalizedError = mapSqliteError(error);

      if (options.persistHistory !== false) {
        try {
          this.appStateStore.recordQueryExecution({
            databaseKey: connection.id,
            rawSql: sql,
            status: "error",
            durationMs: Date.now() - startedAt,
            rowCount: lastResultSet?.rowCount ?? null,
            // Attempted changes may have rolled back. Explicit commits can also
            // have taken effect, so there is no reliable count for a failed run.
            affectedRows: null,
            errorMessage: errorResponse(normalizedError).message,
            executedBy: options.executedBy,
          });
        } catch (recordingError) {
          console.warn(
            `Failed to record SQL query history error for ${connection.id}: ${recordingError.message}`
          );
        }
      }

      throw normalizedError;
    }

    const timingMs = Date.now() - startedAt;
    const payload = {
      sql,
      statementCount: statements.length,
      statements: results,
      rows: lastResultSet?.rows ?? [],
      columns: lastResultSet?.columns ?? [],
      ...resultMetadata,
      editing: lastResultSet?.editing ?? null,
      truncated: Boolean(lastResultSet?.truncated),
      rowLimit: lastResultSet ? lastResultSet.rowLimit : null,
      affectedRowCount: totalChanges,
      resultKind: lastResultSet ? "resultSet" : results.at(-1)?.kind ?? "unknown",
    };
    payload.memoryBytes = getSerializedMemoryBytes(payload);

    let historyId = null;

    if (options.persistHistory !== false) {
      try {
        historyId = this.appStateStore.recordQueryExecution({
          databaseKey: connection.id,
          rawSql: sql,
          status: "success",
          durationMs: timingMs,
          rowCount: lastResultSet?.rowCount ?? null,
          affectedRows: totalChanges,
          executedBy: options.executedBy,
        });
      } catch (error) {
        // History lives in another database. Do not report a committed write as failed.
        payload.warnings = ["SQL executed successfully, but the query history could not be saved."];
        console.warn(`Failed to record query history for ${connection.id}: ${error.message}`);
      }
    }

    return {
      ...payload,
      timingMs,
      historyId,
    };
  }
}

module.exports = {
  DEFAULT_RESULT_ROW_LIMIT,
  SqlExecutor,
  normalizeResultRowLimit,
  prepareReadOnlyQuery,
  readResultRows,
  splitSqlStatements,
};
