const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Database = require("better-sqlite3");
const { SqliteWrapped, scanProfile } = require("./sqliteWrapped");
const { NotFoundError, ValidationError } = require("../../utils/errors");
const {
  assertSafePathInput,
  resolveExistingPathInsideDirectory,
  resolvePathInsideDirectory,
} = require("../../utils/fileValidation");

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "utf8");
const MIN_DATABASE_SIZE_BYTES = 100;
const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_CUSTOM_DIRECTORIES = 8;
const SIDECAR_PATTERN = /-(?:wal|shm|journal)$/i;
const SQLITE_EXTENSIONS = new Set([".sqlite", ".sqlite3", ".db", ".db3"]);

const MACOS_SCAN_LOCATIONS = Object.freeze({
  applicationSupport: {
    label: "Application Support",
    relativePath: ["Library", "Application Support"],
    optional: false,
  },
  containers: {
    label: "Containers",
    relativePath: ["Library", "Containers"],
    optional: false,
  },
  groupContainers: {
    label: "Group Containers",
    relativePath: ["Library", "Group Containers"],
    optional: false,
  },
  caches: {
    label: "Caches",
    relativePath: ["Library", "Caches"],
    optional: true,
  },
  webKit: {
    label: "WebKit",
    relativePath: ["Library", "WebKit"],
    optional: true,
  },
  systemApplicationSupport: {
    label: "System Application Support",
    absolutePath: "/Library/Application Support",
    optional: true,
  },
});

function createWindowsScanLocations(homeDirectory, environment = process.env) {
  const platformPath = path.win32;
  return {
    roamingAppData: {
      label: "Roaming AppData",
      absolutePath: environment.APPDATA || platformPath.join(homeDirectory, "AppData", "Roaming"),
      optional: false,
    },
    localAppData: {
      label: "Local AppData",
      absolutePath: environment.LOCALAPPDATA || platformPath.join(homeDirectory, "AppData", "Local"),
      optional: false,
    },
    programData: {
      label: "ProgramData",
      absolutePath: environment.PROGRAMDATA || platformPath.join(platformPath.parse(homeDirectory).root || "C:\\", "ProgramData"),
      optional: true,
    },
  };
}

function createLinuxScanLocations(homeDirectory, environment = process.env) {
  const platformPath = path.posix;
  return {
    xdgConfig: {
      label: "User configuration",
      absolutePath: environment.XDG_CONFIG_HOME || platformPath.join(homeDirectory, ".config"),
      optional: false,
    },
    xdgData: {
      label: "User data",
      absolutePath: environment.XDG_DATA_HOME || platformPath.join(homeDirectory, ".local", "share"),
      optional: false,
    },
    flatpakData: {
      label: "Flatpak applications",
      absolutePath: platformPath.join(homeDirectory, ".var", "app"),
      optional: false,
    },
    xdgCache: {
      label: "User cache",
      absolutePath: environment.XDG_CACHE_HOME || platformPath.join(homeDirectory, ".cache"),
      optional: true,
    },
    snapData: {
      label: "Snap applications",
      absolutePath: platformPath.join(homeDirectory, "snap"),
      optional: true,
    },
    systemData: {
      label: "System application data",
      absolutePath: "/var/lib",
      optional: true,
    },
  };
}

function createPlatformScanLocations({ platform = process.platform, homeDirectory = os.homedir(), environment = process.env } = {}) {
  if (platform === "darwin") {
    return MACOS_SCAN_LOCATIONS;
  }
  if (platform === "win32") {
    return createWindowsScanLocations(homeDirectory, environment);
  }
  return createLinuxScanLocations(homeDirectory, environment);
}

const APPLICATION_NAMES = new Map([
  ["company.thebrowser.browser", "Arc"],
  ["com.tinyspeck.slackmacgap", "Slack"],
  ["org.mozilla.firefox", "Firefox"],
  ["com.google.chrome", "Google Chrome"],
  ["com.apple.safari", "Safari"],
]);

function expandHome(inputPath, homeDirectory = os.homedir()) {
  const value = String(inputPath ?? "").trim();
  if (value === "~") {
    return homeDirectory;
  }
  return value.startsWith("~/") ? path.join(homeDirectory, value.slice(2)) : value;
}

