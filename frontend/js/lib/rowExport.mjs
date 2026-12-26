const identity = (value) => value;

function stringifyDelimitedCell(value) {
  if (value === null || value === undefined) {
    return "";
  }

  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function escapeCsvCell(value, delimiter) {
  const stringValue = stringifyDelimitedCell(value);

  if (
    stringValue.includes('"') ||
    stringValue.includes("\n") ||
    stringValue.includes("\r") ||
    stringValue.includes(delimiter)
  ) {
    return `"${stringValue.replaceAll('"', '""')}"`;
  }

  return stringValue;
}

function rowsToDelimitedText({ columns, rows, delimiter = ",", mapValue = identity }) {
  const header = columns.map((column) => escapeCsvCell(column, delimiter)).join(delimiter);
  const body = rows.map((row) =>
    columns
      .map((column) => escapeCsvCell(mapValue(row[column]), delimiter))
      .join(delimiter)
  );

  return [header, ...body].join("\n");
}

function rowsToCsv({ columns, rows, delimiter = "," }) {
  return rowsToDelimitedText({ columns, rows, delimiter });
}

function escapeMarkdownCell(value) {
  return stringifyDelimitedCell(value)
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replace(/\r\n|\r|\n/g, "<br>");
}

function rowsToMarkdownTable({ columns, rows, mapValue = identity }) {
  const header = `| ${columns.map(escapeMarkdownCell).join(" | ")} |`;
  const separator = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map(
    (row) => `| ${columns.map((column) => escapeMarkdownCell(mapValue(row[column]))).join(" | ")} |`
  );

  return [header, separator, ...body].join("\n");
}

export function renderTextExport({ columns, rows, format, csvDelimiter, mapValue = identity }) {
  if (format === "json") {
    return JSON.stringify(
      rows.map((row) =>
        Object.fromEntries(columns.map((column) => [column, mapValue(row[column])]))
      ),
      null,
      2
    );
  }

  if (format === "md") return rowsToMarkdownTable({ columns, rows, mapValue });
  if (format === "tsv" || format === "csv") {
    return rowsToDelimitedText({ columns, rows, delimiter: format === "tsv" ? "\t" : csvDelimiter, mapValue });
  }
  throw new Error("Unsupported text export format.");
}

export { rowsToCsv, rowsToDelimitedText, rowsToMarkdownTable };
