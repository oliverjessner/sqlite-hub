const { mapSqliteError, ValidationError } = require("../../utils/errors");
const { quoteIdentifier } = require("../../utils/identifier");
const { getTableDetail } = require("./introspection");
const { withWriteTransaction } = require("./writeTransaction");
const { analyzeTableDesignerChanges } = require("./tableDesigner/changeAnalysis");
const {
  SUPPORTED_TABLE_DESIGNER_TYPES,
  buildTableDesignerDraft,
  listDesignerTables,
  normalizeDesignerType,
} = require("./tableDesigner/schemaMapping");
const {
  normalizeDraftPayload,
  validateTableDesignerDraft,
} = require("./tableDesigner/validation");
const { buildCreateTableSql, buildInsertRowsSql } = require("./tableDesigner/sql");

function getImportedFillColumns(draft) {
  return draft.columns.filter(
    (column) => !column.deleted && Number.isInteger(column.importedValueIndex)
  );
}

function getImportedRows(draft) {
  return Array.isArray(draft.importRows) && draft.importRows.length
    ? draft.importRows
    : draft.importedCsvRows ?? [];
}

function coerceImportedCellValue(column, value) {
  if (value === null || value === undefined) {
    return null;
  }

  const normalizedValue =
    typeof value === "object" ? JSON.stringify(value) : value;
  const type = normalizeDesignerType(column.type);
  const textValue = String(normalizedValue ?? "");
  const trimmedValue = textValue.trim();

  if (!trimmedValue) {
    return ["TEXT", "DATE", "DATETIME"].includes(type) ? "" : null;
  }

  if (typeof normalizedValue === "boolean") {
    return normalizedValue ? 1 : 0;
  }

  if (type === "BOOLEAN") {
    const normalized = trimmedValue.toLowerCase();

    if (["true", "yes", "1"].includes(normalized)) {
      return 1;
    }

    if (["false", "no", "0"].includes(normalized)) {
      return 0;
    }
  }

  if (type === "INTEGER" && /^-?\d+$/.test(trimmedValue)) {
    return Number(trimmedValue);
  }

  if (
    ["REAL", "NUMERIC"].includes(type) &&
    /^-?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?$/i.test(trimmedValue)
  ) {
    return Number(trimmedValue);
  }

  return textValue;
}

function insertImportedRows(db, draft) {
  const importRows = getImportedRows(draft);

  if (!draft.fillImportedRows || !importRows.length) {
    return;
  }

  const importedColumns = getImportedFillColumns(draft);

  if (!importedColumns.length) {
    return;
  }

  const insertStatement = db.prepare(
    buildInsertRowsSql(
      db,
      draft.tableName,
      importedColumns.map((column) => column.name)
    )
  );

  importRows.forEach((row, index) => {
    const result = insertStatement.run(
      importedColumns.map((column) =>
        coerceImportedCellValue(column, row[column.importedValueIndex])
      )
    );
    if (result.changes !== 1) {
      throw new ValidationError(`Imported row ${index + 1} was not inserted.`);
    }
  });
}

function insertDuplicateRows(db, draft) {
  const expected = draft.fillImportedRows ? draft.importSourceRowCount : 0;
  const table = `main.${quoteIdentifier(draft.tableName)}`;
  if (expected) {
    const columns = getImportedFillColumns(draft);
    const names = columns.map(column => quoteIdentifier(column.name)).join(", ");
    const parameters = columns.map(() => "?").join(", ");
    // Override schema-level IGNORE/REPLACE. RETURNING exposes SQLite's affinity
    // conversions, and safeIntegers keeps INTEGER distinct from integral REAL.
    const insert = db.prepare(
      `INSERT OR ABORT INTO ${table} (${names}) VALUES (${parameters}) RETURNING ${names}`
    ).raw().safeIntegers();
    draft.importRows.forEach((row, index) => {
      const values = columns.map(column => row[column.importedValueIndex]);
      const stored = insert.get(values);
      if (!stored) throw new ValidationError(`Duplicate row ${index + 1} was not inserted.`);
      values.forEach((value, position) => {
        const actual = stored[position];
        const matches = Buffer.isBuffer(value)
          ? Buffer.isBuffer(actual) && actual.equals(value)
          : actual === value;
        if (!matches) {
          throw new ValidationError(
            `Column ${columns[position].name} would change the value or SQLite type in row ${index + 1}. ` +
            "Choose a compatible type or BLOB for mixed values."
          );
        }
      });
    });
  }
  const written = db.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
  if (Number(written) !== expected) {
    throw new ValidationError(`Expected ${expected} duplicate rows but found ${written}.`);
  }
}

