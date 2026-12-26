const assert = require("node:assert/strict");
const test = require("node:test");

test("displayed JSON and Parquet use the grid values without SQL or row identities", async () => {
  const { displayedTextExport, displayedParquetPayload } = await import("../frontend/js/utils/queryExport.js");
  const blob = { __type: "blob", sizeBytes: 32, hexPreview: "CAFE" };
  const grid = {
    sql: "SELECT id, label FROM files",
    columns: ["id", "label"],
    rows: [
      { id: 3, label: blob, __identity: { id: 3 } },
      { id: 2, label: "NULL" },
      { id: 1, label: "" },
      { id: 0, label: null },
    ],
  };
  const expected = [[3, "BLOB • 32 B • CAFE"], [2, "NULL"], [1, ""], [0, null]];
  const json = displayedTextExport(grid, "json");
  assert.deepEqual(JSON.parse(json.text), expected.map(([id, label]) => ({ id, label })));
  assert.deepEqual(displayedParquetPayload(grid), { columns: grid.columns, rows: expected });
  assert.equal(grid.rows[0].label, blob);
});

test("displayed text exports respect the CSV setting and escape text for each format", async () => {
  const { displayedTextExport } = await import("../frontend/js/utils/queryExport.js");
  const grid = { columns: ["a", "b"], rows: [{ a: 'A;"B"', b: "C\tD|\nE" }] };
  const content = format => displayedTextExport(grid, format, ";").text;
  assert.equal(content("csv"), 'a;b\n"A;""B""";"C\tD|\nE"');
  assert.equal(content("tsv"), 'a\tb\n"A;""B"""\t"C\tD|\nE"');
  assert.equal(content("md"), '| a | b |\n| --- | --- |\n| A;"B" | C\tD\\|<br>E |');
  grid.rows = [];
  assert.equal(content("csv"), "a;b");
  assert.equal(content("json"), "[]");
});
