const assert = require("node:assert/strict");
const test = require("node:test");
const { wrappedSummary } = require("../frontend/js/components/sqliteWrapped.js");

const sample = {
  schemaVersion: 1,
  status: "completed",
  platform: "darwin",
  profile: "default",
  databaseCount: 4,
  totalSizeBytes: 40960,
  largestDatabaseBytes: 16384,
  extensionlessCount: 2,
  estimatedAppCount: 2,
  scannedFileCount: 23,
  inaccessibleCount: 0,
};

test("Wrapped prepares only the approved totals and scope for the canvas and text", () => {
  const view = wrappedSummary({
    ...sample, filePath: "/private_CANARY/db", applicationName: "CANARY",
    bundleIdentifier: "org.example.CANARY", tableNames: ["CANARY"], results: [{ path: "CANARY" }],
    error: "CANARY", host: "CANARY", id: "CANARY", progress: { currentPath: "CANARY" },
  });
  assert.doesNotMatch(JSON.stringify(view), /CANARY/);
  assert.deepEqual(view.stats, [["Total size", "40 KB"], ["Largest file", "16 KB"], ["Estimated apps", "2"]]);
  assert.equal(view.share, 0.5);
  assert.equal(view.scanned, "23 files scanned");
  assert.equal(view.text, "SQLite Hub found 4 SQLite files in my Mac’s app folders. 2 had no file extension. How many are on yours?");
});

test("Wrapped distinguishes no files, one file, mixed profiles and limited coverage", () => {
  const empty = wrappedSummary({
    ...sample, platform: "linux", profile: "custom", databaseCount: 0, totalSizeBytes: 0,
    largestDatabaseBytes: 0, estimatedAppCount: null, extensionlessCount: 0,
  });
  assert.deepEqual(empty.stats, [["Total size", "0 B"], ["Largest file", "0 B"]]);
  assert.equal(empty.share, null);
  assert.equal(empty.text, "SQLite Hub found 0 SQLite files in folders I chose on my Linux computer. How many are on yours?");

  const one = {
    ...sample, platform: "win32", profile: "mixed", databaseCount: 1, totalSizeBytes: 16384,
    estimatedAppCount: null, extensionlessCount: 1, scannedFileCount: 1, inaccessibleCount: 1,
  };
  const view = wrappedSummary(one);
  assert.equal(view.share, 1);
  assert.equal(view.withExtension, "0");
  assert.equal(view.scanned, "1 file scanned");
  assert.equal(view.coverage, "1 unreadable entry");
  assert.equal(view.text, "SQLite Hub found 1 SQLite file in app folders and other folders I chose on my Windows PC. It had no file extension. The scan had limited coverage (1 unreadable entry). How many are on yours?");
  assert.match(wrappedSummary({ ...one, extensionlessCount: 0, inaccessibleCount: 3 }).text,
    /It had a file extension\. The scan had limited coverage \(3 unreadable entries\)/);
});

test("Wrapped handles large counts and refuses to share incomplete or malformed scans", () => {
  const large = wrappedSummary({
    ...sample, databaseCount: 3498376823, extensionlessCount: 1523246458, scannedFileCount: 7398661234,
  });
  assert.equal(large.count, "3,498,376,823");
  assert.equal(large.withExtension, "1,975,130,365");
  for (const status of ["running", "expired", "cancelled", "failed", undefined]) {
    assert.equal(wrappedSummary({ ...sample, status }).text, null);
  }
  for (const field of Object.keys(sample).filter(field => field !== "status")) {
    assert.equal(wrappedSummary({ ...sample, [field]: "private-CANARY" }), null);
  }
  for (const invalid of [{ schemaVersion: 2 }, { databaseCount: -1 }, { extensionlessCount: 5 }, { totalSizeBytes: Infinity }]) {
    assert.equal(wrappedSummary({ ...sample, ...invalid }), null);
  }
  assert.equal(wrappedSummary(null), null);
});