function comparisonKey(canonicalPath, platform) {
  const normalized = path.normalize(canonicalPath).replace(/[\\/]+$/, "") || path.parse(canonicalPath).root;
  return platform === "darwin" || platform === "win32"
    ? normalized.toLocaleLowerCase("en-US")
    : normalized;
}

function normalizePathForComparison(inputPath, options = {}) {
  const homeDirectory = options.homeDirectory ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const absolutePath = path.resolve(expandHome(inputPath, homeDirectory));
  try {
    return comparisonKey(fs.realpathSync.native(absolutePath), platform);
  } catch {
    return comparisonKey(absolutePath, platform);
  }
}

function hasPermissionBit(stat, mask) {
  return Boolean(Number(stat.mode ?? 0) & mask);
}

async function canAccess(filePath, mode, permissionMask) {
  if (!permissionMask) {
    return false;
  }

  try {
    await fs.promises.access(filePath, mode);
    return true;
  } catch {
    return false;
  }
}

async function hasSqliteHeader(filePath) {
  let handle;
  try {
    handle = await fs.promises.open(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const header = Buffer.alloc(SQLITE_HEADER.length);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return bytesRead === SQLITE_HEADER.length && header.equals(SQLITE_HEADER);
  } finally {
    await handle?.close().catch(() => {});
  }
}

function hasSqliteHeaderSync(filePath) {
  const handle = fs.openSync(filePath, "r");
  try {
    const header = Buffer.alloc(SQLITE_HEADER.length);
    const bytesRead = fs.readSync(handle, header, 0, header.length, 0);
    return bytesRead === SQLITE_HEADER.length && header.equals(SQLITE_HEADER);
  } finally {
    fs.closeSync(handle);
  }
}

function databaseNameFromPath(filePath) {
  const filename = path.basename(filePath);
  const extension = path.extname(filename).toLowerCase();
  return SQLITE_EXTENSIONS.has(extension) ? filename.slice(0, -extension.length) || filename : filename;
}

function friendlyBundleName(bundleIdentifier) {
  const normalized = String(bundleIdentifier ?? "").toLowerCase();
  if (APPLICATION_NAMES.has(normalized)) {
    return APPLICATION_NAMES.get(normalized);
  }

  return null;
}

// Human-readable folder labels are not identities. Count only known mappings
// and IDs in dedicated per-app namespaces, never shared app group directories.
function wrappedApplicationId(filePath, root) {
  if (root.custom || root.key === "groupContainers") return null;
  const segments = path.relative(root.path, filePath).split(path.sep);
  if (segments.length < 2) return null;
  const id = segments[0].toLowerCase();
  if (APPLICATION_NAMES.has(id)) return id;
  if (["applicationSupport", "systemApplicationSupport"].includes(root.key)
      && segments.length > 2 && segments[0] === "Google" && segments[1] === "Chrome") {
    return "com.google.chrome";
  }
  if (["containers", "flatpakData"].includes(root.key) && /^[a-z][\w-]*(?:\.[\w-]+){2,}$/.test(id)) {
    return id;
  }
  return null;
}

function inferApplication(filePath, root) {
  if (root.custom) {
    return { applicationName: null, bundleIdentifier: null };
  }

  const relative = path.relative(root.path, filePath);
  const segments = relative.split(path.sep).filter(Boolean);
  const first = segments[0] ?? "";

  if (root.key === "containers" || root.key === "groupContainers") {
    const bundleIdentifier = first.replace(/^group\./i, "");
    return {
      applicationName: friendlyBundleName(bundleIdentifier),
      bundleIdentifier: bundleIdentifier || null,
    };
  }

  if (root.key === "applicationSupport" || root.key === "systemApplicationSupport") {
    const specialName = first === "Google" && segments[1] === "Chrome" ? "Google Chrome" : null;
    return {
      applicationName: specialName || friendlyBundleName(first) || first || null,
      bundleIdentifier: first.includes(".") ? first : null,
    };
  }

  return {
    applicationName: friendlyBundleName(first) || (first && !first.includes(".") ? first : null),
    bundleIdentifier: first.includes(".") ? first : null,
  };
}

function nextUniqueLabel(baseLabel, usedLabels) {
  const normalizedBase = String(baseLabel ?? "").trim() || "SQLite database";
  let candidate = normalizedBase;
  let suffix = 2;

  while (usedLabels.has(candidate.toLocaleLowerCase("en-US"))) {
    candidate = `${normalizedBase} (${suffix})`;
    suffix += 1;
  }

  usedLabels.add(candidate.toLocaleLowerCase("en-US"));
  return candidate;
}

function scanPage({ offset, limit } = {}) {
  if (offset === undefined && limit === undefined) return null;
  const start = offset ?? 0;
  const size = limit ?? 250;
  const integer = value => ["number", "string"].includes(typeof value)
    && /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
  if (!integer(start) || !integer(size) || Number(size) < 1 || Number(size) > 1000) {
    throw new ValidationError("Use a non-negative offset and a limit between 1 and 1000.");
  }
  return { offset: Number(start), limit: Number(size) };
}

function publicSession(session, page = null) {
  const wrapped = session.finalWrapped
    ? { ...session.finalWrapped }
    : session.aggregate.snapshot(session.status, session.progress);
  const summary = { id: session.id, status: session.status, wrapped };
  if (session.aggregateOnly) return summary;

  // Results are append-only. A paged client needs to transfer only new rows.
  const results = page ? session.results.slice(page.offset, page.offset + page.limit) : session.results;
  return {
    ...summary,
    startedAt: session.startedAt,
    expiresAt: new Date(session.expiresAt).toISOString(),
    completedAt: session.completedAt,
    showAlreadyConnected: session.showAlreadyConnected,
    roots: session.roots.map((root) => ({ key: root.key, label: root.label, path: root.path, custom: root.custom })),
    progress: { ...session.progress },
    results: results.map((result) => ({ ...result })),
    resultCount: session.results.length,
    nextOffset: (page?.offset ?? 0) + results.length,
  };
}

function finishSession(session, status) {
  if (session.status !== "running") return;
  session.status = status;
  session.completedAt = new Date().toISOString();
  session.progress.currentPath = "";
  session.finalWrapped = session.aggregate.snapshot(status, session.progress);
  session.aggregate = null;
  session.seenDirectories.clear();
  session.existingConnections.clear();
}

class DatabaseDiscoveryService {
  constructor(options = {}) {
    this.connectionManager = options.connectionManager;
    this.homeDirectory = options.homeDirectory ?? os.homedir();
    this.platform = options.platform ?? process.platform;
    this.environment = options.environment ?? process.env;
    this.previewTimeoutMs = options.previewTimeoutMs ?? 750;
    this.sessionTtlMs = options.sessionTtlMs ?? SESSION_TTL_MS;
    this.sessions = new Map();
    this.scanLocations = options.scanLocations ?? createPlatformScanLocations({
      platform: this.platform,
      homeDirectory: this.homeDirectory,
      environment: this.environment,
    });
  }

  getScanLocations() {
    return Object.entries(this.scanLocations).map(([key, location]) => ({
      key,
      label: location.label,
      optional: Boolean(location.optional),
      path: location.absolutePath ?? path.join(this.homeDirectory, ...(location.relativePath ?? [])),
    }));
  }

  pruneSessions() {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (session.expiresAt <= now) this.deleteScan(id);
    }
  }

  deleteScan(id) {
    const session = this.sessions.get(id);
    if (!session) return;
    clearTimeout(session.timer);
    finishSession(session, "cancelled");
    this.sessions.delete(id);
  }

  dispose() {
    for (const id of this.sessions.keys()) this.deleteScan(id);
  }

  resolveRoots({ locationKeys, customDirectories } = {}) {
    if (locationKeys !== undefined && !Array.isArray(locationKeys)) {
      throw new ValidationError("Select scan locations from the available list.");
    }
    if (customDirectories !== undefined
        && (!Array.isArray(customDirectories) || customDirectories.length > MAX_CUSTOM_DIRECTORIES)) {
      throw new ValidationError("Select up to eight custom directories.");
    }
    const requestedKeys = new Set(
      Array.isArray(locationKeys)
        ? locationKeys
        : Object.entries(this.scanLocations).filter(([, item]) => !item.optional).map(([key]) => key)
    );
    const roots = [];

    for (const [key, location] of Object.entries(this.scanLocations)) {
      if (!requestedKeys.has(key)) {
        continue;
      }
      roots.push({
        key,
        label: location.label,
        path: path.resolve(location.absolutePath ?? path.join(this.homeDirectory, ...(location.relativePath ?? []))),
        custom: false,
      });
    }

    // A selected symlink is skipped below. Don't let it mask a separately
    // selected real directory by resolving both to the same target here.
    for (const directory of customDirectories ?? []) {
      const safeDirectory = assertSafePathInput(directory, "Scan directory");
      if (safeDirectory !== directory) throw new ValidationError("Scan directories cannot start or end with whitespace.");
      const resolved = path.resolve(expandHome(safeDirectory, this.homeDirectory));
      const key = comparisonKey(resolved, this.platform);
      if (!roots.some(root => comparisonKey(root.path, this.platform) === key)) {
        roots.push({ key: `custom:${roots.length}`, label: path.basename(resolved) || resolved, path: resolved, custom: true });
      }
    }

    if (!roots.length) {
      throw new ValidationError("Select at least one directory to scan.");
    }

    return roots;
  }

  getExistingConnectionMap() {
    return new Map(
      this.connectionManager.listRecentConnections().map((connection) => [
        normalizePathForComparison(connection.path, this),
        connection,
      ])
    );
  }

  startScan(options = {}) {
    this.pruneSessions();
    const roots = this.resolveRoots(options);
    const aggregateOnly = Boolean(options.aggregateOnly);
    const session = {
      id: crypto.randomUUID(),
      status: "running",
      startedAt: new Date().toISOString(),
      completedAt: null,
      expiresAt: Date.now() + this.sessionTtlMs,
      aggregateOnly,
      aggregate: new SqliteWrapped(this.platform, scanProfile(roots, this.scanLocations)),
      showAlreadyConnected: Boolean(options.showAlreadyConnected),
      roots,
      results: [],
      resultsById: new Map(),
      seenDirectories: new Set(),
      existingConnections: aggregateOnly ? new Map() : this.getExistingConnectionMap(),
      progress: {
        scannedDirectories: 0,
        scannedFiles: 0,
        discoveredCount: 0,
        alreadyConnectedCount: 0,
        inaccessibleCount: 0,
        currentPath: "",
      },
    };

    this.sessions.set(session.id, session);
    session.timer = setTimeout(() => this.deleteScan(session.id), this.sessionTtlMs);
    session.timer.unref();
    session.done = this.runScan(session).then(
      () => finishSession(session, "completed"),
      () => finishSession(session, "failed")
    );
    return publicSession(session);
  }

  getSession(sessionId) {
    this.pruneSessions();
    const session = this.sessions.get(String(sessionId ?? ""));
    if (!session) {
      throw new NotFoundError("Database discovery session was not found or has expired.");
    }
    return session;
  }

  getScan(sessionId, options) {
    return publicSession(this.getSession(sessionId), scanPage(options));
  }

  async waitForScan(sessionId) {
    const session = this.getSession(sessionId);
    await session.done;
    return publicSession(session);
  }

  cancelScan(sessionId, options) {
    const page = scanPage(options);
    const session = this.getSession(sessionId);
    finishSession(session, "cancelled");
    return publicSession(session, page);
  }

  async runScan(session) {
    for (const root of session.roots) {
      if (session.status !== "running") break;
      await this.scanRoot(session, root);
    }
  }

  async scanRoot(session, root) {
    const pending = [root.path];

    while (pending.length && session.status === "running") {
      const directoryPath = pending.pop();
      session.progress.currentPath = directoryPath;
      let directory;

      try {
        const stat = await fs.promises.lstat(directoryPath);
        if (session.status !== "running" || stat.isSymbolicLink()) continue;
        if (session.roots.length > 1) {
          const key = normalizePathForComparison(directoryPath, this);
          if (session.seenDirectories.has(key)) continue;
          session.seenDirectories.add(key);
        }
        if (!stat.isDirectory() || !hasPermissionBit(stat, 0o444)
            || (this.platform !== "win32" && !hasPermissionBit(stat, 0o111))) {
          session.progress.inaccessibleCount += 1;
          continue;
        }
        directory = await fs.promises.opendir(directoryPath);
        if (session.status === "running") session.progress.scannedDirectories += 1;
      } catch {
        if (session.status === "running") session.progress.inaccessibleCount += 1;
        continue;
      }

      try {
        while (session.status === "running") {
          let entry;
          try {
            entry = await directory.read();
          } catch {
            if (session.status === "running") session.progress.inaccessibleCount += 1;
            break;
          }
          if (!entry || session.status !== "running") break;
          const entryPath = path.join(directoryPath, entry.name);

          if (entry.isSymbolicLink()) {
            continue;
          }
          if (entry.isDirectory()) {
            pending.push(entryPath);
            continue;
          }
          if (!entry.isFile()) {
            continue;
          }

          session.progress.scannedFiles += 1;
          session.progress.currentPath = entryPath;
          await this.inspectCandidate(session, root, entryPath);

          if (session.progress.scannedFiles % 40 === 0) {
            await new Promise((resolve) => setImmediate(resolve));
          }
        }
      } finally {
        await directory.close();
      }
    }
  }

  async inspectCandidate(session, root, filePath) {
    if (SIDECAR_PATTERN.test(filePath)) {
      return;
    }

    let resolvedPath;
    let canonicalPath;
    let stat;
    try {
      resolvedPath = resolvePathInsideDirectory(
        root.path,
        filePath,
        "Discovered database path"
      );
      stat = await fs.promises.lstat(resolvedPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size < MIN_DATABASE_SIZE_BYTES) return;
      canonicalPath = resolveExistingPathInsideDirectory(
        root.path,
        resolvedPath,
        "Discovered database path"
      );
      if (!(await canAccess(resolvedPath, fs.constants.R_OK, hasPermissionBit(stat, 0o444)))) {
        if (session.status === "running") session.progress.inaccessibleCount += 1;
        return;
      }
      if (!(await hasSqliteHeader(resolvedPath))) return;
    } catch {
      if (session.status === "running") session.progress.inaccessibleCount += 1;
      return;
    }

    if (session.status !== "running") return;
    const normalizedPath = comparisonKey(canonicalPath, this.platform);
    // Wrapped describes the scan, including matches hidden by private UI filters.
    const unique = session.aggregate.record(normalizedPath, stat.size, wrappedApplicationId(resolvedPath, root));
    if (!unique || session.aggregateOnly) return;

    const existing = session.existingConnections.get(normalizedPath) ?? null;
    if (existing) {
      session.progress.alreadyConnectedCount += 1;
      if (!session.showAlreadyConnected) {
        return;
      }
    }

    const isWritable = await canAccess(resolvedPath, fs.constants.W_OK, hasPermissionBit(stat, 0o222));
    if (session.status !== "running") return;
    const application = inferApplication(resolvedPath, root);
    const extension = path.extname(resolvedPath).toLowerCase();
    const hasWal = fs.existsSync(`${resolvedPath}-wal`);
    const hasShm = fs.existsSync(`${resolvedPath}-shm`);
    const result = {
      id: crypto.createHash("sha1").update(normalizedPath).digest("hex").slice(0, 20),
      name: databaseNameFromPath(resolvedPath),
      path: resolvedPath,
      normalizedPath,
      sizeBytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      extension: extension || null,
      isReadable: true,
      isWritable,
      hasWal,
      hasShm,
      likelyInUse: hasWal || hasShm,
      applicationName: application.applicationName,
      bundleIdentifier: application.bundleIdentifier,
      sourceDirectory: root.label,
      tableCount: null,
      tableNames: [],
      sqliteVersion: null,
      previewStatus: "idle",
      previewError: null,
      isAlreadyConnected: Boolean(existing),
      existingConnectionId: existing?.id ?? null,
    };

    session.results.push(result);
    session.resultsById.set(result.id, result);
    session.progress.discoveredCount += 1;
  }

  async inspectDatabase(sessionId, resultId) {
    const result = this.resolveResult(sessionId, resultId);

    result.previewStatus = "loading";
    let db;
    try {
      if (!fs.lstatSync(result.path).isFile() || normalizePathForComparison(result.path, this) !== result.normalizedPath) {
        throw new Error("The discovered file has changed.");
      }
      db = new Database(result.path, {
        readonly: true,
        fileMustExist: true,
        timeout: this.previewTimeoutMs,
      });
      db.pragma("query_only = ON");
      db.pragma(`busy_timeout = ${this.previewTimeoutMs}`);
      const tableCount = Number(
        db.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get()?.count ?? 0
      );
      const tables = db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 12")
        .all()
        .map((row) => row.name);
      result.tableCount = tableCount;
      result.tableNames = tables;
      result.sqliteVersion = db.prepare("SELECT sqlite_version() AS version").get()?.version ?? null;
      result.previewStatus = "loaded";
      result.previewError = null;
    } catch {
      result.previewStatus = "failed";
      result.previewError = "The database was detected, but its schema could not be inspected.";
    } finally {
      db?.close();
    }

    return { ...result };
  }

  resolveResult(sessionId, resultId) {
    const session = this.getSession(sessionId);
    const result = session.resultsById.get(resultId);
    if (!result) {
      throw new NotFoundError("Discovered database was not found in this scan.");
    }
    return result;
  }

  importDatabases(sessionId, resultIds = []) {
    const session = this.getSession(sessionId);
    const requestedIds = [...new Set(Array.isArray(resultIds) ? resultIds.map(String) : [])];
    if (!requestedIds.length) {
      throw new ValidationError("Select at least one database to import.");
    }

    const usedLabels = new Set(
      this.connectionManager.listRecentConnections().map((connection) => connection.label.toLocaleLowerCase("en-US"))
    );
    const existingPaths = this.getExistingConnectionMap();
    const added = [];
    const failed = [];

    for (const resultId of requestedIds) {
      const result = session.resultsById.get(resultId);
      if (!result || result.isAlreadyConnected) {
        failed.push({ id: resultId, reason: "Database is no longer importable." });
        continue;
      }

      try {
        const stat = fs.lstatSync(result.path);
        const normalizedPath = normalizePathForComparison(result.path, this);
        if (!stat.isFile() || normalizedPath !== result.normalizedPath ||
            stat.size < MIN_DATABASE_SIZE_BYTES || !hasSqliteHeaderSync(result.path)) {
          throw new Error("File is no longer a readable SQLite database.");
        }
        if (existingPaths.has(normalizedPath)) {
          throw new Error("Database is already connected.");
        }

        const baseLabel = result.applicationName
          ? `${result.applicationName} – ${result.name}`
          : result.name || path.basename(result.path) || path.basename(path.dirname(result.path));
        const connection = this.connectionManager.rememberConnection({
          filePath: result.path,
          label: nextUniqueLabel(baseLabel, usedLabels),
          readOnly: true,
          makeActive: false,
        });
        added.push(connection);
        result.isAlreadyConnected = true;
        result.existingConnectionId = connection.id;
        session.progress.alreadyConnectedCount += 1;
        existingPaths.set(normalizedPath, connection);
      } catch (error) {
        failed.push({ id: resultId, path: result.path, reason: error.message });
      }
    }

    return { added, failed, requestedCount: requestedIds.length };
  }
}

module.exports = {
  DatabaseDiscoveryService,
  MAX_CUSTOM_DIRECTORIES,
  MACOS_SCAN_LOCATIONS,
  MIN_DATABASE_SIZE_BYTES,
  SCAN_LOCATIONS: MACOS_SCAN_LOCATIONS,
  SIDECAR_PATTERN,
  createLinuxScanLocations,
  createPlatformScanLocations,
  createWindowsScanLocations,
  databaseNameFromPath,
  inferApplication,
  nextUniqueLabel,
  normalizePathForComparison,
};
