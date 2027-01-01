const assert = require("node:assert/strict");
const test = require("node:test");

async function fixture(kind) {
  const { getState } = await import("../frontend/js/store.js");
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const state = getState();
  state.modal = {
    kind,
    chartName: "Top <Games>",
    queryTitle: "Sales & Returns",
    databaseLabel: "Local <DB>",
    impact: null,
    error: null,
    submitting: false,
  };
  return { modal: state.modal, render: () => renderModal(state) };
}

for (const [kind, form, busyLabel] of [
  ["delete-chart", "delete-query-chart", "Deleting..."],
  ["delete-query-history", "delete-query-history-confirm", "Deleting..."],
  ["clear-query-history", "clear-query-history-confirm", "Deleting..."],
]) {
  test(`${kind} requires a loaded impact and disables repeated submissions`, async () => {
    const { modal, render } = await fixture(kind);
    const loading = render();
    assert.ok(loading.includes(`data-form="${form}"`));
    assert.match(loading, kind === "clear-query-history" ? /Checking query history/ : /Checking charts/);
    assert.match(loading, /type="submit"[^>]*disabled/);
    assert.match(loading, /data-action="close-modal"[^>]*autofocus[^>]*>Cancel/);

    modal.error = { code: "IMPACT_FAILED", message: "Failed to check <notes>" };
    const failed = render();
    assert.match(failed, /Failed to check &lt;notes&gt;/);
    assert.doesNotMatch(failed, /Checking charts|Checking query history|data-deletion-impact/);
    assert.match(failed, /type="submit"[^>]*disabled/);

    modal.error = null;
    modal.impact = { chartCount: 1, token: "" };
    if (kind === "clear-query-history") Object.assign(modal.impact, { queryCount: 1, runCount: 1 });
    assert.match(render(), /type="submit"[^>]*disabled/);
    modal.impact.token = "review-token";
    const ready = render();
    assert.match(ready, /data-deletion-impact/);
    assert.match(ready, /data-impact-chart-count>1 chart</);
    assert.match(ready, /published PNG\./);
    assert.doesNotMatch(ready, /review-token|type="submit"[^>]*disabled/);

    modal.submitting = true;
    const submitting = render();
    assert.match(submitting, /type="submit"[^>]*disabled/);
    assert.ok(submitting.includes(busyLabel));
  });
}

test("chart deletion keeps the query and escapes its title", async () => {
  const { modal, render } = await fixture("delete-chart");
  modal.impact = { chartCount: 1, token: "one" };
  const html = render();
  assert.match(html, /Top &lt;Games&gt;/);
  assert.match(html, /linked query and its recorded runs are kept/);
});

test("query deletion shows chart counts and stays quiet for zero impact", async () => {
  const { modal, render } = await fixture("delete-query-history");
  modal.impact = { chartCount: 0, token: "none" };
  const empty = render();
  assert.match(empty, /Sales &amp; Returns/);
  assert.match(empty, /all its recorded runs/);
  assert.match(empty, /data-impact-chart-count>0 charts</);
  assert.doesNotMatch(empty, /published PNG|type="submit"[^>]*disabled/);

  modal.impact = {
    chartCount: 3,
    token: "updated",
  };
  modal.error = { code: "CHART_IMPACT_CHANGED", message: "Review the updated list before deleting." };
  const linked = render();
  assert.match(linked, /Review the updated list/);
  assert.doesNotMatch(linked, /type="submit"[^>]*disabled/);
  assert.match(linked, /data-impact-chart-count>3 charts</);
  assert.match(linked, /published PNGs/);
});

test("unsaved history shows only relevant chart counts and preserves saved queries and their charts", async () => {
  const { modal, render } = await fixture("clear-query-history");
  modal.filtered = true;
  modal.impact = { queryCount: 1, runCount: 1, chartCount: 2, token: "clear" };
  const html = render();
  assert.match(html, /Local &lt;DB&gt;/);
  assert.match(html, /Delete 1 unsaved query\?/);
  assert.match(html, /1 recorded run</);
  assert.match(html, /2 charts/);
  assert.match(html, /Search and tab filters/);
  assert.match(html, /Saved queries, their runs and charts will stay/);

  modal.impact = { queryCount: 1, runCount: 0, chartCount: 0, token: "unrun" };
  assert.match(render(), /No runs were recorded/);
  assert.doesNotMatch(render(), /0 charts|type="submit"[^>]*disabled/);

  modal.impact = { queryCount: 0, runCount: 0, chartCount: 0, token: "empty" };
  const empty = render();
  assert.match(empty, /No unsaved queries/);
  assert.match(empty, /type="submit"[^>]*disabled/);
  assert.doesNotMatch(empty, /0 charts|published PNG|Search and tab filters|Delete 0/);
});
