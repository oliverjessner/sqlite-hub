const assert = require("node:assert/strict");
const test = require("node:test");

test("chart PNGs use a stable path and absolute public URL", async () => {
  const { buildChartPublicPath, buildChartPublicUrl } = await import("../frontend/js/lib/chartPublicUrl.js");
  const chart = { id: 1844, name: "AI [vs] REAL" };

  assert.equal(
    buildChartPublicPath(chart, "conn steam"),
    "/conn%20steam/chart/1844.png"
  );
  assert.equal(
    buildChartPublicUrl(chart, "conn_steam", "http://127.0.0.1:4173/"),
    "http://127.0.0.1:4173/conn_steam/chart/1844.png"
  );
});

test("invalid chart identifiers do not produce a public image URL", async () => {
  const { buildChartPublicUrl } = await import("../frontend/js/lib/chartPublicUrl.js");
  assert.equal(buildChartPublicUrl({ id: 0 }, "db-one"), "");
  assert.equal(buildChartPublicUrl({ id: 1 }, ""), "");
});
