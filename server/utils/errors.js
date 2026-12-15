const { randomUUID } = require("node:crypto");

class AppError extends Error {
  constructor(message, statusCode = 500, options = {}) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = typeof options.code === "string" && options.code ? options.code : "APP_ERROR";
    this.details = options.details ?? null;
    this.sqliteCode = options.sqliteCode ?? null;
    this.warnings = options.warnings ?? [];
    this.expose = options.expose ?? true;
    this.statementIndex = options.diagnostics?.statementIndex;
    this.statementCount = options.diagnostics?.statementCount;
  }
}

class ValidationError extends AppError {
  constructor(message, options = {}) {
    super(message, 400, { code: "VALIDATION_ERROR", ...options });
  }
}

class NotFoundError extends AppError {
  constructor(message, options = {}) {
    super(message, 404, { code: "NOT_FOUND", ...options });
  }
}

class ConflictError extends AppError {
  constructor(message, options = {}) {
    super(message, 409, { code: "CONFLICT", ...options });
  }
}

class AuthenticationError extends AppError {
  constructor(message = "Authentication required.", options = {}) {
    super(message, 401, { code: "AUTHENTICATION_REQUIRED", ...options });
  }
}

class BusyError extends AppError {
  constructor(message, options = {}) {
    super(message, 423, { code: "SQLITE_BUSY", ...options });
  }
}

class ReadOnlyError extends AppError {
  constructor(message, options = {}) {
    super(message, 403, { code: "SQLITE_READONLY", ...options });
  }
}

class DatabaseRequiredError extends AppError {
  constructor(message = "No active SQLite database selected.", options = {}) {
    super(message, 400, { code: "ACTIVE_DATABASE_REQUIRED", ...options });
  }
}

// Framework and filesystem errors can carry request bodies, paths and command output.
// Only application-defined details and messages are safe to send across a boundary.
const requestErrors = new Map([
  ["entity.parse.failed", [400, "INVALID_JSON", "The request body is not valid JSON."]],
  ["entity.too.large", [413, "PAYLOAD_TOO_LARGE", "The request is too large. Send a smaller payload."]],
  ["parameters.too.many", [413, "PAYLOAD_TOO_LARGE", "The request contains too many fields."]],
  ["charset.unsupported", [415, "UNSUPPORTED_CHARSET", "Use UTF-8 for the request body."]],
  ["encoding.unsupported", [415, "UNSUPPORTED_ENCODING", "This request encoding is not supported."]],
  ["request.aborted", [400, "REQUEST_ABORTED", "The request was interrupted."]],
  ["request.size.invalid", [400, "INVALID_BODY_SIZE", "The request body size does not match Content-Length."]],
]);

const storageErrors = new Map([
  ["ENOENT", [404, "FILE_NOT_FOUND", "The requested file or folder could not be found."]],
  ["EACCES", [403, "FILE_ACCESS_DENIED", "Permission to access the file was denied."]],
  ["EPERM", [403, "FILE_ACCESS_DENIED", "Permission to access the file was denied."]],
  ["EEXIST", [409, "FILE_ALREADY_EXISTS", "The destination already exists. Choose another name."]],
  ["EROFS", [403, "FILE_READ_ONLY", "The destination is read-only."]],
  ["ENOSPC", [507, "STORAGE_FULL", "There is not enough free disk space."]],
  ["SQLITE_FULL", [507, "SQLITE_FULL", "There is not enough free space to complete the database write."]],
  ["SQLITE_CANTOPEN", [400, "SQLITE_CANTOPEN", "SQLite could not open the database. Check the path and permissions."]],
  ["SQLITE_CORRUPT", [422, "SQLITE_CORRUPT", "The database appears damaged. Check a backup before making further changes."]],
  ["SQLITE_NOTADB", [400, "SQLITE_INVALID_DATABASE", "The file is not a readable SQLite database."]],
  ["SQLITE_IOERR", [500, "SQLITE_IOERR", "SQLite could not read or write the database file."]],
  ["SQLITE_TOOBIG", [413, "SQLITE_TOOBIG", "A value exceeds the SQLite size limit."]],
]);

