const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const test = require("node:test");
const { ValidationError } = require("../server/utils/errors");
const {
  resolveExistingPathInsideDirectory,
  resolvePathInsideDirectory,
  resolveUserPath,
} = require("../server/utils/fileValidation");

function createTempDirectory(t) {
  const directoryPath = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-security-"));
  t.after(() => fs.rmSync(directoryPath, { recursive: true, force: true }));
  return directoryPath;
}

test("resolveUserPath rejects parent traversal segments", () => {
  assert.throws(() => resolveUserPath("../outside.db"), ValidationError);
  assert.throws(() => resolveUserPath("~/../outside.db"), ValidationError);
  assert.throws(() => resolveUserPath("data/\0outside.db"), ValidationError);
});

test("resolvePathInsideDirectory resolves only paths under the supplied root", (t) => {
  const root = createTempDirectory(t);
  const insidePath = path.join(root, "backups", "snapshot.sqlite");

  assert.equal(
    resolvePathInsideDirectory(root, "backups/snapshot.sqlite", "Backup path"),
    insidePath
  );
  assert.equal(
    resolvePathInsideDirectory(root, insidePath, "Backup path"),
    insidePath
  );
  assert.throws(
    () =>
      resolvePathInsideDirectory(
        root,
        path.join(path.dirname(root), "secret.txt"),
        "Backup path"
      ),
    ValidationError
  );
  assert.throws(
    () => resolvePathInsideDirectory(root, "../secret.txt", "Backup path"),
    ValidationError
  );
});

test("resolveExistingPathInsideDirectory rejects symlinks that escape the root", (t) => {
  const root = createTempDirectory(t);
  const outsideDirectory = createTempDirectory(t);
  const outsidePath = path.join(outsideDirectory, "secret.sqlite");
  const linkedDirectory = path.join(root, "linked");

  fs.writeFileSync(outsidePath, "secret");
  fs.symlinkSync(outsideDirectory, linkedDirectory, "dir");

  assert.throws(
    () =>
      resolveExistingPathInsideDirectory(
        root,
        path.join(linkedDirectory, "secret.sqlite"),
        "Backup path"
      ),
    ValidationError
  );
});
