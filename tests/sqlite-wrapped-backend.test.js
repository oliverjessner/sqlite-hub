const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");
const { createConnectionsRouter } = require("../server/routes/connections");
const { DatabaseDiscoveryService } = require("../server/services/sqlite/databaseDiscoveryService");
const { SqliteWrapped } = require("../server/services/sqlite/sqliteWrapped");
const { errorMiddleware } = require("../server/utils/errors");

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "PRIVATE_WRAPPED_HOME-"));
  const service = new DatabaseDiscoveryService({
    homeDirectory: root,
    platform: "darwin",
    environment: { APPDATA: path.join(root, "roaming"), LOCALAPPDATA: path.join(root, "local") },
    connectionManager: { listRecentConnections: () => [] },
    ...options,
  });
  t.after(() => {
    service.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const locations = {};
  for (const { key, path: directory, optional } of service.getScanLocations()) {
    if (optional) continue;
    assert.ok(directory.startsWith(root + path.sep));
    fs.mkdirSync(directory, { recursive: true });
    locations[key] = directory;
  }
  return { service, locations, root };
}

// A recognizable header is sufficient. There is deliberately no readable SQL schema.
function candidate(directory, name, size) {
  const file = path.join(directory, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = Buffer.alloc(size);
  bytes.write("SQLite format 3\0");
  fs.writeFileSync(file, bytes);
}

test("Wrapped only serializes aggregate fields and ignores duplicate normalized paths", () => {
  const aggregate = new SqliteWrapped("linux", "custom");
  const progress = { scannedFiles: 4, inaccessibleCount: 1, currentPath: "/PRIVATE_WRAPPED_HOME" };
  assert.deepEqual(aggregate.snapshot("running", progress), {
    schemaVersion: 1, status: "running", platform: "linux", profile: "custom",
    databaseCount: 0, totalSizeBytes: 0, largestDatabaseBytes: 0, extensionlessCount: 0,
    estimatedAppCount: null, scannedFileCount: 4, inaccessibleCount: 1,
  });
  assert.equal(aggregate.record("/private.db/Secret", 128, "org.example.private"), true);
  assert.equal(aggregate.record("/private.db/Secret", 128, "org.example.other"), false);
  aggregate.record("/private.db/.hidden", 512, null);
  aggregate.record("/private.db/secret.xyz", 256, "org.example.private");
  assert.deepEqual(aggregate.snapshot("completed", progress), {
    schemaVersion: 1, status: "completed", platform: "linux", profile: "custom",
    databaseCount: 3, totalSizeBytes: 896, largestDatabaseBytes: 512, extensionlessCount: 2,
    estimatedAppCount: 1, scannedFileCount: 4, inaccessibleCount: 1,
  });
});

test("Wrapped uses the selected profile, distinct app identities and header matches only", async t => {
  const { service, locations, root } = fixture(t);
  candidate(locations.applicationSupport, "Google/Chrome/PRIVATE_HISTORY", 256);
  candidate(locations.containers, "com.google.chrome/private.db", 1024);
  candidate(locations.containers, "org.private.example/PRIVATE_FILE", 512);
  candidate(locations.groupContainers, "group.org.private.shared/shared.sqlite", 256);
  candidate(locations.containers, "not-an-id/private.db", 99);
  fs.writeFileSync(path.join(locations.containers, "fake.db"), Buffer.alloc(512));
  const scan = options => service.waitForScan(service.startScan(options).id);
  const expected = {
    schemaVersion: 1, status: "completed", platform: "darwin", profile: "default",
    databaseCount: 4, totalSizeBytes: 2048, largestDatabaseBytes: 1024, extensionlessCount: 2,
    estimatedAppCount: 2, scannedFileCount: 6, inaccessibleCount: 0,
  };
  const complete = await scan();
  assert.equal(complete.results.length, 4);
  assert.deepEqual(complete.wrapped, expected);
  service.connectionManager = { listRecentConnections: () => assert.fail("Unexpected registry access") };
  const summary = await scan({ aggregateOnly: true });
  assert.deepEqual(summary, { id: summary.id, status: "completed", wrapped: expected });
  assert.equal(service.getSession(summary.id).results.length, 0);
  const mixed = await scan({ aggregateOnly: true, customDirectories: [root] });
  assert.deepEqual(mixed.wrapped, { ...expected, profile: "mixed" });
  const custom = await scan({ locationKeys: [], customDirectories: [root], aggregateOnly: true });
  assert.deepEqual(custom.wrapped, { ...expected, profile: "custom", estimatedAppCount: null });
  const partial = await scan({ locationKeys: ["containers"], aggregateOnly: true });
  assert.equal(partial.wrapped.profile, "custom");
  assert.equal(partial.wrapped.databaseCount, 2);
});

test("Empty scans, limited coverage and explicit invalid input stay distinct", async t => {
  const { service, locations } = fixture(t, { platform: "linux" });
  const empty = await service.waitForScan(service.startScan().id);
  assert.deepEqual(empty.wrapped, {
    schemaVersion: 1, status: "completed", platform: "linux", profile: "default",
    databaseCount: 0, totalSizeBytes: 0, largestDatabaseBytes: 0, extensionlessCount: 0,
    estimatedAppCount: null, scannedFileCount: 0, inaccessibleCount: 0,
  });
  fs.rmdirSync(locations.xdgData);
  candidate(locations.flatpakData, "org.example.private/data.db", 512);
  const limited = await service.waitForScan(service.startScan().id);
  assert.equal(limited.wrapped.inaccessibleCount, 1);
  assert.equal(limited.wrapped.estimatedAppCount, 1);
  for (const customDirectories of [null, "", [""], Array(9).fill(locations.xdgConfig)]) {
    assert.throws(() => service.startScan({ customDirectories }), { code: "VALIDATION_ERROR" });
  }
});

test("Windows scans injected roaming and local roots without inferring apps from labels", async t => {
  const { service, locations } = fixture(t, { platform: "win32" });
  candidate(locations.localAppData, "Unknown/application.db", 512);
  candidate(locations.roamingAppData, "Unknown/Preferences", 768);
  const result = await service.waitForScan(service.startScan({ aggregateOnly: true }).id);
  assert.deepEqual(result.wrapped, {
    schemaVersion: 1, status: "completed", platform: "win32", profile: "default",
    databaseCount: 2, totalSizeBytes: 1280, largestDatabaseBytes: 768, extensionlessCount: 1,
    estimatedAppCount: null, scannedFileCount: 2, inaccessibleCount: 0,
  });
});

test("Live counters freeze on cancellation, unexpected failures stay private and expired jobs disappear", async t => {
  const { service, locations } = fixture(t);
  candidate(locations.containers, "SECRET", 512);
  const inspect = service.inspectCandidate.bind(service);
  const seen = Promise.withResolvers();
  const resume = Promise.withResolvers();
  service.inspectCandidate = async (...args) => {
    await inspect(...args);
    seen.resolve();
    await resume.promise;
  };
  const { id } = service.startScan({ aggregateOnly: true });
  await seen.promise;
  const running = service.getScan(id);
  assert.equal(running.wrapped.status, "running");
  assert.equal(running.wrapped.databaseCount, 1);
  const cancelled = service.cancelScan(id);
  resume.resolve();
  assert.deepEqual(cancelled.wrapped, { ...running.wrapped, status: "cancelled" });
  assert.deepEqual(await service.waitForScan(id), cancelled);

  service.inspectCandidate = async () => { throw new Error("PRIVATE_WRAPPED_HOME"); };
  const failed = await service.waitForScan(service.startScan({ aggregateOnly: true }).id);
  assert.equal(failed.wrapped.status, "failed");
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_|SECRET/);
  service.getSession(id).expiresAt = Date.now() - 1;
  assert.throws(() => service.getScan(id), { code: "NOT_FOUND" });
  assert.equal(service.sessions.size, 1);
  service.dispose();
  assert.equal(service.sessions.size, 0);
});

test("Private HTTP polling sends bounded deltas while legacy clients retain full results", async t => {
  const { service, locations } = fixture(t);
  for (const name of ["one", "two", "three"]) candidate(locations.containers, name, 512);
  const app = express();
  app.use(express.json(), createConnectionsRouter({ databaseDiscoveryService: service }), errorMiddleware);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = "http://127.0.0.1:" + server.address().port + "/discovery/scan";
  const start = await fetch(url, { method: "POST" });
  const { data: started } = await start.json();
  assert.equal(start.status, 202);
  assert.equal(started.wrapped.status, "running");
  assert.ok(Date.parse(started.expiresAt) > Date.parse(started.startedAt));
  await service.waitForScan(started.id);
  const endpoint = url + "/" + started.id;
  const poll = async (suffix = "", method = "GET") => (await (await fetch(endpoint + suffix, { method })).json()).data;
  const full = await poll();
  const first = await poll("?offset=0&limit=2");
  const next = await poll("?offset=" + first.nextOffset + "&limit=2");
  assert.equal(full.results.length, 3);
  assert.equal(first.nextOffset, 2);
  assert.equal(next.nextOffset, 3);
  assert.equal(next.resultCount, 3);
  assert.deepEqual([...first.results, ...next.results], full.results);
  assert.deepEqual(next.wrapped, full.wrapped);
  const end = await poll("/cancel?offset=3&limit=200", "POST");
  assert.deepEqual(end.results, []);
  assert.equal(end.wrapped.status, "completed");
  for (const query of ["?offset=-1", "?limit=0", "?limit=1001", "?offset=1&offset=2"]) {
    assert.equal((await fetch(endpoint + query)).status, 400);
  }
});
