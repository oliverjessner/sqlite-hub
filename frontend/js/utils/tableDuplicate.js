// The grid sorts and removes rows by reference. Keep numeric type information
// attached to those rows without exposing metadata as SQL columns.
const numericHints = new WeakMap();

export function trackResultNumbers(result) {
  for (const [index, column, value] of result.numericHints ?? []) {
    const row = result.rows[index];
    if (!numericHints.has(row)) numericHints.set(row, new Map());
    numericHints.get(row).set(column, value);
  }
}

export function trackEditedNumbers(row, updatedRow, columns) {
  const hints = new Map();
  for (const { resultName, affinity } of columns) {
    const value = updatedRow[resultName];
    const previous = numericHints.get(row)?.get(resultName);
    if (previous && row[resultName] === value) {
      hints.set(resultName, previous);
    } else if (affinity === "REAL" && Number.isInteger(value)) {
      hints.set(resultName, { __type: "real", value });
    }
  }
  if (hints.size) numericHints.set(updatedRow, hints);
}

function typedCell(value) {
  if (value === null || typeof value === "string" || Number.isFinite(value)) return value;
  if (value?.__type === "integer" && typeof value.value === "string" && /^-?\d+$/.test(value.value)) return value;
  if (value?.__type === "real" && Number.isFinite(value.value)) return value;
  if (value?.__type === "blob") {
    if (value.encoding === "base64" && typeof value.data === "string") return value;
    const data = value.base64Preview;
    if (typeof data === "string" && atob(data).length === value.sizeBytes) {
      return { __type: "blob", encoding: "base64", data, sizeBytes: value.sizeBytes };
    }
    throw new Error("The grid contains a partial BLOB. Choose Run and export all to duplicate the full value.");
  }
  throw new Error("A result value cannot be copied losslessly. Check the source query.");
}

function storageClass(value) {
  if (typeof value === "string") return "TEXT";
  if (typeof value === "number") return Number.isInteger(value) ? "INTEGER" : "REAL";
  return value.__type.toUpperCase();
}

export function createDuplicateDataset({ result, fileName, sourceName }) {
  const { columns, rows, rowCount = rows?.length, columnAffinities = [] } = result;
  if (!columns?.length || !Array.isArray(rows) || rows.length !== rowCount) {
    throw new Error("The result is incomplete. Check the source before duplicating.");
  }
  const names = new Set(columns.map(name => name.trim().toLowerCase()));
  if (names.has("") || names.size !== columns.length) {
    throw new Error("Give each result column a distinct, non-empty alias before duplicating.");
  }

  const types = new Array(columns.length);
  const values = rows.map(row => {
    const hints = numericHints.get(row);
    return columns.map((column, index) => {
      if (!Object.hasOwn(row, column)) throw new Error("A source row is missing a column.");
      const cell = typedCell(hints?.get(column) ?? row[column]);
      if (cell !== null) {
        const type = storageClass(cell);
        // BLOB affinity leaves mixed SQLite storage classes unchanged.
        types[index] = types[index] && types[index] !== type ? "BLOB" : type;
      }
      return cell;
    });
  });
  return {
    format: "duplicate",
    sourceFileName: sourceName,
    fileName,
    delimiter: "",
    columns: columns.map((targetName, index) => ({
      targetName,
      inferredType: types[index] ?? columnAffinities[index] ?? "BLOB",
      primaryKey: false,
    })),
    rows: values,
    rowCount,
  };
}

export function duplicateSqlLiteral(value) {
  if (value === null) return "NULL";
  if (typeof value === "string") return "'" + value.replaceAll("'", "''").replaceAll("\0", "' || char(0) || '") + "'";
  if (typeof value === "number") return String(value);
  if (value.__type === "integer") return value.value;
  if (value.__type === "real") {
    const literal = String(value.value);
    return /[.e]/i.test(literal) ? literal : literal + ".0";
  }
  const hex = Array.from(atob(value.data), byte => byte.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  return "X'" + hex + "'";
}
