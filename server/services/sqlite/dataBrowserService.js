const { NotFoundError, ValidationError, mapSqliteError } = require("../../utils/errors");
const { assertValidIdentifier, ensureKnownIdentifier, quoteIdentifier } = require("../../utils/identifier");
const {
  deserializeSqliteValue,
  serializeRow,
  serializeRows,
} = require("../../utils/sqliteTypes");
const { getRawStructureEntries, getTableDetail } = require("./introspection");
const {
  PREVIEW_ROW_COUNT,
  buildSyntheticRows,
  insertSyntheticRows,
} = require("./syntheticDataGenerator");
const { analyzeTable } = require("./tableAdvisor");
const { normalizeTableFilter } = require("./tableFilter");
const { buildTableOrderClause, normalizeTableSort } = require("./tableSort");
const { withWriteTransaction } = require("./writeTransaction");

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 250;

function getBrowserForeignKeys(db, foreignKeys) {
  // REFERENCES parent without a column list uses the parent's declared primary key in key order.
  const primaryKeys = new Map();
  let lookup;
  for (const { referencedTable, mappings } of foreignKeys) {
    if (!mappings.some(mapping => mapping.to == null)) continue;
    if (!primaryKeys.has(referencedTable)) {
      lookup ??= db.prepare("SELECT name FROM pragma_table_info(?, 'main') WHERE pk > 0 ORDER BY pk").pluck();
      try {
        primaryKeys.set(referencedTable, lookup.all(referencedTable));
      } catch (error) {
        // A broken reference must not prevent reading the child table.
        if (error.code !== "SQLITE_ERROR") throw error;
        primaryKeys.set(referencedTable, []);
      }
    }
    const columns = primaryKeys.get(referencedTable);
    if (columns.length !== mappings.length) continue;
    for (const mapping of mappings) {
      if (mapping.to == null) mapping.resolvedTo = columns[mapping.sequence];
    }
  }
  return foreignKeys;
}

// Resolve REFERENCES parent without a column list by key position, not table order.
// Only inspect schema metadata. A filtered sheet may not contain any matching rows.
function getIncomingReferences(db, table) {
  const keySize = table.identityStrategy.type === "primaryKey" ? table.identityStrategy.columns.length : 0;
  return db.prepare(`
    WITH links AS (
      SELECT child.name AS sourceTable, fk."from" AS sourceColumn, fk."to" AS target, fk.seq,
             count(*) OVER (PARTITION BY child.name, fk.id) AS keySize
      FROM main.sqlite_schema AS child CROSS JOIN pragma_foreign_key_list(child.name, 'main') AS fk
      WHERE child.type = 'table' AND fk."table" = ? COLLATE NOCASE
    )
    SELECT DISTINCT sourceTable, sourceColumn, col.name AS targetColumn
    FROM links JOIN pragma_table_xinfo(?, 'main') AS col
      ON col.name = links.target COLLATE NOCASE
      OR (links.target IS NULL AND links.keySize = ? AND col.pk = links.seq + 1)
    ORDER BY sourceTable, sourceColumn
  `).all(table.name, table.name, keySize);
}

