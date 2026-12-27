const assert = require('node:assert/strict');
const test = require('node:test');

async function fixture() {
  const { getState } = await import('../frontend/js/store.js');
  const { renderDataView } = await import('../frontend/js/views/data.js');
  const { renderModal } = await import('../frontend/js/components/modal.js');
  const state = getState();
  state.connections.active = { id: 'local', readOnly: false };
  state.route = { name: 'data', path: '/browse/items', params: { mode: 'browse' } };
  const table = {
    name: 'items', columns: ['id', 'name'],
    columnMeta: [{ name: 'id', affinity: 'INTEGER' }, { name: 'name', affinity: 'TEXT' }],
    rows: Array.from({ length: 25 }, (_, i) => ({ id: i + 51, name: 'Item ' + (i + 51) })),
    filter: { column: 'name', operator: '=', matchMode: 'contains', value: 'Item' },
    sort: { column: 'id', direction: 'asc' },
    page: 3, offset: 50, limit: 25, hasMore: true,
    rowCount: null, totalRowCount: null, pageCount: null, countsPending: true,
  };
  const browser = state.dataBrowser;
  Object.assign(browser, {
    table, selectedTable: table.name, tablesVisible: false, filterVisible: true,
    searchColumn: 'name', searchQuery: 'Item', page: 3, pageSize: 25,
  });
  state.modal = { kind: 'data-export', filename: 'items' };
  return { table, browser, view: () => renderDataView(state).main, dialog: () => renderModal(state) };
}

test('Browse uses the visible range and hasMore while counting, then displays exact totals', async () => {
  const { table, view } = await fixture();
  const pending = view();
  assert.match(pending, /data-row-count-state="pending">Counting rows…/);
  assert.match(pending, /Rows 51-75 \/\/ columns 2/);
  assert.match(pending, /page 3<\/div>/);
  assert.match(pending, /data-page="2"[^>]*>Prev/);
  assert.match(pending, /data-page="4"[^>]*>Next/);
  assert.doesNotMatch(pending, /data-action="(?:set-data-page|open-data-export-modal)"[^>]*disabled|0 matching rows/);

  Object.assign(table, { countsPending: false, rowCount: 83, totalRowCount: 100, pageCount: 4 });
  const counted = view();
  assert.match(counted, /83 of 100 rows/);
  assert.match(counted, /showing 51-75 of 83 filtered rows/);
  assert.match(counted, /page 3 \/ 4/);
  assert.doesNotMatch(counted, /Counting rows|Row count unavailable/);
});

test('compact Browse remains navigable if counting fails and never invents a final page', async () => {
  const { table, browser, view } = await fixture();
  browser.compact = true;
  Object.assign(table, { countsPending: false, countsFailed: true });
  const failed = view();
  assert.match(failed, /data-row-count-state="failed">Row count unavailable/);
  assert.match(failed, /Rows 51-75</);
  assert.match(failed, /page 3<\/div>/);
  assert.doesNotMatch(failed, /data-page="[24]"[^>]*disabled|0 matching rows/);

  Object.assign(table, { hasMore: false, rows: [] });
  const empty = view();
  assert.match(empty, /No rows on this page/);
  assert.match(empty, /data-page="4"[^>]*disabled[^>]*>Next/);
  assert.doesNotMatch(empty, /data-page="2"[^>]*disabled|NO_ROWS_MATCH_FILTER|0-0 of 0/);
});

test('a new search stays editable while Browse loads and the scope refers to the previous rows', async () => {
  const { browser, view } = await fixture();
  browser.searchQuery = 'Item "new"';
  browser.tableLoading = true;
  const loading = view();
  assert.match(loading, /data-bind="data-search-query"[^>]*value="Item &quot;new&quot;"/);
  assert.doesNotMatch(loading, /<input[^>]*(?:disabled|readonly)[^>]*>/);
  assert.match(loading, /name contains Item</);
  assert.match(loading, /data-action="open-data-export-modal"[^>]*disabled/);
  assert.doesNotMatch(loading, /data-action="select-data-row"/);
  assert.match(loading, /data-page="2"[^>]*disabled/);
  assert.match(loading, /data-page="4"[^>]*disabled/);
});

test('Export and Duplicate still include all filtered rows when a count is pending or unavailable', async () => {
  const { table, dialog } = await fixture();
  for (const failed of [false, true]) {
    Object.assign(table, { countsPending: !failed, countsFailed: failed });
    const html = dialog();
    assert.match(html, /data-data-export-scope/);
    assert.match(html, failed ? /Row count unavailable/ : /Counting rows…/);
    assert.match(html, /name contains Item</);
    assert.match(html, /id ascending/);
    assert.match(html, /Export and Duplicate include all matching rows across all pages/);
    assert.match(html, /data-export-format="table"/);
    assert.doesNotMatch(html, /data-action="export-data-format"[^>]*disabled|0 matching rows/);
  }
});