function normalizeCheckExpressionSql(expression) {
  const normalized = String(expression ?? "").trim();

  if (/^CHECK\s*\(/i.test(normalized)) {
    return normalized;
  }

  return `CHECK (${normalized})`;
}

function assertSafeCheckExpressionFragment(expression) {
  const normalized = String(expression ?? "").trim();

  if (
    normalized.includes("\0") ||
    normalized.includes(";") ||
    normalized.includes("--") ||
    normalized.includes("/*") ||
    normalized.includes("*/")
  ) {
    throw new ValidationError(
      "CHECK expression must be a single SQL fragment without statement separators or comments.",
      {
        code: "CHECK_EXPRESSION_INVALID_FRAGMENT",
      }
    );
  }
}

class TableDesignerService {
  constructor({ connectionManager }) {
    this.connectionManager = connectionManager;
  }

  getOverview() {
    const db = this.connectionManager.getActiveDatabase();

    return {
      tables: listDesignerTables(db),
      supportedTypes: SUPPORTED_TABLE_DESIGNER_TYPES,
    };
  }

  getTableDraft(tableName) {
    const db = this.connectionManager.getActiveDatabase();
    const tableDetail = getTableDetail(db, tableName, { includeRowCount: false });

    return {
      draft: buildTableDesignerDraft(tableDetail),
      supportedTypes: SUPPORTED_TABLE_DESIGNER_TYPES,
    };
  }

  saveDraft(payload = {}) {
    this.connectionManager.assertWritable();

    const db = this.connectionManager.getActiveDatabase();
    const draft = normalizeDraftPayload(payload.draft ?? payload);

    try {
      return withWriteTransaction(db, () => {
        const catalogTables = listDesignerTables(db);
        const originalDraft =
          draft.mode === "edit"
            ? buildTableDesignerDraft(
                getTableDetail(db, draft.originalTableName, { includeRowCount: false })
              )
            : null;

        validateTableDesignerDraft(draft, {
          catalogTables,
          originalDraft,
        });

        const analysis = analyzeTableDesignerChanges({ db, draft, originalDraft });

        if (!analysis.dirty) {
          return {
            savedTableName: draft.mode === "edit" ? draft.originalTableName : draft.tableName,
            executedSql: [],
            draft: originalDraft ?? draft,
            tables: catalogTables,
          };
        }

        if (!analysis.executable) {
          throw new ValidationError(
            "This schema change set would require a SQLite table rebuild. Table Designer v2 keeps the SQL preview available but will not execute those changes automatically.",
            {
              code: "TABLE_DESIGNER_REBUILD_REQUIRED",
              warnings: analysis.warnings,
            }
          );
        }

        for (const statement of analysis.statements) {
          db.prepare(statement).run();
        }
        if (draft.mode === "create") {
          if (draft.importFormat === "duplicate") insertDuplicateRows(db, draft);
          else insertImportedRows(db, draft);
        }

        const savedTableName = draft.tableName;
        const nextDraft = buildTableDesignerDraft(
          getTableDetail(db, savedTableName, { includeRowCount: false })
        );

        return {
          savedTableName,
          executedSql: analysis.statements,
          draft: nextDraft,
          tables: listDesignerTables(db),
        };
      });
    } catch (error) {
      throw mapSqliteError(error);
    }
  }

  validateCheckExpression(payload = {}) {
    const db = this.connectionManager.getActiveDatabase();
    const draft = normalizeDraftPayload(payload.draft ?? {});
    const expression = String(payload.expression ?? "").trim();

    if (!expression) {
      throw new ValidationError("CHECK expression is required.", {
        code: "CHECK_EXPRESSION_REQUIRED",
      });
    }

    assertSafeCheckExpressionFragment(expression);

    const columns = draft.columns.filter((column) => !column.deleted && column.name);

    if (!columns.length) {
      throw new ValidationError("At least one named column is required to validate a CHECK expression.", {
        code: "CHECK_VALIDATION_COLUMNS_REQUIRED",
      });
    }

    const tempTableName = `__sqlite_hub_check_validation_${Date.now()}_${Math.random()
      .toString(16)
      .slice(2)}`;
    const tempDraft = {
      ...draft,
      tableName: tempTableName,
      columns,
      checkConstraints: [
        {
          id: "check:validation",
          expression,
        },
      ],
    };
    const createSql = buildCreateTableSql(db, tempDraft).replace(/^CREATE TABLE\s+/i, "CREATE TEMP TABLE ");

    try {
      // SQLite resolves CHECK expressions at prepare time, without changing the temp schema.
      db.prepare(createSql);
      return {
        valid: true,
        generatedSql: normalizeCheckExpressionSql(expression),
      };
    } catch (error) {
      throw mapSqliteError(error);
    }
  }
}

module.exports = {
  TableDesignerService,
};
