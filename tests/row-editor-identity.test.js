const assert = require("node:assert/strict");
const test = require("node:test");
const identityModule = import("../frontend/js/utils/rowEditorIdentity.js");

test("Browse prefers a short name and copies the original ID, including zero", async () => {
  const { describeRowIdentity } = await identityModule;
  const table = { columns: ["ID", "title", "Canonical_Name", "displayName"] };
  const row = {
    ID: 0, title: "Wind", Canonical_Name: "Aurora Wind", displayName: "   ",
    __identity: { kind: "primaryKey", columns: ["ID"], values: { ID: 0 } },
  };
  assert.deepEqual(describeRowIdentity(table, row), {
    title: "Aurora Wind", keyLabel: "ID 0", copyText: "0", copyLabel: "Copy ID",
  });
  assert.equal(describeRowIdentity(table, { ...row, displayName: " Aurora " }).title, "Aurora");
});

test("Browse copies composite keys with their names, types and declared order", async () => {
  const { describeRowIdentity } = await identityModule;
  const table = { identityStrategy: { type: "primaryKey", columns: ["region", "code"] } };
  const values = { code: 0, region: 'West "A"' };
  const row = { __identity: { kind: "primaryKey", values } };
  const record = describeRowIdentity(table, row);
  assert.equal(record.keyLabel, 'region West "A" · code 0');
  assert.equal(record.copyLabel, "Copy key");
  assert.equal(record.copyText, JSON.stringify({ region: values.region, code: 0 }));
});

test("Browse keeps full text keys and uses SQLite rowid without guessing a title", async () => {
  const { describeRowIdentity } = await identityModule;
  const row = {
    name: "One\nTwo", title: "x".repeat(200), label: { __type: "blob" }, password: "private",
    __identity: { kind: "rowid", values: { rowid: -3 } },
  };
  assert.deepEqual(describeRowIdentity({}, row), {
    title: "", keyLabel: "rowid -3", copyText: "-3", copyLabel: "Copy rowid",
  });
  assert.equal(describeRowIdentity({ columns: ["RowID"] }, row).copyText, null);
  for (const key of ["", "  " + "x".repeat(200)]) {
    const __identity = { kind: "primaryKey", columns: ["slug"], values: { slug: key } };
    assert.equal(describeRowIdentity({}, { __identity }).copyText, key);
  }
});

test("Browse offers no key for missing, NULL, BLOB or unsafe identifiers", async () => {
  const { describeRowIdentity } = await identityModule;
  assert.equal(describeRowIdentity({}, { name: "Anna" }).copyText, null);
  for (const code of [undefined, null, { __type: "blob" }, Number.MAX_SAFE_INTEGER + 1]) {
    const __identity = { kind: "primaryKey", columns: ["region", "code"], values: { region: "West", code } };
    assert.deepEqual(describeRowIdentity({}, { name: "Anna", __identity }), {
      title: "Anna", keyLabel: "", copyText: null, copyLabel: "",
    });
  }
});
