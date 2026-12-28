const assert = require("node:assert/strict");
const test = require("node:test");

test("empty and single-row results clamp positions and ignore invalid measurements", async () => {
  const { ResultRowHeights } = await import("../frontend/js/components/resultRowHeights.js");
  const empty = new ResultRowHeights(0);
  assert.equal(empty.count, 0);
  assert.equal(empty.offset(0), 0);
  assert.equal(empty.indexAt(0), -1);
  assert.equal(empty.measure(0, 12), false);

  const rows = new ResultRowHeights(1);
  assert.equal(rows.indexAt(-10), 0);
  assert.equal(rows.indexAt(50), 0);
  assert.equal(rows.measure(0, 41), false);
  for (const [index, px] of [[-1, 10], [1, 10], [0.5, 10], [0, 0], [0, -4], [0, NaN], [0, Infinity]]) {
    assert.equal(rows.measure(index, px), false);
  }
  assert.equal(rows.offset(1), 41);
});

test("fractional measurements can grow, shrink and return to the estimate in any order", async () => {
  const { ResultRowHeights } = await import("../frontend/js/components/resultRowHeights.js");
  const rows = new ResultRowHeights(7, 23.5);
  const expected = Array(7).fill(23.5);
  for (const [index, px] of [[6, 9], [2, 101.25], [0, 33], [3, 5.5], [2, 11], [0, 23.5], [6, 66]]) {
    assert.equal(rows.measure(index, px), true);
    assert.equal(rows.measure(index, px), false);
    expected[index] = px;
    let top = 0;
    for (const [i, height] of expected.entries()) {
      assert.equal(rows.offset(i), top);
      assert.equal(rows.indexAt(top), i);
      top += height;
      assert.equal(rows.indexAt(top - 0.01), i);
    }
    assert.equal(rows.offset(rows.count), top);
    assert.equal(rows.indexAt(top), rows.count - 1);
  }
});

test("sparse measurements shift later offsets across a 5000-row result", async () => {
  const { ResultRowHeights } = await import("../frontend/js/components/resultRowHeights.js");
  const rows = new ResultRowHeights(5000);
  assert.equal(rows.offset(rows.count), 5000 * 41);
  assert.equal(rows.indexAt(4096 * 41), 4096);
  rows.measure(4095, 111);
  rows.measure(1, 17);
  rows.measure(4999, 73);
  assert.equal(rows.offset(4095), 4095 * 41 - 24);
  assert.equal(rows.indexAt(4096 * 41), 4095);
  assert.equal(rows.indexAt(4096 * 41 + 46), 4096);
  assert.equal(rows.offset(5000), 5000 * 41 + 78);
  assert.equal(rows.indexAt(-1), 0);
  assert.equal(rows.indexAt(300000), 4999);
});