function mapSqliteError(error) {
  if (error instanceof AppError) return error;

  const code = typeof error?.code === "string" ? error.code : "";
  const message = typeof error?.message === "string" ? error.message : "Unexpected error";
  const sqliteCode = /^SQLITE_[A-Z0-9_]+$/.test(code) ? code : null;
  const primary = sqliteCode?.split("_", 2).join("_");
  const known = requestErrors.get(error?.type) ?? storageErrors.get(primary ?? code);
  if (known) {
    const [statusCode, publicCode, publicMessage] = known;
    return new AppError(publicMessage, statusCode, { code: publicCode, sqliteCode });
  }

  if (primary === "SQLITE_BUSY" || primary === "SQLITE_LOCKED") {
    return new BusyError("The database is busy or locked.", { sqliteCode });
  }
  if (primary === "SQLITE_READONLY") {
    return new ReadOnlyError("Cannot save changes to a readonly database.", { sqliteCode });
  }
  if (message.includes("file is not a database")) {
    return new ValidationError("The file is not a readable SQLite database.", {
      code: "SQLITE_INVALID_DATABASE", sqliteCode,
    });
  }
  if (["SQLITE_ERROR", "SQLITE_CONSTRAINT", "SQLITE_MISMATCH", "SQLITE_RANGE"].includes(primary)) {
    return new ValidationError(message, { code, sqliteCode });
  }
  if (error instanceof RangeError && /^(Too (many|few) parameter values|Missing named parameter)/.test(message)) {
    return new ValidationError("The SQL parameter values do not match the statement.", { code: "SQL_PARAMETER_MISMATCH" });
  }
  if (error instanceof URIError && error.status === 400) {
    return new ValidationError("The URL contains invalid characters.", { code: "INVALID_URL" });
  }
  // Keep the cause available to the caller, but never serialize arbitrary errors.
  return new AppError(message, 500, { code: "INTERNAL_ERROR", expose: false });
}

function withStatementContext(error, index, count) {
  const normalized = mapSqliteError(error);
  normalized.statementIndex = index + 1;
  normalized.statementCount = count;
  return normalized;
}

const hints = new Map([
  ["ACTIVE_DATABASE_REQUIRED", "Open a database in Connections first."],
  ["SQLITE_BUSY", "Wait for other operations to finish. Check earlier commits before resubmitting writes."],
  ["SQLITE_READONLY", "Use a writable connection or save changes to a writable copy."],
  ["SQLITE_CONSTRAINT_FOREIGNKEY", "Check the referenced rows and any dependent records."],
  ["SQLITE_CONSTRAINT_UNIQUE", "Choose a unique value or update the existing row."],
  ["SQLITE_CONSTRAINT_PRIMARYKEY", "Use a different primary key or update the existing row."],
  ["SQLITE_CONSTRAINT_NOTNULL", "Provide a value for the required column."],
  ["SQLITE_CONSTRAINT_CHECK", "Check the allowed values in the table definition."],
  ["SQLITE_ERROR", "Check the SQL syntax and the table and column names in the active database."],
  ["SQLITE_WORKER_EXIT", "Check the database before repeating a write. It may have already committed."],
]);

function errorCategory(code, statusCode) {
  if (code.startsWith("SQLITE_") || code.startsWith("SQL_")) return "sqlite";
  if (code.startsWith("FILE_") || code === "STORAGE_FULL") return "storage";
  if (statusCode === 401 || statusCode === 403) return "authorization";
  if (statusCode === 404) return "not_found";
  if (statusCode === 409) return "conflict";
  if (statusCode >= 500) return "internal";
  return statusCode === 400 ? "validation" : "request";
}

function successResponse({
  data = null,
  metadata = {},
  message = "",
  warnings = [],
  timingMs = null,
  readOnly = undefined,
} = {}) {
  const response = {
    success: true,
    message,
    data,
    metadata,
    warnings,
  };

  if (typeof timingMs === "number") {
    response.timingMs = timingMs;
  }

  if (typeof readOnly === "boolean") {
    response.readOnly = readOnly;
  }

  return response;
}

function errorResponse(error, { requestId } = {}) {
  const normalized = mapSqliteError(error);
  const { statusCode, expose, statementIndex, statementCount } = normalized;
  const code = expose ? normalized.code : "INTERNAL_ERROR";
  const message = expose ? normalized.message : "SQLite Hub could not complete the operation.";
  const diagnostics = {
    category: errorCategory(code, statusCode),
    statusCode,
    retryable: statusCode === 429 || (code === "SQLITE_BUSY" && !statementIndex),
    hint: hints.get(code) ?? null,
  };
  if (requestId) diagnostics.requestId = requestId;
  if (statementIndex) Object.assign(diagnostics, { statementIndex, statementCount });

  return {
    success: false,
    message,
    error: {
      code,
      message,
      details: expose && !(normalized.details instanceof Error) ? normalized.details : null,
      sqliteCode: expose ? normalized.sqliteCode : null,
      diagnostics,
    },
    warnings: expose ? normalized.warnings : [],
  };
}

function route(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch (error) {
      next(error);
    }
  };
}

function errorMiddleware(error, req, res, next) {
  if (res.headersSent) return next(error);
  const requestId = randomUUID();
  const response = errorResponse(error, { requestId });
  const { code, diagnostics } = response.error;
  res.setHeader("X-Request-Id", requestId);
  if (diagnostics.statusCode >= 500) {
    console.error(JSON.stringify({ event: "request_error", code, ...diagnostics }));
  }
  res.status(diagnostics.statusCode).json(response);
}

module.exports = {
  AppError,
  AuthenticationError,
  BusyError,
  ConflictError,
  DatabaseRequiredError,
  NotFoundError,
  ReadOnlyError,
  ValidationError,
  errorMiddleware,
  errorResponse,
  mapSqliteError,
  route,
  successResponse,
  withStatementContext,
};
