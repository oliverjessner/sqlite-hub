const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
const { DatabaseDiscoveryService } = require("../../server/services/sqlite/databaseDiscoveryService");

const secret = "PRIVATE_NIGHTJAR_47";

function wrappedFixture(root) {
  const home = path.join(root, secret);
  const env = {
    ...process.env,
    HOME: home, USERPROFILE: home, SQLITE_HUB_TEST_STATE_ROOT: home,
    APPDATA: path.join(home, "roaming"), LOCALAPPDATA: path.join(home, "local"),
    XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"),
    XDG_STATE_HOME: path.join(home, "state"),
  };
  const options = { homeDirectory: home, environment: env };
  const roots = new DatabaseDiscoveryService(options).getScanLocations().filter(root => !root.optional);
  for (const location of roots) {
    assert.ok(location.path.startsWith(home + path.sep));
    fs.mkdirSync(location.path, { recursive: true });
  }
  const folder = path.join(roots[0].path, secret);
  fs.mkdirSync(folder);
  const files = [path.join(folder, secret), path.join(folder, secret + ".sqlite")];
  for (const [index, file] of files.entries()) {
    new Database(file).exec(`PRAGMA page_size = ${4096 * (index + 1)}; CREATE TABLE ${secret} (id INTEGER)`).close();
    assert.equal(fs.statSync(file).size, 8192 * (index + 1));
  }
  fs.copyFileSync(files[0], files[0] + "-journal");
  fs.writeFileSync(path.join(folder, "bogus.db"), Buffer.alloc(512));
  const expected = {
    schemaVersion: 1, status: "completed", platform: process.platform, profile: "default",
    databaseCount: 2, totalSizeBytes: 24576, largestDatabaseBytes: 16384, extensionlessCount: 1,
    estimatedAppCount: null, scannedFileCount: 4, inaccessibleCount: 0,
  };
  return { home, folder, files, options, env, expected };
}

module.exports = { wrappedFixture, secret };
