const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { AppError, DatabaseRequiredError } = require("../../utils/errors");
const { getFileMetadata } = require("../../utils/fileValidation");
const { listSchema } = require("./introspection");

const execFileAsync = promisify(execFile);

function readDatabaseFile(filePath) {
  try {
    return getFileMetadata(filePath);
  } catch {
    // The open handle can outlive the file at this path.
    return { path: filePath ?? null, sizeBytes: null, createdAt: null, lastModifiedAt: null };
  }
}

function readWalSize(filePath, journalMode) {
  if (!filePath || journalMode !== "wal") return null;
  try {
    return fs.statSync(`${filePath}-wal`).size;
  } catch (error) {
    return error.code === "ENOENT" ? 0 : null;
  }
}

class OverviewService {
  constructor({ connectionManager }) {
    this.connectionManager = connectionManager;
  }

  getSchemaMapPreview(schema) {
    const tables = schema?.tables ?? [];
    const indexes = schema?.indexes ?? [];
    const tableNames = new Set(tables.map((table) => table.name));
    const adjacency = new Map(tables.map((table) => [table.name, new Set()]));
    let relationshipCount = 0;

    tables.forEach((table) => {
      (table.foreignKeys ?? []).forEach((foreignKey) => {
        if (!tableNames.has(foreignKey.referencedTable)) {
          return;
        }

        relationshipCount += foreignKey.mappings?.length ?? 0;
        adjacency.get(table.name)?.add(foreignKey.referencedTable);
        adjacency.get(foreignKey.referencedTable)?.add(table.name);
      });
    });

    let fkClusters = 0;
    let isolatedTables = 0;
    const visited = new Set();

    tables.forEach((table) => {
      if (visited.has(table.name)) {
        return;
      }

      const stack = [table.name];
      let componentHasRelationships = false;

      visited.add(table.name);

      while (stack.length) {
        const current = stack.pop();
        const neighbors = adjacency.get(current) ?? new Set();

        if (neighbors.size > 0) {
          componentHasRelationships = true;
        }

        neighbors.forEach((neighbor) => {
          if (visited.has(neighbor)) {
            return;
          }

          visited.add(neighbor);
          stack.push(neighbor);
        });
      }

      if (componentHasRelationships) {
        fkClusters += 1;
      } else {
        isolatedTables += 1;
      }
    });

    return {
      tableCount: tables.length,
      indexCount: indexes.length,
      relationshipCount,
      fkClusters,
      isolatedTables,
    };
  }

  safePragmaValue(db, pragmaName) {
    try {
      return db.pragma(pragmaName, { simple: true }) ?? null;
    } catch {
      return null;
    }
  }

  getStorageInfo(db, active, { noWait = false } = {}) {
    const timeout = noWait ? this.safePragmaValue(db, "busy_timeout") : null;
    let sqlite;
    try {
      // Status runs synchronously on the shared foreground connection.
      if (timeout > 0) this.safePragmaValue(db, "busy_timeout = 0");
      sqlite = {
        journalMode: this.safePragmaValue(db, "journal_mode"),
        pageSize: this.safePragmaValue(db, "page_size"),
        pageCount: this.safePragmaValue(db, "page_count"),
      };
    } finally {
      if (timeout > 0) this.safePragmaValue(db, `busy_timeout = ${timeout}`);
    }

    const metadata = readDatabaseFile(active.path);
    const { pageSize, pageCount } = sqlite;
    return {
      connection: { ...active, ...metadata },
      file: {
        ...metadata,
        filename: active.path ? path.basename(active.path) : null,
        walSizeBytes: readWalSize(active.path, sqlite.journalMode),
      },
      sqlite,
      estimatedSizeBytes: Number.isFinite(pageSize) && Number.isFinite(pageCount)
        ? pageSize * pageCount
        : null,
    };
  }

  getDbStatSizes(db) {
    try {
      return db
        .prepare(
          [
            "SELECT name, SUM(pgsize) AS sizeBytes",
            "FROM dbstat",
            "WHERE name NOT LIKE 'sqlite_%'",
            "GROUP BY name",
            "ORDER BY sizeBytes DESC",
          ].join(" ")
        )
        .all();
    } catch (error) {
      return null;
    }
  }

  getOverview() {
    const active = this.connectionManager.getActiveConnection();
    const db = this.connectionManager.getActiveDatabase();
    const schema = listSchema(db);
    const storage = this.getStorageInfo(db, active);
    const freelistCount = this.safePragmaValue(db, "freelist_count");
    const foreignKeys = this.safePragmaValue(db, "foreign_keys");
    const warnings = [];

    const dbStatSizes = this.getDbStatSizes(db);

    if (!dbStatSizes) {
      warnings.push("Estimated table sizes unavailable because dbstat is not enabled.");
    }

    return {
      ...storage,
      sqlite: {
        ...storage.sqlite,
        version: db.prepare("SELECT sqlite_version() AS version").get().version,
        freelistCount,
        foreignKeys: foreignKeys === null ? null : Boolean(foreignKeys),
        autoVacuum: this.safePragmaValue(db, "auto_vacuum"),
        encoding: this.safePragmaValue(db, "encoding"),
        userVersion: this.safePragmaValue(db, "user_version"),
        schemaVersion: this.safePragmaValue(db, "schema_version"),
        integrityCheck: this.safePragmaValue(db, "integrity_check"),
        quickCheck: this.safePragmaValue(db, "quick_check"),
      },
      counts: {
        tables: schema.tables.length,
        views: schema.views.length,
        indexes: schema.indexes.length,
        triggers: schema.triggers.length,
      },
      schemaMap: this.getSchemaMapPreview(schema),
      topTablesByRowCount: [...schema.tables]
        .sort((left, right) => (right.rowCount ?? 0) - (left.rowCount ?? 0))
        .slice(0, 10)
        .map((table) => ({
          name: table.name,
          rowCount: table.rowCount,
          indexCount: table.indexCount,
        })),
      topTablesByEstimatedSize: dbStatSizes
        ? dbStatSizes.slice(0, 10).map((row) => ({
            name: row.name,
            sizeBytes: row.sizeBytes,
          }))
        : [],
      warnings,
    };
  }

  getStatus() {
    const active = this.connectionManager.getActiveConnection();
    if (!active) return { connected: false, activeConnection: null, readOnly: false };

    const db = this.connectionManager.getActiveDatabase();
    const { connection, ...storage } = this.getStorageInfo(db, active, { noWait: true });
    return {
      connected: true,
      activeConnection: connection,
      readOnly: active.readOnly ?? false,
      ...storage,
    };
  }

  async revealActiveDatabaseInFinder() {
    const active = this.connectionManager.getActiveConnection();
    const targetPath = active?.path;

    if (!targetPath) {
      throw new DatabaseRequiredError();
    }

    if (!fs.existsSync(targetPath)) {
      throw new AppError("The active database file could not be found on disk.", 404, {
        code: "DATABASE_FILE_NOT_FOUND",
      });
    }

    if (process.platform === "darwin") {
      await execFileAsync("open", ["-R", targetPath]);
      return;
    }

    if (process.platform === "win32") {
      await execFileAsync("explorer.exe", ["/select,", targetPath]);
      return;
    }

    await execFileAsync("xdg-open", [path.dirname(targetPath)]);
  }
}

module.exports = {
  OverviewService,
};
