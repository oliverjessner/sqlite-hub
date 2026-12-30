const path = require("node:path");

function scanProfile(roots, locations) {
  const presets = roots.filter(root => !root.custom);
  if (presets.length !== roots.length) return presets.length ? "mixed" : "custom";
  const defaults = Object.keys(locations).filter(key => !locations[key].optional);
  return presets.length === defaults.length && presets.every(root => defaults.includes(root.key))
    ? "default"
    : "custom";
}

// Keep identifiers only for deduplication. Never serialize scanner state or
// spread a private result into the shared GUI / CLI / MCP contract.
class SqliteWrapped {
  #paths = new Set();
  #apps = new Set();
  #totalBytes = 0;
  #largestBytes = 0;
  #extensionless = 0;

  constructor(platform, profile) {
    this.platform = ["darwin", "win32", "linux"].includes(platform) ? platform : "other";
    this.profile = profile;
  }

  record(normalizedPath, sizeBytes, applicationId) {
    if (this.#paths.has(normalizedPath)) return false;
    this.#paths.add(normalizedPath);
    this.#totalBytes += sizeBytes;
    this.#largestBytes = Math.max(this.#largestBytes, sizeBytes);
    if (path.extname(normalizedPath).length < 2) this.#extensionless += 1;
    if (applicationId) this.#apps.add(applicationId);
    return true;
  }

  snapshot(status, progress) {
    return {
      schemaVersion: 1,
      status,
      platform: this.platform,
      profile: this.profile,
      databaseCount: this.#paths.size,
      totalSizeBytes: this.#totalBytes,
      largestDatabaseBytes: this.#largestBytes,
      extensionlessCount: this.#extensionless,
      estimatedAppCount: this.#apps.size || null,
      scannedFileCount: progress.scannedFiles,
      inaccessibleCount: progress.inaccessibleCount,
    };
  }
}

module.exports = { SqliteWrapped, scanProfile };
