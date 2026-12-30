require("./mcp-isolation.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { DatabaseDiscoveryService } = require("../../server/services/sqlite/databaseDiscoveryService");

// Keep even macOS Application Support and Windows Roaming free of the MCP
// registry and its sidecars so all three interfaces see identical fixtures.
const home = process.env.SQLITE_HUB_TEST_STATE_ROOT;
const registry = path.join(home, "registry.db");
require("../../server/utils/appPaths").resolveAppStatePaths = () => ({ appStateDbPath: registry });

// A test can hold a real scan at its first candidate, then release it or
// cancel it without depending on machine speed or a huge directory tree.
const inspect = DatabaseDiscoveryService.prototype.inspectCandidate;
DatabaseDiscoveryService.prototype.inspectCandidate = async function (session, root, file) {
  if (!file.startsWith(home + path.sep)) throw new Error("Outside isolated fixture");
  const hold = path.join(home, "hold");
  if (fs.existsSync(hold)) {
    fs.writeFileSync(path.join(home, "started"), "");
    process.send?.("started");
    if (process.platform === "win32" && process.send) process.emit("SIGINT");
    while (session.status === "running" && fs.existsSync(hold)) await delay(10);
  }
  if (session.status === "running") return inspect.call(this, session, root, file);
};
