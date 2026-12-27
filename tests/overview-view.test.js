const assert = require("node:assert/strict");
const test = require("node:test");

test("Top Tables provides a single Browse link per row and preserves special characters", async () => {
  const { renderOverviewView } = await import("../frontend/js/views/overview.js");
  const { parseHash } = await import("../frontend/js/router.js");
  const names = ['Sales / #1? <EU> & "UK"', "50% #/ Frühjahr", "Asia%2FAfrica"];
  const { main } = renderOverviewView({
    connections: { active: { id: "conn_demo", label: "Demo", path: "/local/demo.db" } },
    overview: { data: { topTablesByRowCount: names.map(name => ({ name, rowCount: 1, indexCount: 0 })) } },
  });
  const table = main.match(/<table data-top-tables[\s\S]*?<\/table>/)[0];
  const links = [...table.matchAll(/<a href="([^"]+)"/g)];
  assert.equal(links.length, names.length);
  assert.doesNotMatch(table, /<EU>|\/local\/demo.db/);
  assert.match(table, /aria-label="Open Sales \/ #1\? &lt;EU&gt; &amp; &quot;UK&quot; in Browse"/);
  for (const [index, [, href]] of links.entries()) {
    const route = parseHash(href);
    assert.equal(route.name, "data");
    assert.equal(route.params.mode, "browse");
    assert.equal(route.params.connectionId, "conn_demo");
    assert.equal(route.params.tableName, names[index]);
    assert.equal(route.params.rowPrimaryKey, null);
  }
});
