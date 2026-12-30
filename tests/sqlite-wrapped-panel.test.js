const assert = require("node:assert/strict");
const test = require("node:test");
const { extensionDiscovery, wrappedSummary } = require("../frontend/js/components/sqliteWrapped.js");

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

test("Wrapped describes the actual extension ratio with exact or qualified fractions", () => {
  for (const [total, without, expected] of [
    [0, 0, ""],
    [1, 0, "It had a file extension."],
    [1, 1, "It had no file extension."],
    [10, 0, "All of them had a file extension."],
    [10, 1, "1 in 10 had no file extension."],
    [200, 49, "Nearly 1 in 4 had no file extension."],
    [1000, 244, "24.4% had no file extension."],
    [3137, 780, "Nearly 1 in 4 had no file extension."],
    [10000, 2486, "Nearly 1 in 4 had no file extension."],
    [4, 1, "1 in 4 had no file extension."],
    [1000, 252, "About 1 in 4 had no file extension."],
    [10000, 3333, "About 1 in 3 had no file extension."],
    [3, 1, "1 in 3 had no file extension."],
    [2, 1, "Half of them had no file extension."],
    [4, 3, "3 in 4 had no file extension."],
    [10, 10, "None of them had a file extension."],
    [7, 2, "2 out of 7 had no file extension."],
    [147, 58, "39.5% had no file extension."],
    [Number.MAX_SAFE_INTEGER, 1, "1 had no file extension."],
    [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1, "All but 1 had no file extension."],
  ]) {
    assert.equal(extensionDiscovery(total, without), expected, `${without} of ${total}`);
  }
});

test("Wrapped separates the image copy from local statistics and the platform-specific text", () => {
  const scan = {
    ...sample, databaseCount: 3137, extensionlessCount: 780, scannedFileCount: 16384,
    totalSizeBytes: Math.round(3.8 * 1024 ** 3), largestDatabaseBytes: 260 * 1024 ** 2,
  };
  const { card } = wrappedSummary(scan);
  assert.deepEqual(card, {
    count: "3,137", share: 780 / 3137, caption: "SQLite files on my machine.",
    sizes: "3.8 GB in total. The largest one was 260 MB.", discovery: "Nearly 1 in 4 had no file extension.",
  });
  const { estimatedAppCount, ...noEstimate } = scan;
  const other = wrappedSummary({ ...noEstimate, platform: "linux", scannedFileCount: 20000 });
  assert.equal(other.stats.length, 2);
  assert.deepEqual(other.card, card);
  for (const profile of ["custom", "mixed"]) {
    assert.equal(wrappedSummary({ ...scan, profile }).card.caption, "SQLite files in the folders I scanned.");
  }
  assert.equal(wrappedSummary({ ...scan, inaccessibleCount: 3 }).card.caption, "SQLite files found in a partial scan.");
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(wrappedSummary({ ...scan, databaseCount: max, scannedFileCount: max }).card.count, "9,007,199,254,740,991");
});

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
  assert.deepEqual(empty.card, {
    count: "0", share: null, caption: "SQLite files found in this scan.", sizes: "", discovery: "",
  });
  assert.equal(empty.text, "SQLite Hub found 0 SQLite files in folders I chose on my Linux computer. How many are on yours?");

  const one = {
    ...sample, platform: "win32", profile: "mixed", databaseCount: 1, totalSizeBytes: 16384,
    estimatedAppCount: null, extensionlessCount: 1, scannedFileCount: 1, inaccessibleCount: 1,
  };
  const view = wrappedSummary(one);
  assert.equal(view.share, 1);
  assert.deepEqual(view.card, {
    count: "1", share: 1, caption: "SQLite file found in a partial scan.",
    sizes: "It was 16 KB.", discovery: "It had no file extension.",
  });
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
    const view = wrappedSummary({ ...sample, status });
    assert.equal(view.text, null);
    assert.equal(view.card, null);
  }
  for (const field of Object.keys(sample).filter(field => field !== "status")) {
    assert.equal(wrappedSummary({ ...sample, [field]: "private-CANARY" }), null);
  }
  for (const invalid of [{ schemaVersion: 2 }, { databaseCount: -1 }, { extensionlessCount: 5 }, { totalSizeBytes: Infinity }]) {
    assert.equal(wrappedSummary({ ...sample, ...invalid }), null);
  }
  assert.equal(wrappedSummary(null), null);
});
