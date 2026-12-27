const path = require("node:path");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { EventEmitter } = require("node:events");
const Database = require("better-sqlite3");
const {
  ConflictError,
  DatabaseRequiredError,
  NotFoundError,
  ReadOnlyError,
  ValidationError,
  mapSqliteError,
} = require("../../utils/errors");
const {
  ensureFileDoesNotExist,
  ensureParentDirectory,
  getDatabaseFileId,
  getFileMetadata,
  isWritable,
  resolveUserPath,
  validateSqlitePath,
} = require("../../utils/fileValidation");

class ConnectionManager extends EventEmitter {
  constructor({ appStateStore, shouldFailFast = null, assertCanSwitch = null }) {
    super();
    this.appStateStore = appStateStore;
    this.shouldFailFast = shouldFailFast;
    this.assertCanSwitch = assertCanSwitch;
    this.savedBusyTimeout = null;
    this.current = null;
  }

  initialize() {
    const activeId = this.appStateStore.getActiveConnectionId();

    if (!activeId) {
      return null;
    }

    const recent = this.appStateStore
      .getRecentConnections()
      .find((connection) => connection.id === activeId);

    if (!recent) {
      return null;
    }

    try {
      return this.openConnection({
        filePath: recent.path,
        label: recent.label,
        id: recent.id,
        readOnly: recent.readOnly,
        logoPath: recent.logoPath ?? null,
        makeActive: true,
      });
    } catch (error) {
      this.appStateStore.setActiveConnectionId(null);
      return null;
    }
  }

  buildConnectionRecord(filePath, options = {}) {
    const metadata = getFileMetadata(filePath);
    const id =
      options.id ??
      `conn_${crypto.createHash("sha1").update(filePath).digest("hex").slice(0, 16)}`;
    const existingConnection = this.appStateStore
      .getRecentConnections()
      .find((connection) => connection.id === id);
    const logoPath = Object.prototype.hasOwnProperty.call(options, "logoPath")
      ? options.logoPath
      : (existingConnection?.logoPath ?? null);

    return {
      id,
      label: options.label?.trim() || path.basename(filePath),
      path: filePath,
      lastOpenedAt: new Date().toISOString(),
      createdAt: metadata.createdAt,
      lastModifiedAt: metadata.lastModifiedAt,
      sizeBytes: metadata.sizeBytes,
      readOnly: options.readOnly ?? !isWritable(filePath),
      logoPath,
      logoUrl: this.appStateStore.getConnectionLogoUrl(logoPath),
    };
  }

  openRawDatabase(filePath, options = {}) {
    const db = new Database(filePath, {
      readonly: Boolean(options.readOnly),
      fileMustExist: Boolean(options.fileMustExist),
      timeout: this.appStateStore.getSettings().busyTimeoutMs,
    });

    try {
      db.pragma(`busy_timeout = ${this.appStateStore.getSettings().busyTimeoutMs}`);
      db.pragma("foreign_keys");
      db.prepare("SELECT sqlite_version() AS version").get();
      return db;
    } catch (error) {
      db.close();
      throw mapSqliteError(error);
    }
  }

  closeCurrent() {
    this.activeSession = null;
    if (this.current?.db) {
      this.current.db.close();
      this.savedBusyTimeout = null;
      this.emit("close");
    }

    this.current = null;
  }

  openConnection({ filePath, label, id, makeActive = true, readOnly = false, logoPath, tags, initialize }) {
    // Also covers selectActiveConnection and importing into a different database.
    if (this.current) this.assertCanSwitch?.();
    const resolvedPath = validateSqlitePath(filePath, { mustExist: true });
    const fileId = getDatabaseFileId(resolvedPath);
    const db = this.openRawDatabase(resolvedPath, {
      fileMustExist: true,
      readOnly,
    });

    // Keep the old handle (including the editor session) until persistence succeeds.
    let connection;
    try {
      if (getDatabaseFileId(resolvedPath) !== fileId) {
        throw new ConflictError("The file changed while opening the database. Please reopen it.");
      }
      const options = { id, label, readOnly };
      if (logoPath !== undefined) options.logoPath = logoPath;
      connection = this.buildConnectionRecord(resolvedPath, options);
      initialize?.(db, connection);
      if (makeActive) this.appStateStore.upsertRecentConnection(connection, { tags });
    } catch (error) {
      db.close();
      throw error;
    }

    this.closeCurrent();
    this.current = { ...connection, db };
    // Keep this out of serialized connection records, even across a reopen of the same path.
    this.activeSession = { id: crypto.randomUUID(), fileId };
    return this.getActiveConnection();
  }

  rememberConnection({ filePath, label, readOnly = false, makeActive = false }) {
    const resolvedPath = validateSqlitePath(filePath, { mustExist: true });
    const connection = this.buildConnectionRecord(resolvedPath, {
      label,
      readOnly,
    });

    this.appStateStore.upsertRecentConnection(connection, { makeActive });

    return {
      ...connection,
      isActive: this.current?.id === connection.id,
    };
  }

  createConnection({ filePath, label, makeActive = true, initialize }) {
    if (makeActive && this.current) this.assertCanSwitch?.();
    const resolvedPath = resolveUserPath(filePath);
    ensureFileDoesNotExist(resolvedPath, "SQLite database");
    ensureParentDirectory(resolvedPath);

    const extension = path.extname(resolvedPath).toLowerCase();

    if (![".db", ".sqlite", ".sqlite3"].includes(extension)) {
      throw new ValidationError(
        "SQLite database must use one of: .db, .sqlite, .sqlite3"
      );
    }

    // Reserve the path exclusively. Failed imports must never delete an existing file.
    fs.closeSync(fs.openSync(resolvedPath, "wx"));
    try {
      const db = this.openRawDatabase(resolvedPath, { fileMustExist: true });
      try {
        db.exec("VACUUM;");
        initialize?.(db);
      } finally {
        db.close();
      }

      return makeActive
        ? this.openConnection({ filePath: resolvedPath, label })
        : this.rememberConnection({ filePath: resolvedPath, label });
    } catch (error) {
      if (this.current?.path !== resolvedPath) fs.rmSync(resolvedPath, { force: true });
      throw mapSqliteError(error);
    }
  }

