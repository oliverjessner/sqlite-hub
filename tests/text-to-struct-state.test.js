const assert = require("node:assert/strict");
const test = require("node:test");

async function fixture(t) {
  const previousWindow = global.window;
  global.window = { setTimeout() {}, clearTimeout() {} };
  t.after(() => { global.window = previousWindow; });
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (url !== "/api/text-to-struct/convert") throw new Error(`Unexpected request: ${url}`);
    const { input, output, outputOptions } = JSON.parse(options.body);
    const records = [{ name: input }];
    const { promise, resolve } = Promise.withResolvers();
    requests.push({
      succeed: () => resolve(Response.json({
        success: true,
        data: {
          output: output === "sqlite" ? `INSERT INTO "${outputOptions.table}" VALUES ('${input}');` : JSON.stringify(records),
          records,
          errors: [],
        },
        metadata: { format: output, recordCount: 1, errorCount: 0 },
      })),
      fail: () => resolve(Response.json({
        success: false, error: { code: "TEXT_TO_STRUCT_CONVERSION_ERROR", message: "Invalid input" },
      }, { status: 400 })),
    });
    return promise;
  });
  const store = await import(`../frontend/js/store.js?text-to-struct=${encodeURIComponent(t.name)}`);
  const state = () => store.getState().textToStruct;
  const field = state().fields[0].id;
  store.setTextToStructInput("Ada");
  store.updateTextToStructField(field, "name", "name");
  store.setTextToStructOutput("sqlite");

  function start() {
    const count = requests.length;
    const pending = store.convertCurrentTextToStruct();
    assert.equal(requests.length, count + 1);
    return { pending, ...requests.at(-1) };
  }
  async function convert() {
    const run = start();
    run.succeed();
    assert.equal(await run.pending, true);
    assert.equal(state().result.stale, false);
    return state().result;
  }
  return { store, field, state, start, convert };
}

test("editing then reverting input retains stale output until a successful conversion", async t => {
  const { store, state, start, convert } = await fixture(t);
  const previous = await convert();
  store.setCurrentQuery("SELECT 1");
  store.setTextToStructInput("Grace", { notify: false });
  assert.deepEqual(state().result, { ...previous, stale: true });
  store.setTextToStructInput("Ada");
  assert.equal(state().result.stale, true);
  assert.equal(store.transferTextToStructSqlToEditor(), false);
  store.updateTextToStructOutputOptions("table", "  people  ", { notify: false });
  const retry = start();
  retry.fail();
  assert.equal(await retry.pending, false);
  assert.equal(state().error.code, "TEXT_TO_STRUCT_CONVERSION_ERROR");
  assert.deepEqual(state().result, { ...previous, stale: true });
  assert.equal(store.transferTextToStructSqlToEditor(), false);
  assert.equal(store.getState().editor.sqlText, "SELECT 1");

  const current = await convert();
  assert.equal(current.table, "people");
  assert.equal(store.transferTextToStructSqlToEditor(), true);
  const { editor } = store.getState();
  assert.equal(editor.sqlText, `INSERT INTO "people" VALUES ('Ada');`);
  assert.equal(editor.queryTabs[0].title, current.table);
  assert.equal(editor.lastExecutedSql, "");
});

test("only effective parser, schema, deduplication and output changes invalidate a conversion", async t => {
  const { store, field, state, convert } = await fixture(t);
  const original = await convert();
  store.setTextToStructInput("Ada");
  store.updateTextToStructField(field, "name", "name");
  store.updateTextToStructParser("delimiter", "|");
  store.updateTextToStructParser("separator", "=");
  store.updateTextToStructOutputOptions("table", "  items ");
  store.setTextToStructOutput("sqlite");
  store.setTextToStructDeduplicate(false);
  store.setTextToStructErrorMode("collect");
  assert.deepEqual(state().result, original);

  for (const change of [
    () => store.updateTextToStructParser("delimiter", ",", { notify: false }),
    () => store.setTextToStructParserType("csv"),
    () => store.updateTextToStructParser("header", false),
    () => store.updateTextToStructField(field, "trim", false),
    () => store.updateTextToStructField(field, "unique", true),
    () => store.setTextToStructDeduplicate(true),
    () => store.toggleTextToStructDeduplicateField("name", true),
    () => store.clearTextToStructDeduplicateFields(),
    () => store.setTextToStructErrorMode("skip"),
    () => store.updateTextToStructOutputOptions("createTable", false),
    () => store.updateTextToStructOutputOptions("table", "people", { notify: false }),
    () => store.setTextToStructOutput("json"),
  ]) {
    const previous = state().result;
    change();
    assert.deepEqual(state().result, { ...previous, stale: true }, String(change));
    assert.equal(store.transferTextToStructSqlToEditor(), false);
    await convert();
  }
  store.updateTextToStructOutputOptions("table", "ignored_for_json");
  assert.equal(state().result.stale, false);
  const added = store.addTextToStructField();
  assert.equal(state().result.stale, true);
  assert.equal(await store.convertCurrentTextToStruct(), false);
  assert.equal(state().result.stale, true);
  store.updateTextToStructField(added, "name", "city");
  await convert();
  store.removeTextToStructField(added);
  assert.equal(state().result.stale, true);
});

test("a reply for a draft edited in flight cannot make outdated SQL transferable", async t => {
  const { store, field, state, start, convert } = await fixture(t);
  await convert();
  const run = start();
  assert.equal(store.transferTextToStructSqlToEditor(), false);
  store.updateTextToStructField(field, "name", "customer", { notify: false });
  assert.equal(state().converting, false);
  run.succeed();
  assert.equal(await run.pending, false);
  assert.equal(state().result.stale, true);
  assert.equal(store.transferTextToStructSqlToEditor(), false);

  const outdated = start();
  store.setTextToStructInput("Grace");
  const latest = await convert();
  outdated.fail();
  assert.equal(await outdated.pending, false);
  assert.equal(state().error, null);
  assert.deepEqual(state().result, latest);
});

test("Clear discards delayed output without ending a newer conversion", async t => {
  const { store, state, start, convert } = await fixture(t);
  await convert();
  const previous = start();
  store.clearTextToStruct();
  assert.equal(state().input, "");
  assert.equal(state().result.stale, false);
  store.setTextToStructInput("Grace");
  const latest = start();
  previous.succeed();
  assert.equal(await previous.pending, false);
  assert.equal(state().result.output, "");
  assert.equal(state().result.metadata, null);
  assert.equal(state().converting, true);
  latest.succeed();
  assert.equal(await latest.pending, true);
  assert.equal(state().converting, false);
  assert.deepEqual(state().result.records, [{ name: "Grace" }]);
});
