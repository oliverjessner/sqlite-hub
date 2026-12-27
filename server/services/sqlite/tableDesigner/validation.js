const { ValidationError } = require("../../../utils/errors");
const { assertValidIdentifier } = require("../../../utils/identifier");
const { normalizeDesignerType } = require("./schemaMapping");

function normalizeBoolean(value) {
  return value === true || value === "true" || value === 1 || value === "1";
}

function normalizeSqlFragment(value) {
  return String(value ?? "").trim();
}

function normalizeImportFormat(value) {
  const normalized = String(value ?? "").trim().toLowerCase();

  return ["csv", "tsv", "json", "duplicate"].includes(normalized) ? normalized : "";
}

function normalizeImportedCellValue(value) {
  if (value === null || value === undefined) {
    return null;
  }

  if (["boolean", "number", "string"].includes(typeof value)) {
    return value;
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function normalizeImportedRows(rows) {
  return Array.isArray(rows)
    ? rows.map((row) =>
        Array.isArray(row) ? row.map((cell) => normalizeImportedCellValue(cell)) : []
      )
    : [];
}

// better-sqlite3 binds JS numbers as REAL, BigInts as INTEGER and Buffers as BLOB.
// Keep the source storage class even for columns without a coercing affinity.
function decodeDuplicateCell(value, row, column) {
  if (value === null || typeof value === "string") return value;
  if (Number.isFinite(value)) return Number.isSafeInteger(value) ? BigInt(value) : value;

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const fields = Object.keys(value).length;
    if (value.__type === "real" && fields === 2 && Number.isFinite(value.value)) {
      return value.value;
    }
    if (value.__type === "integer" && fields === 2 && typeof value.value === "string" &&
        /^-?\d{1,19}$/.test(value.value)) {
      const integer = BigInt(value.value);
      if (integer >= -9223372036854775808n && integer <= 9223372036854775807n) return integer;
    }
    if (value.__type === "blob" && fields === 4 && value.encoding === "base64" &&
        Number.isSafeInteger(value.sizeBytes) && value.sizeBytes >= 0 &&
        typeof value.data === "string" && value.data.length === 4 * Math.ceil(value.sizeBytes / 3)) {
      // Buffer.from accepts malformed and truncated base64, so require a canonical round trip.
      const bytes = Buffer.from(value.data, "base64");
      if (bytes.length === value.sizeBytes && bytes.toString("base64") === value.data) return bytes;
    }
  }
  throw new ValidationError(`Invalid or incomplete duplicate value at row ${row}, column ${column}.`);
}

function normalizeDuplicateRows(payload) {
  const { importRows, importSourceRowCount, importSourceColumnCount, fillImportedRows } = payload;
  if (typeof fillImportedRows !== "boolean" ||
      !Number.isSafeInteger(importSourceRowCount) || importSourceRowCount < 0 ||
      !Number.isSafeInteger(importSourceColumnCount) || importSourceColumnCount < 1) {
    throw new ValidationError("A duplicate requires a Fill setting and valid source row and column counts.");
  }
  if (!Array.isArray(importRows) ||
      (importRows.length !== importSourceRowCount && (fillImportedRows || importRows.length !== 0))) {
    throw new ValidationError("Duplicate rows do not match the source row count.");
  }
  return Array.from(importRows, (row, index) => {
    if (!Array.isArray(row) || row.length !== importSourceColumnCount) {
      throw new ValidationError(`Duplicate row ${index + 1} does not match the source column count.`);
    }
    return Array.from(row, (value, column) => decodeDuplicateCell(value, index + 1, column + 1));
  });
}

function assertSafeSqlFragment(value, label, { allowEmpty = true } = {}) {
  const normalized = normalizeSqlFragment(value);

  if (!normalized) {
    if (allowEmpty) {
      return "";
    }

    throw new ValidationError(`${label} is required.`);
  }

  if (
    normalized.includes("\0") ||
    normalized.includes(";") ||
    normalized.includes("--") ||
    normalized.includes("/*") ||
    normalized.includes("*/")
  ) {
    throw new ValidationError(
      `${label} must be a single SQL fragment without statement separators or comments.`
    );
  }

  return normalized;
}

function normalizeColumnPayload(column = {}, index = 0, duplicate = false) {
  if (duplicate && typeof column?.name !== "string") {
    throw new ValidationError(`Duplicate column ${index + 1} needs a name.`);
  }
  const sourceIndex = column.importedValueIndex ?? null;
  const importedValueIndex = duplicate || sourceIndex === null ? sourceIndex : Number(sourceIndex);

  return {
    id: String(column.id ?? `column:${index}`),
    isNew: normalizeBoolean(column.isNew),
    deleted: normalizeBoolean(column.deleted),
    name: duplicate ? column.name : String(column.name ?? "").trim(),
    type: normalizeDesignerType(column.type),
    notNull: normalizeBoolean(column.notNull),
    unique: normalizeBoolean(column.unique),
    primaryKey: normalizeBoolean(column.primaryKey),
    defaultValue: assertSafeSqlFragment(column.defaultValue, "Default value"),
    referencesTable: String(column.referencesTable ?? "").trim(),
    referencesColumn: String(column.referencesColumn ?? "").trim(),
    originalName: String(column.originalName ?? "").trim(),
    originalType: normalizeDesignerType(column.originalType || column.type),
    originalNotNull: normalizeBoolean(column.originalNotNull),
    originalUnique: normalizeBoolean(column.originalUnique),
    originalPrimaryKey: normalizeBoolean(column.originalPrimaryKey),
    originalDefaultValue: assertSafeSqlFragment(column.originalDefaultValue, "Original default value"),
    originalReferencesTable: String(column.originalReferencesTable ?? "").trim(),
    originalReferencesColumn: String(column.originalReferencesColumn ?? "").trim(),
    importedValueIndex: duplicate || Number.isInteger(importedValueIndex) ? importedValueIndex : null,
  };
}

function normalizeUniqueConstraintPayload(constraint = {}, index = 0) {
  return {
    id: String(constraint.id ?? `unique:${index}`),
    name: String(constraint.name ?? "").trim(),
    originalName: String(constraint.originalName ?? constraint.name ?? "").trim(),
    columns: Array.isArray(constraint.columns)
      ? constraint.columns
          .map((column) => ({
            name: String(column?.name ?? "").trim(),
            descending: normalizeBoolean(column?.descending),
            collation: String(column?.collation ?? "").trim(),
          }))
          .filter((column) => column.name)
      : [],
    partial: normalizeBoolean(constraint.partial),
    origin: String(constraint.origin ?? "").trim(),
    sql: String(constraint.sql ?? "").trim(),
    originalSql: String(constraint.originalSql ?? constraint.sql ?? "").trim(),
    expression: String(constraint.expression ?? "").trim(),
    originalExpression: String(constraint.originalExpression ?? constraint.expression ?? constraint.sql ?? "").trim(),
    editable: normalizeBoolean(constraint.editable),
    preserved: constraint.preserved === undefined ? true : normalizeBoolean(constraint.preserved),
  };
}

function normalizeCheckConstraintPayload(constraint = {}, index = 0) {
  return {
    id: String(constraint.id ?? `check:${index}`),
    name: String(constraint.name ?? `CHECK ${index + 1}`).trim(),
    originalName: String(constraint.originalName ?? constraint.name ?? `CHECK ${index + 1}`).trim(),
    deleted: normalizeBoolean(constraint.deleted),
    columns: Array.isArray(constraint.columns)
      ? constraint.columns
          .map((column) => ({
            name: String(column?.name ?? "").trim(),
            allowedValues: Array.isArray(column?.allowedValues)
              ? column.allowedValues.map((value) => String(value ?? ""))
              : [],
          }))
          .filter((column) => column.name)
      : [],
    expression: String(constraint.expression ?? "").trim(),
    originalExpression: String(constraint.originalExpression ?? constraint.expression ?? "").trim(),
    editable: normalizeBoolean(constraint.editable),
    preserved: constraint.preserved === undefined ? true : normalizeBoolean(constraint.preserved),
    columnId: String(constraint.columnId ?? "").trim(),
    source: String(constraint.source ?? (constraint.originalExpression ? "detected" : "user")).trim(),
    presetId: String(constraint.presetId ?? "").trim(),
    presetFields:
      constraint.presetFields && typeof constraint.presetFields === "object"
        ? Object.fromEntries(
            Object.entries(constraint.presetFields).map(([key, value]) => [key, String(value ?? "")])
          )
        : {},
  };
}

function normalizeDraftPayload(payload = {}) {
  const mode = String(payload.mode ?? "create").trim() === "edit" ? "edit" : "create";
  const importSourceFileName = String(
    payload.importSourceFileName ?? payload.importedCsvFileName ?? ""
  ).trim();
  const importDelimiter = String(payload.importDelimiter ?? payload.importedCsvDelimiter ?? "").trim();
  const importFormat = normalizeImportFormat(
    payload.importFormat ?? (importSourceFileName ? "csv" : "")
  );
  const duplicate = importFormat === "duplicate";
  const importRows = duplicate
    ? normalizeDuplicateRows(payload)
    : normalizeImportedRows(payload.importRows ?? payload.importedCsvRows);

  return {
    mode,
    originalTableName: String(payload.originalTableName ?? "").trim(),
    tableName: String(payload.tableName ?? "").trim(),
    columns: Array.isArray(payload.columns)
      ? payload.columns.map((column, index) => normalizeColumnPayload(column, index, duplicate))
      : [],
    uniqueConstraints: Array.isArray(payload.uniqueConstraints)
      ? payload.uniqueConstraints.map((constraint, index) =>
          normalizeUniqueConstraintPayload(constraint, index)
        )
      : [],
    checkConstraints: Array.isArray(payload.checkConstraints)
      ? payload.checkConstraints.map((constraint, index) =>
          normalizeCheckConstraintPayload(constraint, index)
        )
      : [],
    designerVersion: Number(payload.designerVersion) || 1,
    schemaWarnings: Array.isArray(payload.schemaWarnings) ? payload.schemaWarnings : [],
    warnings: Array.isArray(payload.warnings) ? payload.warnings : [],
    fillImportedRows: normalizeBoolean(payload.fillImportedRows),
    importFormat,
    ...(duplicate ? {
      importSourceRowCount: payload.importSourceRowCount,
      importSourceColumnCount: payload.importSourceColumnCount,
    } : {}),
    importSourceFileName,
    importDelimiter,
    importRows,
    importedCsvFileName: importSourceFileName,
    importedCsvDelimiter: importDelimiter,
    importedCsvRows: duplicate ? [] : importRows,
    dirty: normalizeBoolean(payload.dirty),
  };
}

function normalizeIdentifierKey(value) {
  return String(value ?? "").trim().toLowerCase();
}

function buildSelfReferenceColumns(draft) {
  return draft.columns
    .filter((column) => !column.deleted)
    .map((column) => column.name)
    .filter(Boolean);
}

function validatePrimaryKeys(draft, originalDraft) {
  const currentPrimaryKeyColumns = draft.columns.filter(
    (column) => !column.deleted && column.primaryKey
  );

  if (currentPrimaryKeyColumns.length <= 1) {
    return;
  }

  if (!originalDraft) {
    throw new ValidationError(
      "Table Designer v2 supports a single primary key column when creating a table."
    );
  }

  const originalPrimaryKeyNames = new Set(
    originalDraft.columns
      .filter((column) => column.primaryKey)
      .map((column) => normalizeIdentifierKey(column.originalName || column.name))
  );
  const currentPrimaryKeyNames = new Set(
    currentPrimaryKeyColumns.map((column) =>
      normalizeIdentifierKey(column.originalName || column.name)
    )
  );

  const isUnchangedCompositePrimaryKey =
    originalPrimaryKeyNames.size > 1 &&
    originalPrimaryKeyNames.size === currentPrimaryKeyNames.size &&
    [...currentPrimaryKeyNames].every((name) => originalPrimaryKeyNames.has(name));

  if (!isUnchangedCompositePrimaryKey) {
    throw new ValidationError(
      "Table Designer v2 does not support editing composite primary keys."
    );
  }
}

function validateDuplicateMappings(draft, activeColumns) {
  if (draft.mode !== "create") {
    throw new ValidationError("A duplicate must create a new table.");
  }
  if (!draft.fillImportedRows) return;

  const mapped = new Set();
  for (const column of activeColumns) {
    const index = column.importedValueIndex;
    if (index === null && column.isNew) continue;
    if (!Number.isSafeInteger(index) || index < 0 || index >= draft.importSourceColumnCount || mapped.has(index)) {
      throw new ValidationError(`Invalid duplicate source mapping for column ${column.name}.`);
    }
    mapped.add(index);
  }
  if (!mapped.size) {
    throw new ValidationError("Fill requires at least one mapped source column.");
  }
}

function validateTableDesignerDraft(draft, { catalogTables = [], originalDraft = null } = {}) {
  if (!["create", "edit"].includes(draft.mode)) {
    throw new ValidationError("Draft mode must be create or edit.");
  }

  assertValidIdentifier(draft.tableName, "Table name");

  if (draft.mode === "edit") {
    assertValidIdentifier(draft.originalTableName, "Original table name");
  }

  if (!draft.columns.length) {
    throw new ValidationError("At least one column is required.");
  }

  const activeColumns = draft.columns.filter((column) => !column.deleted);

  if (!activeColumns.length) {
    throw new ValidationError("At least one column is required.");
  }

  const catalogByName = new Map(
    catalogTables.map((table) => [normalizeIdentifierKey(table.name), table])
  );
  const normalizedTableName = normalizeIdentifierKey(draft.tableName);
  const normalizedOriginalTableName = normalizeIdentifierKey(draft.originalTableName);

  if (
    catalogByName.has(normalizedTableName) &&
    (draft.mode === "create" || normalizedTableName !== normalizedOriginalTableName)
  ) {
    throw new ValidationError(`A table named ${draft.tableName} already exists.`);
  }

  const seenColumns = new Set();

  activeColumns.forEach((column) => {
    assertValidIdentifier(column.name, "Column name");
    assertSafeSqlFragment(column.type, `Type for ${column.name}`, { allowEmpty: false });

    const normalizedColumnName = normalizeIdentifierKey(column.name);

    if (seenColumns.has(normalizedColumnName)) {
      throw new ValidationError(`Duplicate column name: ${column.name}`);
    }

    seenColumns.add(normalizedColumnName);

    const hasReferenceTable = Boolean(column.referencesTable);
    const hasReferenceColumn = Boolean(column.referencesColumn);

    if (hasReferenceTable !== hasReferenceColumn) {
      throw new ValidationError(
        `Column ${column.name} must define both a referenced table and a referenced column.`
      );
    }

    if (!hasReferenceTable || !hasReferenceColumn) {
      return;
    }

    const normalizedReferenceTable = normalizeIdentifierKey(column.referencesTable);
    const referencedTable =
      normalizedReferenceTable === normalizedTableName
        ? {
            name: draft.tableName,
            columns: buildSelfReferenceColumns(draft),
          }
        : catalogByName.get(normalizedReferenceTable);

    if (!referencedTable) {
      throw new ValidationError(
        `Referenced table ${column.referencesTable} does not exist in the current SQLite schema.`
      );
    }

    const hasReferencedColumn = (referencedTable.columns ?? []).some(
      (candidate) => normalizeIdentifierKey(candidate) === normalizeIdentifierKey(column.referencesColumn)
    );

    if (!hasReferencedColumn) {
      throw new ValidationError(
        `Referenced column ${column.referencesColumn} does not exist on ${referencedTable.name}.`
      );
    }
  });

  validatePrimaryKeys(draft, originalDraft);

  if (draft.mode === "edit" && draft.fillImportedRows) {
    throw new ValidationError("Imported row fill is only available when creating a table.");
  }

  if (draft.importFormat === "duplicate") {
    validateDuplicateMappings(draft, activeColumns);
  } else if (draft.fillImportedRows && !draft.importRows.length) {
    throw new ValidationError("Fill requires imported rows.");
  }

  (draft.checkConstraints ?? [])
    .filter((constraint) => !constraint.deleted)
    .forEach((constraint) => {
      const label = constraint.name || "CHECK constraint";

      if (!String(constraint.expression ?? "").trim()) {
        throw new ValidationError(`${constraint.name || "CHECK constraint"} needs an expression.`);
      }

      assertSafeSqlFragment(constraint.expression, label, { allowEmpty: false });
    });
}

module.exports = {
  normalizeDraftPayload,
  normalizeIdentifierKey,
  normalizeSqlFragment,
  validateTableDesignerDraft,
};