  selectActiveConnection(id, { initialize } = {}) {
    const recent = this.appStateStore
      .getRecentConnections()
      .find((connection) => connection.id === id);

    if (!recent) {
      throw new NotFoundError(`Recent connection not found: ${id}`);
    }

    return this.openConnection({
      filePath: recent.path,
      label: recent.label,
      id: recent.id,
      makeActive: true,
      readOnly: recent.readOnly,
      logoPath: recent.logoPath ?? null,
      initialize,
    });
  }

  removeRecentConnection(id) {
    if (this.current?.id === id) this.assertCanSwitch?.();
    const recentConnections = this.appStateStore.removeRecentConnection(id);

    if (this.current?.id === id) {
      this.closeCurrent();
    }

    return recentConnections;
  }

  updateRecentConnection(id, { filePath, label, readOnly = false, logoUpload = null, clearLogo = false, tags = null }) {
    if (this.current?.id === id) this.assertCanSwitch?.();
    const recentConnections = this.appStateStore.getRecentConnections();
    const existing = recentConnections.find((connection) => connection.id === id);

    if (!existing) {
      throw new NotFoundError(`Recent connection not found: ${id}`);
    }

    const resolvedPath = validateSqlitePath(filePath, { mustExist: true });
    const duplicateConnection = recentConnections.find(
      (connection) => connection.id !== id && connection.path === resolvedPath
    );

    if (duplicateConnection) {
      throw new ConflictError(`A saved connection already targets: ${resolvedPath}`);
    }

    const normalizedLabel = label?.trim() || path.basename(resolvedPath);
    const normalizedReadOnly = Boolean(readOnly);
    let nextLogoPath = clearLogo ? null : existing.logoPath ?? null;
    let createdLogoPath = null;

    if (logoUpload) {
      createdLogoPath = this.appStateStore.saveConnectionLogo(id, logoUpload);
      nextLogoPath = createdLogoPath;
    }

    try {
      if (this.current?.id === id) {
        return this.openConnection({
          filePath: resolvedPath,
          label: normalizedLabel,
          id,
          makeActive: true,
          readOnly: normalizedReadOnly,
          logoPath: nextLogoPath,
          tags,
        });
      }

      const db = this.openRawDatabase(resolvedPath, {
        fileMustExist: true,
        readOnly: normalizedReadOnly,
      });

      db.close();

      const metadata = getFileMetadata(resolvedPath);
      const nextConnection = {
        ...existing,
        label: normalizedLabel,
        path: resolvedPath,
        createdAt: metadata.createdAt,
        lastModifiedAt: metadata.lastModifiedAt,
        sizeBytes: metadata.sizeBytes,
        readOnly: normalizedReadOnly,
        logoPath: nextLogoPath,
      };

      this.appStateStore.updateRecentConnection(id, () => nextConnection, { tags });

      return {
        ...nextConnection,
        logoUrl: this.appStateStore.getConnectionLogoUrl(nextLogoPath),
        tags: this.appStateStore.getConnectionTags(id),
        isActive: false,
      };
    } catch (error) {
      if (createdLogoPath) {
        this.appStateStore.deleteConnectionLogo(createdLogoPath);
      }

      throw error;
    }
  }

  getActiveConnection() {
    if (!this.current) {
      return null;
    }

    const { db, ...connection } = this.current;
    const storedConnection = this.appStateStore.getRecentConnection(connection.id);

    return {
      ...connection,
      tags: storedConnection?.tags ?? [],
      isActive: true,
    };
  }

  getActiveDatabase() {
    if (!this.current?.db) {
      throw new DatabaseRequiredError();
    }

    // Foreground requests must not block the HTTP event loop waiting for the query worker.
    const { db } = this.current;
    if (this.shouldFailFast?.()) {
      if (this.savedBusyTimeout === null) {
        this.savedBusyTimeout = db.pragma("busy_timeout", { simple: true });
        db.pragma("busy_timeout = 0");
      }
    } else if (this.savedBusyTimeout !== null) {
      db.pragma(`busy_timeout = ${this.savedBusyTimeout}`);
      this.savedBusyTimeout = null;
    }
    return db;
  }

  assertWritable() {
    const connection = this.getActiveConnection();

    if (!connection) {
      throw new DatabaseRequiredError();
    }

    if (connection.readOnly) {
      throw new ReadOnlyError(
        `Database is opened in read-only mode: ${connection.path}`
      );
    }

    return connection;
  }

  listRecentConnections() {
    const activeId = this.current?.id ?? this.appStateStore.getActiveConnectionId();
    const recent = this.appStateStore.getRecentConnections();
    const lastOpenedId = this.appStateStore.getOpenedConnectionIds().find(id => recent.some(item => item.id === id));

    return recent.map((connection) => ({
      ...connection,
      isActive: connection.id === activeId,
      isLastOpened: connection.id === lastOpenedId,
    }));
  }

  listConnectionTags() {
    return this.appStateStore.listConnectionTags();
  }

  getStatus() {
    const active = this.getActiveConnection();

    if (!active) {
      return {
        connected: false,
        activeConnection: null,
      };
    }

    return {
      connected: true,
      activeConnection: active,
    };
  }
}

module.exports = {
  ConnectionManager,
};
