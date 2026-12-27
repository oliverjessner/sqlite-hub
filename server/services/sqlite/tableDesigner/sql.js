const { assertValidIdentifier } = require("../../../utils/identifier");
const { normalizeSqlFragment } = require("./validation");

// SQLite cannot bind an identifier in DDL. Bind it to SQLite's %w formatter
// and use only its double-quoted output for table and column names.
function identifierQuoter(db) {
  const statement = db.prepare(`SELECT printf('"%w"', ?)`).pluck();
  return (name) => statement.get(assertValidIdentifier(name));
}

function buildColumnDefinition(column, quote) {
  const parts = [quote(column.name)];
  const type = normalizeSqlFragment(column.type);
  const defaultValue = normalizeSqlFragment(column.defaultValue);

  if (type) {
    parts.push(type);
  }

  if (column.primaryKey) {
    parts.push("PRIMARY KEY");
  }

  if (column.notNull) {
    parts.push("NOT NULL");
  }

  if (column.unique) {
    parts.push("UNIQUE");
  }

  if (defaultValue) {
    parts.push(`DEFAULT ${defaultValue}`);
  }

  if (column.referencesTable && column.referencesColumn) {
    parts.push(
      `REFERENCES ${quote(column.referencesTable)}(${quote(column.referencesColumn)})`
    );
  }

  return parts.join(" ");
}

function normalizeCheckExpressionSql(expression) {
  const normalized = normalizeSqlFragment(expression);

  if (!normalized) {
    return "";
  }

  if (/^CHECK\s*\(/i.test(normalized)) {
    return normalized;
  }

  return `CHECK (${normalized})`;
}

function buildCheckConstraintSql(constraint) {
  if (constraint.deleted) {
    return "";
  }

  return normalizeCheckExpressionSql(constraint.expression);
}

function buildCreateTableSql(db, draft) {
  const quote = identifierQuoter(db);
  const columnSql = draft.columns
    .filter((column) => !column.deleted)
    .map((column) => `  ${buildColumnDefinition(column, quote)}`);
  const checkSql = (draft.checkConstraints ?? [])
    .map(buildCheckConstraintSql)
    .filter(Boolean)
    .map((constraintSql) => `  ${constraintSql}`);
  const definitionSql = [...columnSql, ...checkSql].join(",\n");

  return `CREATE TABLE ${quote(draft.tableName)} (\n${definitionSql}\n);`;
}

function buildAlterTableRenameSql(db, fromName, toName) {
  const quote = identifierQuoter(db);
  return [
    "ALTER TABLE",
    quote(fromName),
    "RENAME TO",
    quote(toName),
  ].join(" ") + ";";
}

function buildAlterTableAddColumnSql(db, tableName, column) {
  const quote = identifierQuoter(db);
  return [
    "ALTER TABLE",
    quote(tableName),
    "ADD COLUMN",
    buildColumnDefinition(column, quote),
  ].join(" ") + ";";
}

function buildInsertRowsSql(db, tableName, columns, { duplicate = false } = {}) {
  const quote = identifierQuoter(db);
  const placeholders = columns.map(() => "?").join(", ");
  const names = columns.map(quote).join(", ");
  const table = quote(tableName);
  if (duplicate) {
    return `INSERT OR ABORT INTO main.${table} (${names}) VALUES (${placeholders}) RETURNING ${names};`;
  }
  return `INSERT INTO ${table} (${names}) VALUES (${placeholders});`;
}

function buildCountRowsSql(db, tableName) {
  const quote = identifierQuoter(db);
  return `SELECT count(*) FROM main.${quote(tableName)}`;
}

module.exports = {
  buildCountRowsSql,
  buildAlterTableAddColumnSql,
  buildAlterTableRenameSql,
  buildCreateTableSql,
  buildInsertRowsSql,
};