function buildRowIdentity(tableDetail, row) {
  if (tableDetail.identityStrategy?.type === "rowid") {
    return {
      kind: "rowid",
      values: {
        rowid: row.__rowid__,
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

function normalizePaginationOptions(options = {}) {
  const limit = Number(options.limit ?? DEFAULT_LIMIT);
  const offset = Number(options.offset ?? 0);

  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new ValidationError(`limit must be an integer between 1 and ${MAX_LIMIT}.`);
  }

  if (!Number.isInteger(offset) || offset < 0) {
    throw new ValidationError("offset must be a non-negative integer.");
  }

  return {
    limit,
    offset,
  };
}

function formatPreviewValue(value) {
  if (value && typeof value === "object" && value.__type === "blob") {
    return `BLOB ${value.sizeBytes ?? 0} bytes`;
  }

  if (value === null) {
    // Both the change comparison and the JSON preview must distinguish NULL from the text "NULL".
    return null;
  }

  if (value === undefined) {
    return "UNDEFINED";
  }

  if (typeof value === "object") {
    return JSON.stringify(value);
  }

  return String(value);
}

function isUnchangedSubmittedValue(currentValue, submittedValue) {
  return formatPreviewValue(currentValue) === formatPreviewValue(submittedValue);
}

function assertDataTableWritable(tableDetail) {
  if (tableDetail.isShadow) {
    throw new ValidationError(
      `Shadow table ${tableDetail.name} is read-only in Data.`
    );
  }
}

// Schema-only preflight for Sheets. SQLite still checks expressions, constraints
// and triggers when the user requests the actual insert.
function defaultInsertBlock(table) {
  if (table.isShadow) return { reason: "Shadow tables are read-only in Data." };
  if (table.isVirtual) return { reason: "Sheets cannot add default rows to virtual tables." };
  if (table.notSafelyUpdatable) return { reason: "Sheets needs a stable identifier for the new row." };

  const identity = table.identityStrategy;
  if (identity.type === "rowid") {
    // Both the SELECT and RETURNING clauses use rowid AS __rowid__, *.
    const masked = table.columns.find(({ name }) => name.toLowerCase() === "rowid" || name === "__rowid__");
    if (masked) return { reason: `Column "${masked.name}" hides the row identifier used by Sheets.` };
  }

  // An INTEGER PRIMARY KEY that aliases rowid has no separate primary index.
  // This distinguishes inline PRIMARY KEY DESC from a table-level PRIMARY KEY (id DESC).
  const autoKey = !table.withoutRowId && identity.type === "primaryKey" &&
    identity.columns.length === 1 && !table.indexes.some(index => index.origin === "pk");
  const missing = table.columns.filter(column => {
    if (column.generated || (!column.notNull && !column.primaryKeyPosition)) return false;
    if (autoKey && column.primaryKeyPosition && column.declaredType === "INTEGER") return false;
    return column.defaultValue == null || /^[\s(]*NULL[\s)]*$/i.test(column.defaultValue);
  });
  if (!missing.length) return null;
  const names = missing.slice(0, 3).map(column => `"${column.name}"`).join(", ");
  const more = missing.length > 3 ? ` and ${missing.length - 3} more` : "";
  return { reason: `Missing required values for ${names}${more}.`, requiresValues: true };
}

function normalizeNewColumnName(tableDetail, name, currentName) {
  const columnName = assertValidIdentifier(name, "Column name").trim();
  if (
    columnName !== currentName &&
    tableDetail.columns.some((column) => column.name.toLowerCase() === columnName.toLowerCase())
  ) {
    throw new ValidationError(`Column already exists: ${columnName}`);
  }
  return columnName;
}

function withDataWrite(connectionManager, operation) {
  connectionManager.assertWritable();
  const db = connectionManager.getActiveDatabase();

  try {
    return withWriteTransaction(db, () => operation(db));
  } catch (error) {
    throw mapSqliteError(error);
  }
}

function getTableData(db, tableName, options = {}, onPage = null) {
  const allowedTableNames = getRawStructureEntries(db)
    .filter((entry) => entry.type === "table")
    .map((entry) => entry.name);
  let safeTableName;

  try {
    safeTableName = ensureKnownIdentifier(tableName, allowedTableNames, "Table name");
  } catch (error) {
    if (error instanceof ValidationError) {
      throw new NotFoundError(`Table not found: ${String(tableName ?? "")}`);
    }

    throw error;
  }

  const tableDetail = getTableDetail(db, safeTableName, { includeRowCount: !onPage });
  const { limit, offset } = normalizePaginationOptions(options);
  const sort = normalizeTableSort(tableDetail, options);
  const filter = normalizeTableFilter(tableDetail, options);
  const selectExpression =
    tableDetail.identityStrategy?.type === "rowid" ? "rowid AS __rowid__, *" : "*";
  const orderClause = buildTableOrderClause(tableDetail, sort);
  const whereClause = filter ? `WHERE ${filter.clause}` : "";
  const statement = db.prepare(
    [
      "SELECT",
      selectExpression,
      "FROM",
      quoteIdentifier(safeTableName),
      whereClause,
      orderClause ? "ORDER BY" : "",
      orderClause,
      "LIMIT ? OFFSET ?",
    ]
      .filter(Boolean)
      .join(" ")
  );
  const rawRows = statement.all(...(filter?.params ?? []), onPage ? limit + 1 : limit, offset);
  const hasMore = rawRows.length > limit;
  if (hasMore) rawRows.pop();
  const columns = statement
    .columns()
    .map((column) => column.name)
    .filter((columnName) => columnName !== "__rowid__");

  const rows = serializeRows(rawRows).map((row) => {
    const identity = buildRowIdentity(tableDetail, row);

    if (Object.prototype.hasOwnProperty.call(row, "__rowid__")) {
      delete row.__rowid__;
    }

    return {
      ...row,
      __identity: identity,
    };
  });

  const insertBlock = defaultInsertBlock(tableDetail);
  const page = {
    name: tableDetail.name,
    type: tableDetail.type,
    tableKind: tableDetail.tableKind,
    isVirtual: Boolean(tableDetail.isVirtual),
    isShadow: Boolean(tableDetail.isShadow),
    readOnly: Boolean(tableDetail.isShadow),
    defaultInsertBlockedReason: insertBlock?.reason ?? null,
    defaultInsertRequiresValues: Boolean(insertBlock?.requiresValues),
    rowCount: null,
    totalRowCount: null,
    limit,
    offset,
    page: Math.floor(offset / limit) + 1,
    pageCount: null,
    columns,
    columnMeta: tableDetail.columns,
    foreignKeys: getBrowserForeignKeys(db, tableDetail.foreignKeys),
    ...(options.includeReferences === "1" ? { incomingReferences: getIncomingReferences(db, tableDetail) } : {}),
    rows,
    identityStrategy: tableDetail.identityStrategy,
    notSafelyUpdatable: tableDetail.notSafelyUpdatable,
    filter: filter
      ? {
          column: filter.column,
          operator: filter.operator,
          value: filter.value,
          matchMode: filter.matchMode,
        }
      : null,
    sort,
  };
  // An empty page beyond offset zero cannot tell us how many rows were skipped.
  const returnedRows = rawRows.length;
  const knownMatches = onPage && !hasMore && (offset === 0 || returnedRows > 0)
    ? offset + returnedRows
    : null;
  const countSql = `SELECT COUNT(*) AS count FROM ${quoteIdentifier(safeTableName)}`;
  function readCounts() {
    const totalRowCount = onPage ? db.prepare(countSql).get().count : tableDetail.rowCount;
    const rowCount = filter
      ? knownMatches ?? db.prepare(`${countSql} ${whereClause}`).get(...filter.params).count
      : totalRowCount ?? returnedRows;
    return { rowCount, totalRowCount, pageCount: Math.max(1, Math.ceil(rowCount / limit)) };
  }

  // The caller holds the read transaction while the transport flushes the page.
  if (onPage) return Promise.resolve(onPage({ ...page, hasMore })).then(readCounts);
  return { ...page, ...readCounts() };
}

class DataBrowserService {
  constructor({ connectionManager }) {
    this.connectionManager = connectionManager;
  }

  listTables() {
    const db = this.connectionManager.getActiveDatabase();

    return getRawStructureEntries(db)
      .filter((entry) => entry.type === "table")
      .map((entry) => {
        const columnCount = db
          .prepare(`PRAGMA table_xinfo(${quoteIdentifier(entry.name)})`)
          .all()
          .filter((column) => Number(column.hidden ?? 0) === 0).length;

        return {
          name: entry.name,
          columnCount,
          tableKind: entry.tableKind ?? "table",
          isVirtual: Boolean(entry.isVirtual),
          isShadow: Boolean(entry.isShadow),
        };
      });
  }

  getTableData(tableName, options = {}) {
    return getTableData(this.connectionManager.getActiveDatabase(), tableName, options);
  }

  getTableRow(tableName, payload = {}) {
    const db = this.connectionManager.getActiveDatabase();
    const tableDetail = getTableDetail(db, tableName, { includeRowCount: false });
    const identity = payload.identity ?? null;

    if (tableDetail.notSafelyUpdatable) {
      throw new ValidationError(
        `Table ${tableName} has no stable row identity, so a specific row cannot be targeted.`
      );
    }

    const where = this.buildWhereClause(tableDetail, identity);
    const row = this.getRowByIdentity(db, tableDetail, where);

    if (!row) {
      throw new NotFoundError(`Row not found in table: ${tableName}`);
    }

    return {
      tableName,
      row,
    };
  }

  updateTableRow(tableName, payload = {}) {
    return withDataWrite(this.connectionManager, (db) => {
      const updatePlan = this.buildUpdatePlan(db, tableName, payload);

      const result = db.prepare(updatePlan.sql).run(...updatePlan.params);
      if (result.changes !== 1) {
        throw new ValidationError("A row update must affect exactly one row.");
      }

      const updatedRow = this.getRowByIdentity(db, updatePlan.tableDetail, updatePlan.where);

      if (!updatedRow) {
        throw new NotFoundError(`Row not found in table: ${tableName}`);
      }

      return {
        tableName,
        row: updatedRow,
      };
    });
  }

  previewTableRowUpdate(tableName, payload = {}) {
    this.connectionManager.assertWritable();

    const db = this.connectionManager.getActiveDatabase();
    const updatePlan = this.buildUpdatePlan(db, tableName, payload);

    return {
      tableName: updatePlan.tableDetail.name,
      sql: updatePlan.sql,
      params: updatePlan.params.map((value, index) => ({
        index: index + 1,
        value: formatPreviewValue(value),
      })),
      changes: updatePlan.changes,
      warnings: updatePlan.warnings,
    };
  }

  deleteTableRow(tableName, payload = {}) {
    return withDataWrite(this.connectionManager, (db) => {
      const allowedTableNames = getRawStructureEntries(db)
        .filter((entry) => entry.type === "table")
        .map((entry) => entry.name);
      let safeTableName;

      try {
        safeTableName = ensureKnownIdentifier(tableName, allowedTableNames, "Table name");
      } catch (error) {
        if (error instanceof ValidationError) {
          throw new NotFoundError(`Table not found: ${String(tableName ?? "")}`);
        }

        throw error;
      }

      const tableDetail = getTableDetail(db, safeTableName, { includeRowCount: false });
      const identity = payload.identity ?? null;

      assertDataTableWritable(tableDetail);

      if (tableDetail.notSafelyUpdatable) {
        throw new ValidationError(
          `Table ${tableName} cannot be safely updated because it has no stable row identity.`
        );
      }

      const where = this.buildWhereClause(tableDetail, identity);
      const result = db
        .prepare(
          ["DELETE FROM", quoteIdentifier(safeTableName), "WHERE", where.clause].join(" ")
        )
        .run(...where.params);

      if (!result.changes) {
        throw new NotFoundError(`Row not found in table: ${tableName}`);
      }

      if (result.changes !== 1) {
        throw new ValidationError("A row deletion must affect exactly one row.");
      }

      return {
        tableName: safeTableName,
        deleted: true,
        identity,
        affectedRowCount: result.changes,
      };
    });
  }

  insertTableRow(tableName) {
    return withDataWrite(this.connectionManager, (db) => {
      const tableDetail = getTableDetail(db, tableName, { includeRowCount: false });

      assertDataTableWritable(tableDetail);

      const selectExpression =
        tableDetail.identityStrategy?.type === "rowid" ? "rowid AS __rowid__, *" : "*";
      // Add row must never silently replace a row on a UNIQUE conflict.
      const rawRow = db
        .prepare(
          `INSERT OR ABORT INTO ${quoteIdentifier(tableDetail.name)} DEFAULT VALUES RETURNING ${selectExpression}`
        )
        .get();

      if (!rawRow) {
        throw new ValidationError(`No row was inserted into table: ${tableName}`);
      }

      const serialized = serializeRow(rawRow);
      const identity = buildRowIdentity(tableDetail, serialized);

      delete serialized.__rowid__;

      return {
        tableName: tableDetail.name,
        inserted: true,
        row: {
          ...serialized,
          __identity: identity,
        },
      };
    });
  }

  addTableColumn(tableName, payload = {}) {
    return withDataWrite(this.connectionManager, (db) => {
      const tableDetail = getTableDetail(db, tableName, { includeRowCount: false });

      assertDataTableWritable(tableDetail);
      const columnName = normalizeNewColumnName(tableDetail, payload.name);

      // ALTER TABLE cannot bind identifiers. SQLite's %w doubles quotes inside each quoted name.
      const sql = db
        .prepare(`SELECT printf('ALTER TABLE "%w" ADD COLUMN "%w" TEXT', ?, ?)`)
        .pluck()
        .get(tableDetail.name, columnName);
      db.prepare(sql).run();

      return {
        tableName: tableDetail.name,
        columnName,
        added: true,
      };
    });
  }

  renameTableColumn(tableName, columnName, payload = {}) {
    return withDataWrite(this.connectionManager, (db) => {
      const tableDetail = getTableDetail(db, tableName, { includeRowCount: false });
      const currentColumnName = ensureKnownIdentifier(
        columnName,
        tableDetail.columns.map((column) => column.name),
        "Column name"
      );

      assertDataTableWritable(tableDetail);
      const nextColumnName = normalizeNewColumnName(tableDetail, payload.name, currentColumnName);

      if (currentColumnName !== nextColumnName) {
        const sql = db
          .prepare(`SELECT printf('ALTER TABLE "%w" RENAME COLUMN "%w" TO "%w"', ?, ?, ?)`)
          .pluck()
          .get(tableDetail.name, currentColumnName, nextColumnName);
        db.prepare(sql).run();
      }

      return {
        tableName: tableDetail.name,
        previousColumnName: currentColumnName,
        columnName: nextColumnName,
        renamed: currentColumnName !== nextColumnName,
      };
    });
  }

  deleteTableColumn(tableName, columnName) {
    return withDataWrite(this.connectionManager, (db) => {
      const tableDetail = getTableDetail(db, tableName, { includeRowCount: false });
      const currentColumnName = ensureKnownIdentifier(
        columnName,
        tableDetail.columns.map((column) => column.name),
        "Column name"
      );

      assertDataTableWritable(tableDetail);

      if (tableDetail.columns.filter((column) => column.visible).length <= 1) {
        throw new ValidationError("A table must keep at least one column.");
      }
      if (tableDetail.columns.some(column => column.name === currentColumnName && column.primaryKeyPosition > 0)) {
        throw new ValidationError("A primary key column cannot be deleted.");
      }
      // Recheck inside the write transaction in case another connection changed the schema.
      if (getIncomingReferences(db, tableDetail).some(link => link.targetColumn === currentColumnName)) {
        throw new ValidationError("A foreign key references this column.");
      }

      db.exec(
        `ALTER TABLE ${quoteIdentifier(tableDetail.name)} DROP COLUMN ${quoteIdentifier(
          currentColumnName
        )}`
      );

      return {
        tableName: tableDetail.name,
        columnName: currentColumnName,
        deleted: true,
      };
    });
  }

  previewSyntheticRows(tableName, payload = {}) {
    const db = this.connectionManager.getActiveDatabase();
    const tableDetail = getTableDetail(db, tableName, { includeRowCount: false });
    const preview = buildSyntheticRows(db, tableDetail, payload, { limit: PREVIEW_ROW_COUNT });

    return {
      tableName: tableDetail.name,
      rowCount: preview.rowCount,
      previewRowCount: preview.previewRowCount,
      columns: preview.columns,
      rows: serializeRows(preview.rows),
      mappings: preview.mappings,
    };
  }

  insertSyntheticRows(tableName, payload = {}) {
    return withDataWrite(this.connectionManager, (db) => {
      const tableDetail = getTableDetail(db, tableName, { includeRowCount: false });

      assertDataTableWritable(tableDetail);

      return insertSyntheticRows(db, tableDetail, payload);
    });
  }

  analyzeTable(tableName) {
    const db = this.connectionManager.getActiveDatabase();

    return analyzeTable(db, tableName);
  }

  buildWhereClause(tableDetail, identity) {
    if (tableDetail.identityStrategy?.type === "rowid") {
      const rowid = identity?.values?.rowid;

      if (rowid === undefined) {
        throw new ValidationError("rowid is required to update this row.");
      }

      return {
        clause: "rowid IS ?",
        params: [deserializeSqliteValue(rowid)],
      };
    }

    if (tableDetail.identityStrategy?.type === "primaryKey") {
      const columns = tableDetail.identityStrategy.columns ?? [];

      if (!columns.length) {
        throw new ValidationError("Primary key columns are required to update this row.");
      }

      return {
        clause: columns.map((columnName) => `${quoteIdentifier(columnName)} IS ?`).join(" AND "),
        params: columns.map((columnName) => {
          if (!Object.prototype.hasOwnProperty.call(identity?.values ?? {}, columnName)) {
            throw new ValidationError(`Missing primary key value for ${columnName}.`);
          }

          return deserializeSqliteValue(identity.values[columnName]);
        }),
      };
    }

    throw new ValidationError(
      `Table ${tableDetail.name} cannot be updated because it has no stable row identity.`
    );
  }

  buildUpdatePlan(db, tableName, payload = {}) {
    const tableDetail = getTableDetail(db, tableName, { includeRowCount: false });
    const values = payload.values ?? {};
    const identity = payload.identity ?? null;

    assertDataTableWritable(tableDetail);

    if (tableDetail.notSafelyUpdatable) {
      throw new ValidationError(
        `Table ${tableName} cannot be safely updated because it has no stable row identity.`
      );
    }

    const where = this.buildWhereClause(tableDetail, identity);
    const currentRow = this.getRowByIdentity(db, tableDetail, where);

    if (!currentRow) {
      throw new NotFoundError(`Row not found in table: ${tableName}`);
    }

    const identityColumnSet = new Set(
      tableDetail.identityStrategy?.type === "primaryKey"
        ? tableDetail.identityStrategy.columns
        : []
    );
    const editableColumns = tableDetail.columns.filter(
      (column) => column.visible && !column.generated && !identityColumnSet.has(column.name)
    );
    const providedColumns = editableColumns.filter((column) =>
      Object.prototype.hasOwnProperty.call(values, column.name)
    );
    const columnsToUpdate = providedColumns.filter(
      (column) => !isUnchangedSubmittedValue(currentRow[column.name], values[column.name])
    );

    if (!columnsToUpdate.length) {
      throw new ValidationError(
        providedColumns.length
          ? "No row values changed."
          : "No editable column values were provided."
      );
    }

    const setClause = columnsToUpdate
      .map((column) => `${quoteIdentifier(column.name)} = ?`)
      .join(", ");
    const setParams = columnsToUpdate.map((column) =>
      deserializeSqliteValue(values[column.name])
    );
    const sql = [
      "UPDATE",
      quoteIdentifier(tableDetail.name),
      "SET",
      setClause,
      "WHERE",
      where.clause,
    ].join(" ");

    return {
      tableDetail,
      where,
      sql,
      params: [...setParams, ...where.params],
      changes: columnsToUpdate.map((column) => ({
        column: column.name,
        oldValue: formatPreviewValue(currentRow[column.name]),
        newValue: formatPreviewValue(values[column.name]),
      })),
      warnings:
        tableDetail.identityStrategy?.type === "primaryKey" &&
        (tableDetail.identityStrategy.columns?.length ?? 0) > 1
          ? ["This update targets a row through a composite primary key."]
          : [],
    };
  }

  getRowByIdentity(db, tableDetail, where) {
    const selectExpression =
      tableDetail.identityStrategy?.type === "rowid" ? "rowid AS __rowid__, *" : "*";
    const row = db
      .prepare(
        [
          "SELECT",
          selectExpression,
          "FROM",
          quoteIdentifier(tableDetail.name),
          "WHERE",
          where.clause,
        ].join(" ")
      )
      .get(...where.params);

    if (!row) {
      return null;
    }

    const serialized = serializeRow(row);
    const identity = buildRowIdentity(tableDetail, serialized);

    if (Object.prototype.hasOwnProperty.call(serialized, "__rowid__")) {
      delete serialized.__rowid__;
    }

    return {
      ...serialized,
      __identity: identity,
    };
  }
}

module.exports = {
  DataBrowserService,
  getTableData,
};
