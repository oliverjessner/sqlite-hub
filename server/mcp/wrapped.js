const { DatabaseDiscoveryService } = require("../services/sqlite/databaseDiscoveryService");
const { ConflictError, ValidationError } = require("../utils/errors");

const SCAN_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_SESSIONS = 3;
const scanId = { type: "string", pattern: SCAN_ID.source };
const count = { type: "integer", minimum: 0 };
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

function strictObject(properties, required = Object.keys(properties)) {
  return { type: "object", properties, required, additionalProperties: false };
}

const cancelled = strictObject({ status: { const: "cancelled" } });
const wrappedTools = [
  {
    name: "get_sqlite_wrapped",
    description: "With {}, read local default app folders and count each SQLite header once per normalized path, including connected and extensionless files. No SQL, imports or file details. While running, wait retryAfterMs and call again with the returned scanId. Stop on any other status or error. Report limited coverage if inaccessibleCount is positive.",
    annotations,
    inputSchema: strictObject({ scanId }, []),
    outputSchema: {
      type: "object",
      oneOf: [
        strictObject({
          schemaVersion: { const: 1 },
          status: { const: "completed" },
          platform: { enum: ["darwin", "win32", "linux", "other"] },
          profile: { const: "default" },
          databaseCount: count,
          totalSizeBytes: count,
          largestDatabaseBytes: count,
          extensionlessCount: count,
          estimatedAppCount: { anyOf: [count, { type: "null" }] },
          scannedFileCount: count,
          inaccessibleCount: count,
        }),
        strictObject({
          status: { const: "running" }, scanId, retryAfterMs: { type: "integer", minimum: 1 },
          databaseCount: count, scannedFileCount: count, inaccessibleCount: count,
        }),
        cancelled,
        strictObject({ status: { const: "failed" } }),
      ],
    },
  },
  {
    name: "cancel_sqlite_wrapped",
    description: "Cancel a running local SQLite Wrapped scan on this MCP server. Stop polling. No files or connections are changed.",
    annotations,
    inputSchema: strictObject({ scanId }),
    outputSchema: cancelled,
  },
];

function isWrappedTool(name) {
  return wrappedTools.some(tool => tool.name === name);
}

function response({ status, id, wrapped }) {
  if (status === "completed") return wrapped;
  if (status !== "running") return { status };
  return {
    status, scanId: id, retryAfterMs: 1000,
    databaseCount: wrapped.databaseCount,
    scannedFileCount: wrapped.scannedFileCount,
    inaccessibleCount: wrapped.inaccessibleCount,
  };
}

class WrappedJobs {
  constructor({ initialWaitMs = 1500, ...options } = {}) {
    // Each MCP instance owns its sessions. Never share HTTP discovery sessions.
    this.discovery = new DatabaseDiscoveryService(options);
    this.initialWaitMs = initialWaitMs;
  }

  async call(name, args) {
    const cancel = name === "cancel_sqlite_wrapped";
    if (!args || typeof args !== "object" || Array.isArray(args) ||
        Object.keys(args).some(key => key !== "scanId") ||
        ((cancel || Object.hasOwn(args, "scanId")) &&
          (typeof args.scanId !== "string" || !SCAN_ID.test(args.scanId)))) {
      throw new ValidationError("Use only a scanId issued by this MCP server. Only get_sqlite_wrapped accepts {}.");
    }

    const service = this.discovery;
    if (args.scanId) {
      const current = service.getScan(args.scanId);
      if (!cancel) return response(current);
      if (current.status !== "running") throw new ConflictError("This scan has already stopped.");
      return response(service.cancelScan(args.scanId));
    }

    service.pruneSessions();
    for (const session of service.sessions.values()) {
      if (session.status === "running") return response(service.getScan(session.id));
    }
    if (service.sessions.size >= MAX_SESSIONS) service.deleteScan(service.sessions.keys().next().value);
    const { id } = service.startScan({ aggregateOnly: true });
    let timer;
    try {
      await Promise.race([
        service.waitForScan(id),
        new Promise(resolve => { timer = setTimeout(resolve, this.initialWaitMs); }),
      ]);
      return response(service.getScan(id));
    } finally {
      clearTimeout(timer);
    }
  }

  dispose() {
    this.discovery.dispose();
  }
}

module.exports = { WrappedJobs, isWrappedTool, wrappedTools };
