const assert = require("node:assert/strict");
const test = require("node:test");
const avatar = import("../frontend/js/components/connectionAvatar.js");

test("connection initials use the first two words or the first two characters of one word", async () => {
  const { connectionInitials } = await avatar;
  for (const [label, expected] of [
    ["Production Database", "PD"], ["SQLite Hub", "SH"], ["Analytics", "AN"],
    ["customer_data", "CD"], ["my-project", "MP"], ["  report.SQLite3  ", "RE"],
    ["sales.db", "SA"], ["daily.SQLITE", "DA"], ["north.east.archive.db", "NE"],
    ["!!! 7 # $ % stock", "7S"], ["X.sqlite", "X"], ["??!", "DB"], ["", "DB"], [null, "DB"],
    ["a".repeat(100_000) + "-data", "AD"],
  ]) assert.equal(connectionInitials(label), expected, label);

  assert.equal(connectionInitials("", "/data/monthly_reports.db"), "MR");
  assert.equal(connectionInitials(" ", "C:\\work\\Customers.sqlite3"), "CU");
  assert.equal(connectionInitials(null, null), "DB");
});

test("initials preserve Unicode graphemes and limit expanded capitals to two letters", async () => {
  const { connectionInitials } = await avatar;
  for (const [name, initials] of [
    ["e\u0301cole-été", "ÉÉ"], ["顧客情報.db", "顧客"], ["👩‍💻 Проект № 2", "П2"],
    ["𐐨𐐩", "𐐀𐐁"], ["हिन्दी शब्द", "हिश"], ["ßeta", "SS"], ["ßeta Archive", "SA"],
  ]) assert.equal(connectionInitials(name), initials);
});

test("connection IDs select one of twelve stable colors independently of names and paths", async () => {
  const { connectionColor, renderConnectionAvatar } = await avatar;
  const ids = Array.from({ length: 256 }, (_, i) => "conn_" + i.toString(16).padStart(16, "0"));
  const colors = ids.map(connectionColor);
  assert.equal(new Set(colors).size, 12);
  assert.deepEqual(ids.toReversed().map(connectionColor), colors.toReversed());

  const id = '"><script>';
  const color = connectionColor(id);
  for (const [label, initials] of [["Test", "TE"], ["Renamed", "RE"], ["<SCRIPT>", "SC"]]) {
    const markup = renderConnectionAvatar({ id, label, path: label + ".db" }, "h-8 w-8");
    assert.equal(markup, `<span aria-hidden="true" class="connection-avatar h-8 w-8" style="color: ${color}">${initials}</span>`);
  }
});
