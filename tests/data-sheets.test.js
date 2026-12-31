const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const Database = require('better-sqlite3');
const { DataBrowserService } = require('../server/services/sqlite/dataBrowserService');
const moduleUrl = name => pathToFileURL(path.resolve(__dirname, '../frontend/js', name)).href;

async function fixture(t, options = {}) {
  const { readOnly = false } = options;
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
    score INTEGER CHECK(score >= 0), derived TEXT GENERATED ALWAYS AS (upper(name)), payload BLOB) STRICT;
    CREATE TABLE other_items (id INTEGER PRIMARY KEY, label TEXT);
    INSERT INTO other_items(label) VALUES ('Other');
    INSERT INTO items(id, name, score, payload) VALUES (1, 'Alpha', 5, x'01'), (2, 'Beta', NULL, x'02');`);
  const service = new DataBrowserService({ connectionManager: { getActiveDatabase: () => db, assertWritable() {} } });
  const requests = [];
  let patchGate = null;
  const oldFetch = global.fetch;
  const oldWindow = global.window;
  const oldLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  if (options.localStorage) {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: options.localStorage });
  }
  global.window = { setTimeout: () => 0, clearTimeout() {} };
  global.fetch = async (url, options) => {
    requests.push({ url, ...options });
    try {
      let data;
      if (url === '/api/connections/active') data = { id: 'test', readOnly };
      else if (url.startsWith('/api/connections/')) data = [];
      else if (url === '/api/data') data = { tables: service.listTables() };
      else if (options.method === 'POST' && /\/row$/.test(url)) {
        const tableName = decodeURIComponent(new URL(url, 'http://test').pathname.split('/').at(-2));
        data = service.getTableRow(tableName, JSON.parse(options.body));
      } else if (url === '/api/data/items/rows/preview-update' && options.method === 'POST') {
        data = service.previewTableRowUpdate('items', JSON.parse(options.body));
      } else if (options.method === 'PATCH' && url === '/api/data/items/rows') {
        if (patchGate) await patchGate;
        data = service.updateTableRow('items', JSON.parse(options.body));
      } else if (options.method === 'POST' && /\/rows$/.test(url)) {
        const tableName = decodeURIComponent(new URL(url, 'http://test').pathname.split('/').at(-2));
        data = service.insertTableRow(tableName, JSON.parse(options.body ?? '{}'));
      } else if (options.method === 'POST' && /\/columns$/.test(url)) {
        const tableName = decodeURIComponent(new URL(url, 'http://test').pathname.split('/').at(-2));
        data = service.addTableColumn(tableName, JSON.parse(options.body ?? '{}'));
      } else if (options.method === 'PATCH' && /\/columns\//.test(url)) {
        const parts = new URL(url, 'http://test').pathname.split('/');
        data = service.renameTableColumn(
          decodeURIComponent(parts.at(-3)),
          decodeURIComponent(parts.at(-1)),
          JSON.parse(options.body ?? '{}'),
        );
      } else if (options.method === 'DELETE' && /\/columns\//.test(url)) {
        const parts = new URL(url, 'http://test').pathname.split('/');
        data = service.deleteTableColumn(decodeURIComponent(parts.at(-3)), decodeURIComponent(parts.at(-1)));
      } else if (url.startsWith('/api/data/')) {
        const tableName = decodeURIComponent(new URL(url, 'http://test').pathname.split('/').at(-1));
        data = service.getTableData(tableName, Object.fromEntries(new URL(url, 'http://test').searchParams));
      } else throw new Error(`Unexpected request: ${url}`);
      return new Response(JSON.stringify({ success: true, data }), { headers: { 'Content-Type': 'application/json' } });
    } catch (error) {
      return new Response(JSON.stringify({ success: false, error: { message: error.message, code: error.code } }),
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
  };
  t.after(() => {
    global.fetch = oldFetch;
    global.window = oldWindow;
    if (options.localStorage) {
      if (oldLocalStorageDescriptor) Object.defineProperty(globalThis, 'localStorage', oldLocalStorageDescriptor);
      else delete globalThis.localStorage;
    }
    db.close();
  });
  const store = await import(`${moduleUrl('store.js')}?sheets=${Math.random()}`);
  await store.setRoute({ name: 'connections', path: '/connections', params: {} });
  await store.setRoute({ name: 'data', path: '/data/items', params: { tableName: 'items' } });
  assert.equal(store.getState().dataBrowser.table.name, 'items');
  return { store, db, service, requests, setGate: gate => { patchGate = gate; } };
}

async function key(store, key, shiftKey = false) {
  const { handleDataCellKeydown } = await import(moduleUrl('components/editableDataCell.js'));
  let prevented = false;
  await handleDataCellKeydown({ key, shiftKey, preventDefault() { prevented = true; }, stopPropagation() {} }, {
    commit: store.commitDataCellEdit, cancel: store.cancelDataCellEdit, focus() {},
  });
  assert.equal(prevented, true);
}

test('Tables has sibling modes; each mode reloads its correct range and Browse retains its drawer', async t => {
  const { store, requests, db } = await fixture(t);
  const insert = db.prepare('INSERT INTO items(name,score) VALUES(?,?)');
  for (let i = 0; i < 60; i++) insert.run(`Filtered ${i}`, i);
  await store.setDataPageSize(25);
  await store.setDataSearchColumn('name');
  await store.setDataSearchQuery('Filtered');
  await store.sortDataTableByColumn('name');
  await store.setDataPage(2);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const before = store.getState().dataBrowser;
  const count = requests.length;
  let html = renderDataView(store.getState()).main;
  assert.doesNotMatch(html, /data-action="set-data-mode"/);
  assert.doesNotMatch(html, /data-data-mode-indicator/);
  assert.doesNotMatch(html, /Click a row to open the row editor/);
  assert.match(html, /data-bind="data-search-query"/);
  assert.match(html, /data-action="select-data-row"/);
  store.selectDataRow(0);
  assert.match(renderDataView(store.getState()).panel, /data-form="save-data-row"/);
  const { parseHash } = await import(moduleUrl('router.js'));
  await store.setRoute(parseHash('#/sheets'));
  store.selectDataRow(0);
  assert.equal(renderDataView(store.getState()).panel, '');
  html = renderDataView(store.getState()).main;
  assert.doesNotMatch(html, /data-action="select-data-row"/);
  assert.doesNotMatch(html, /data-data-mode-indicator/);
  assert.doesNotMatch(html, /Click a writable cell to edit/);
  assert.match(html, /data-sheet-grid/);
  assert.doesNotMatch(html, /data-bind="data-search-query"/);
  assert.doesNotMatch(html, /data-action="open-generate-data-modal"/);
  assert.doesNotMatch(html, /data-dropdown-button/);
  assert.doesNotMatch(html, /data-action="open-data-export-modal"/);
  assert.doesNotMatch(html, /data-action="refresh-view"/);
  assert.match(html, /data-sheets-infinite-scroll/);
  assert.match(html, /data-data-sheet-column-menu/);
  assert.match(html, /data-action="sort-data-column"/);
  assert.match(html, /data-action="insert-data-sheet-column-left"/);
  assert.match(html, /data-action="insert-data-sheet-column-right"/);
  assert.match(html, /data-action="open-rename-data-sheet-column-modal"/);
  assert.match(html, /data-action="open-delete-data-sheet-column-modal"/);
  assert.match(html, /data-data-sheet-column-resizer/);
  assert.doesNotMatch(html, /data-action="set-data-page"/);
  assert.doesNotMatch(html, /data-action="set-data-page-size"/);
  assert.match(html, /data-sheet-row-number[^>]*>\s*26\s*</);
  assert.match(html, /data-sheet-row-number[^>]*>\s*27\s*</);
  await store.setRoute(parseHash('#/browse'));
  const after = store.getState().dataBrowser;
  for (const field of ['selectedTable', 'table', 'page', 'pageSize', 'searchQuery', 'searchColumn', 'filterOperator', 'sortColumn', 'sortDirection']) {
    assert.deepEqual(after[field], before[field]);
  }
  assert.equal(requests.length, count + 2);
  store.selectDataRow(1);
  assert.match(renderDataView(store.getState()).panel, /Row Editor/);
});

test('Browse moves its single row tab stop with selection and announces only the applied sort', async t => {
  const { store } = await fixture(t);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const render = () => renderDataView(store.getState()).main;
  const rowStops = html => [...html.matchAll(/<tr\b[^>]*data-action="select-data-row"[^>]*>/g)]
    .map(([row]) => [row.match(/data-row-index="(\d+)"/)?.[1], row.match(/tabindex="(-?\d+)"/)?.[1]]);
  const sortedHeaders = html => [...html.matchAll(/<th\b[^>]*aria-sort="([^"]+)"[^>]*>[\s\S]*?<\/th>/g)]
    .map(([header, direction]) => [header.match(/data-column-name="([^"]+)"/)?.[1], direction]);

  const initial = render();
  assert.deepEqual(rowStops(initial), [['0', '0'], ['1', '-1']]);
  assert.doesNotMatch(initial, /aria-sort=/);
  store.selectDataRow(1);
  assert.deepEqual(rowStops(render()), [['0', '-1'], ['1', '0']]);

  const ascending = store.sortDataTableByColumn('score');
  const pending = render();
  await ascending;
  assert.doesNotMatch(pending, /aria-sort=/);
  assert.deepEqual(sortedHeaders(render()), [['score', 'ascending']]);
  const descending = store.sortDataTableByColumn('score');
  const reversing = render();
  await descending;
  assert.deepEqual(sortedHeaders(reversing), [['score', 'ascending']]);
  assert.deepEqual(sortedHeaders(render()), [['score', 'descending']]);

  await store.setDataSearchColumn('name');
  await store.setDataSearchQuery('missing');
  const empty = render();
  assert.match(empty, /NO_ROWS_MATCH_FILTER/);
  assert.deepEqual(rowStops(empty), []);
  assert.doesNotMatch(empty, /<tr\b[^>]*tabindex="\d+"/);

  await store.clearDataFilter();
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  const sheets = render();
  assert.match(sheets, /data-sheet-cell/);
  assert.doesNotMatch(sheets, /<tr\b[^>]*(?:tabindex="\d+"|data-action="select-data-row")/);
});

test('Browse and Sheets describe the applied filter and sort, even with no matches or a pending input', async t => {
  const { store, requests } = await fixture(t);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const { renderModal } = await import(moduleUrl('components/modal.js'));
  await store.setDataSearchColumn('name');
  await store.setDataFilterOperator('equals');
  await store.setDataSearchQuery('Al');
  await store.sortDataTableByColumn('score');
  const state = store.getState();
  assert.equal(state.dataBrowser.table.rowCount, 0);
  assert.equal(state.dataBrowser.table.totalRowCount, 2);
  state.dataBrowser.searchQuery = 'Alpha';
  state.dataBrowser.tableLoading = true;
  const pending = renderDataView(state).main;
  assert.match(pending, /data-table-scope/);
  assert.match(pending, /0 of 2 rows/);
  assert.match(pending, /name equals Al</);
  assert.match(pending, /score ascending/);
  assert.match(pending, /NO_ROWS_MATCH_FILTER/);
  assert.match(pending, /data-action="open-data-export-modal"[^>]*disabled/);
  store.openDataExportModal();
  const modal = renderModal(store.getState());
  assert.match(modal, /0 of 2 rows/);
  assert.match(modal, /all matching rows across all pages/);
  assert.doesNotMatch(modal, /clear-data-filter/);
  store.closeModal();
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  assert.match(renderDataView(store.getState()).main, /name equals Al</);
  const before = requests.length;
  assert.equal(await store.clearDataFilter(), true);
  assert.equal(requests.length, before + 1);
  assert.doesNotMatch(requests.at(-1).url, /filter/);
  assert.match(requests.at(-1).url, /offset=0/);
  const { dataBrowser } = store.getState();
  assert.equal(dataBrowser.table.filter, null);
  assert.equal(dataBrowser.table.rowCount, 2);
  assert.equal(dataBrowser.sortColumn, 'score');
  assert.equal(dataBrowser.page, 1);
  assert.doesNotMatch(renderDataView(store.getState()).main, /clear-data-filter/);
  await store.setRoute({ name: 'data', path: '/browse', params: {} });
  store.openDataExportModal();
  assert.match(renderModal(store.getState()), /all rows in the table/);
});

// Delay the counts independently of the page and let stale responses arrive
// even after abort, so these checks do not depend on transport timing.
async function streamedBrowse(t) {
  const { store, service } = await fixture(t);
  const fallback = global.fetch;
  const streams = [];
  global.fetch = async (url, init) => {
    const params = new URL(url, 'http://test').searchParams;
    if (!params.has('stream')) return fallback(url, init);
    const data = service.getTableData('items', Object.fromEntries(params));
    const { rowCount, totalRowCount, pageCount } = data;
    const page = { ...data, rowCount: null, totalRowCount: null, pageCount: null, hasMore: false };
    const body = new ReadableStream({
      start(controller) {
        const send = event => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'));
        streams.push({
          signal: init.signal, page: () => send({ page }),
          finish(event = { success: true, data: { rowCount, totalRowCount, pageCount } }) {
            send(event);
            controller.close();
            return new Promise(resolve => setImmediate(resolve));
          },
        });
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } });
  };
  await store.setDataSearchColumn('name');
  return { store, streams, browser: () => store.getState().dataBrowser };
}

test('Browse publishes rows before counts and discards late results even during the typing pause', async t => {
  const { store, streams, browser } = await streamedBrowse(t);
  const first = store.setDataSearchQuery('a');
  streams[0].page();
  await first;
  assert.equal(browser().tableLoading, false);
  assert.equal(browser().table.countsPending, true);
  assert.equal(browser().table.rowCount, null);
  assert.equal(browser().table.rows.length, 2);

  await store.setDataSearchQuery('Al', { debounce: true });
  assert.ok(streams[0].signal.aborted);
  store.selectDataRow(0);
  await store.setDataPage(2);
  assert.equal(browser().selectedRowIndex, null);
  assert.equal(browser().page, 1);
  assert.equal(streams.length, 1);
  const second = store.setDataSearchQuery('Al');
  const third = store.setDataSearchQuery('Beta');
  assert.ok(streams[1].signal.aborted);
  streams[2].page();
  await third;
  streams[1].page();
  await second;
  await Promise.all([streams[0].finish(), streams[1].finish()]);
  assert.equal(browser().table.rowCount, null);
  assert.deepEqual(browser().table.rows.map(row => row.name), ['Beta']);
  store.selectDataRow(0);
  await streams[2].finish();
  assert.equal(browser().selectedRowIndex, 0);
  assert.equal(browser().table.countsPending, false);
  assert.equal(browser().table.rowCount, 1);
  assert.equal(browser().table.totalRowCount, 2);
});

test('Browse keeps visible rows after a count failure and stops reading when the table changes', async t => {
  const { store, streams, browser } = await streamedBrowse(t);
  const first = store.setDataSearchQuery('Al');
  streams[0].page();
  await first;
  await streams[0].finish({ success: false, error: { code: 'SQLITE_BUSY' }, message: 'Busy' });
  assert.equal(browser().table.countsFailed, true);
  assert.equal(browser().table.countsPending, false);
  assert.equal(browser().table.rowCount, null);
  assert.equal(browser().table.rows[0].name, 'Alpha');
  const second = store.setDataSearchQuery('Beta');
  streams[1].page();
  await second;
  await store.selectDataTable('other_items');
  assert.ok(streams[1].signal.aborted);
  await streams[1].finish();
  assert.equal(browser().table.name, 'other_items');
  assert.equal(browser().table.totalRowCount, 1);
  assert.equal(browser().error, null);
});

test('a late Browse filter cannot retarget a delete confirmation to the new row at the same index', async t => {
  const { store, requests } = await fixture(t);
  await store.setDataSearchColumn('name');
  store.selectDataRow(0);
  store.openDeleteDataRowModal('0');
  assert.equal(store.getState().modal.identity.values.id, 1);
  await store.setDataSearchQuery('Beta');
  store.selectDataRow(0);
  assert.equal(store.getState().dataBrowser.table.rows[0].id, 2);
  assert.equal(await store.submitDeleteRowConfirmation(), null);
  assert.match(store.getState().modal.error.message, /selection changed/);
  assert.equal(requests.some(request => request.method === 'DELETE'), false);
});

test('the scope escapes filter values and distinguishes text matching from numeric comparisons', async t => {
  const { store } = await fixture(t);
  const { renderTableScope } = await import(moduleUrl('components/tableScope.js'));
  await store.setDataSearchColumn('name');
  await store.setDataFilterOperator('!=');
  await store.setDataSearchQuery('<open>&"');
  const text = renderTableScope(store.getState().dataBrowser.table);
  assert.match(text, /name not contains &lt;open&gt;&amp;&quot;/);
  assert.doesNotMatch(text, /<open>/);
  await store.setDataSearchColumn('id');
  await store.setDataSearchQuery('1');
  const table = store.getState().dataBrowser.table;
  assert.match(renderTableScope(table), /id != 1/);
  assert.match(renderTableScope(table), /1 of 2 rows/);
  assert.match(renderTableScope({ ...table, totalRowCount: null }), /1 matching row</);
});

test('filtered Sheets keeps a dirty cell, then refreshes membership when that value changes', async t => {
  const { store, db } = await fixture(t);
  await store.setDataSearchColumn('name');
  await store.setDataSearchQuery('Alpha');
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  assert.equal(store.startDataCellEdit(0, 'name'), true);
  store.updateDataCellDraft('Gamma');
  assert.equal(await store.clearDataFilter(), false);
  assert.equal(await store.insertDataSheetRow(), false);
  assert.equal(store.getState().dataBrowser.editingCell.value, 'Gamma');
  assert.equal(await store.commitDataCellEdit(), true);
  const { table } = store.getState().dataBrowser;
  assert.equal(table.rowCount, 0);
  assert.equal(table.totalRowCount, 2);
  assert.deepEqual(table.rows, []);
  assert.equal(db.prepare('SELECT name FROM items WHERE id = 1').pluck().get(), 'Gamma');
});

test('Sheets follows the next editable cell by identity when an update changes the sort order', async t => {
  const { store } = await fixture(t);
  await store.sortDataTableByColumn('name');
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  assert.equal(store.startDataCellEdit(0, 'name'), true);
  store.updateDataCellDraft('Zulu');
  assert.equal(await store.commitDataCellEdit(1), true);
  const { table, editingCell } = store.getState().dataBrowser;
  assert.deepEqual(table.rows.map(row => row.name), ['Beta', 'Zulu']);
  assert.equal(editingCell.columnName, 'score');
  assert.equal(editingCell.rowIndex, 1);
  assert.deepEqual(editingCell.identity, table.rows[1].__identity);
});

test('Sheets keeps the loaded range and Tab target when editing a filter column past the first batch', async t => {
  const { store, db, requests } = await fixture(t);
  const insert = db.prepare('INSERT INTO items(name,score) VALUES(?,?)');
  for (let i = 0; i < 310; i++) insert.run(`Match ${i}`, i);
  await store.setDataSearchColumn('name');
  await store.setDataSearchQuery('Match');
  await store.sortDataTableByColumn('id');
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  await store.loadMoreDataSheets();
  await store.loadMoreDataSheets();
  const before = store.getState().dataBrowser.table;
  assert.equal(before.rows.length, 300);
  assert.equal(store.startDataCellEdit(275, 'name'), true);
  store.updateDataCellDraft('Match edited');
  assert.equal(await store.commitDataCellEdit(1), true);
  const { table, editingCell, sheetsHasMore } = store.getState().dataBrowser;
  assert.equal(table.rows.length, 300);
  assert.equal(table.rowCount, 310);
  assert.equal(table.rows[275].name, 'Match edited');
  assert.equal(editingCell.columnName, 'score');
  assert.deepEqual(editingCell.identity, before.rows[275].__identity);
  assert.equal(sheetsHasMore, true);
  assert.equal(await store.loadMoreDataSheets(), true);
  assert.match(requests.at(-1).url, /offset=300/);
  assert.equal(store.getState().dataBrowser.table.rows.length, 310);
});

test('filtered Sheets counts new rows outside the filter and follows renamed or removed columns', async t => {
  const { store } = await fixture(t);
  await store.selectDataTable('other_items');
  await store.setDataSearchColumn('label');
  await store.setDataSearchQuery('Other');
  await store.sortDataTableByColumn('label');
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  assert.equal(await store.insertDataSheetRow(), true);
  const afterInsert = store.getState();
  assert.equal(afterInsert.dataBrowser.table.rowCount, 1);
  assert.equal(afterInsert.dataBrowser.table.totalRowCount, 2);
  assert.equal(afterInsert.dataBrowser.table.rows.length, 1);
  assert.doesNotMatch(afterInsert.toasts.at(-1)?.message ?? '', /Clear the filter/i);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  assert.match(renderDataView(afterInsert).main, /data-action="show-new-sheet-row"/);
  store.openRenameDataSheetColumnModal('label');
  assert.equal(await store.submitRenameDataSheetColumn('title'), true);
  const renamed = store.getState().dataBrowser.table;
  assert.equal(renamed.filter.column, 'title');
  assert.equal(renamed.sort.column, 'title');
  store.openDeleteDataSheetColumnModal('title');
  assert.equal(await store.submitDeleteDataSheetColumn(), true);
  const afterDelete = store.getState().dataBrowser.table;
  assert.equal(afterDelete.filter, null);
  assert.equal(afterDelete.sort.column, null);
  assert.equal(afterDelete.rows.length, 2);
});

test('Browse keeps the draft controls mounted through failed previews and failed writes', async t => {
  const { store, requests, db } = await fixture(t);
  const { renderDataRowEditorPanel } = await import(moduleUrl('views/data.js'));
  store.selectDataRow(0);
  const original = renderDataRowEditorPanel(store.getState());
  const panels = new Set();
  store.subscribe(state => panels.add(renderDataRowEditorPanel(state)));
  const pending = store.openDataRowUpdatePreview('0', { name: 'Alpha' });
  assert.equal(store.getState().modal.loading, true);
  assert.equal(await store.submitRowUpdatePreviewConfirmation(), null);
  assert.equal(await pending, null);
  assert.match(store.getState().modal.error.message, /No row values changed/);
  assert.equal(await store.submitRowUpdatePreviewConfirmation(), null);
  store.closeModal();

  await store.openDataRowUpdatePreview('0', { name: 'Beta', score: null });
  assert.equal(await store.submitRowUpdatePreviewConfirmation(), null);
  const { modal } = store.getState();
  assert.equal(modal.submitting, false);
  assert.match(modal.error.message, /UNIQUE/);
  assert.deepEqual(modal.values, { name: 'Beta', score: null });
  store.closeModal();
  assert.deepEqual([...panels], [original]);
  assert.equal(requests.filter(request => request.method === 'PATCH').length, 1);
  assert.deepEqual(db.prepare('SELECT name, score FROM items WHERE id=1').get(), { name: 'Alpha', score: 5 });
});

test('Browse ignores a cancelled preview and never applies a review to a different selection', async t => {
  const { store, requests } = await fixture(t);
  store.selectDataRow(0);
  const pending = store.openDataRowUpdatePreview('0', { name: 'Old draft' });
  store.closeModal();
  const next = store.openDataRowUpdatePreview('0', { name: 'New draft' });
  assert.equal(await pending, null);
  await next;
  assert.equal(store.getState().modal.preview.changes[0].newValue, 'New draft');
  store.selectDataRow(1);
  assert.equal(await store.submitRowUpdatePreviewConfirmation(), null);
  assert.equal(store.getState().modal, null);
  assert.equal(store.getState().dataBrowser.selectedRowIndex, 1);
  assert.equal(requests.some(request => request.method === 'PATCH'), false);
});

test('Browse applies the reviewed values only once for a targeted row outside the visible page', async t => {
  const { store, db, requests, setGate } = await fixture(t);
  const { parseHash } = await import(moduleUrl('router.js'));
  const identity = store.getState().dataBrowser.table.rows[1].__identity;
  await store.setDataSearchColumn('name');
  await store.setDataSearchQuery('Alpha');
  await store.setRoute(parseHash('#/data/items#2'));
  const { dataBrowser } = store.getState();
  assert.equal(dataBrowser.selectedRowIndex, null);
  assert.equal(dataBrowser.selectedRow.name, 'Beta');
  const values = { name: 'Reviewed', score: '12' };
  await store.openDataRowUpdatePreview('', values, identity);
  values.name = 'Later edit';
  const gate = Promise.withResolvers();
  setGate(gate.promise);
  const applying = store.submitRowUpdatePreviewConfirmation();
  store.closeModal();
  assert.equal(store.getState().modal.submitting, true);
  assert.equal(await store.submitRowUpdatePreviewConfirmation(), null);
  gate.resolve();
  await applying;
  assert.equal(store.getState().modal, null);
  const patches = requests.filter(request => request.method === 'PATCH');
  assert.equal(patches.length, 1);
  assert.deepEqual(JSON.parse(patches[0].body), { connectionId: 'test', identity, values: { name: 'Reviewed', score: '12' } });
  assert.deepEqual(db.prepare('SELECT name, score FROM items ORDER BY id').raw().all(), [['Alpha', 5], ['Reviewed', 12]]);
});

test('Sheets uses real metadata for editable, primary key, generated, BLOB, unsafe and read-only cells', async t => {
  const { store } = await fixture(t);
  const { getDataCellReadonlyReason, renderEditableDataCell } = await import(moduleUrl('components/editableDataCell.js'));
  store.setDataMode('sheets');
  const state = store.getState();
  const row = state.dataBrowser.table.rows[0];
  assert.equal(getDataCellReadonlyReason(state, row, 'name'), '');
  assert.match(renderEditableDataCell(state, row, 0, 'name').attrs, /data-action="edit-data-cell"/);
  for (const [column, message] of [['id', /Primary-key/], ['derived', /Generated/], ['payload', /BLOB/]]) {
    assert.match(getDataCellReadonlyReason(state, row, column), message);
    const { attrs } = renderEditableDataCell(state, row, 0, column);
    assert.match(attrs, /tabindex="0" aria-readonly="true"/);
    assert.match(attrs, message);
    assert.doesNotMatch(attrs, /data-action/);
    assert.equal(store.startDataCellEdit(0, column), false);
  }
  for (const property of ['notSafelyUpdatable', 'isShadow', 'readOnly']) {
    const copy = structuredClone(state);
    copy.dataBrowser.table[property] = true;
    assert.ok(getDataCellReadonlyReason(copy, row, 'name'));
    assert.doesNotMatch(renderEditableDataCell(copy, row, 0, 'name').attrs, /data-action/);
  }
  state.connections.active.readOnly = true;
  assert.match(getDataCellReadonlyReason(state, row, 'name'), /read-only/);
  state.connections.active.readOnly = false;
  assert.match(getDataCellReadonlyReason(state, { ...row, __identity: null }, 'name'), /stable identity/);
});

test('Browse, Sheets and query results badge only SQL NULL and empty strings', async t => {
  const { store, db } = await fixture(t);
  db.exec(`CREATE TABLE samples (id INTEGER PRIMARY KEY, label TEXT, missing TEXT, blank TEXT);
    INSERT INTO samples VALUES (0, 'NULL', NULL, '');`);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const { renderQueryResultsPane } = await import(moduleUrl('components/queryResults.js'));
  await store.setRoute({ name: 'data', path: '/browse', params: { tableName: 'samples' } });
  const browse = renderDataView(store.getState()).main;
  const result = renderQueryResultsPane(store.getState().dataBrowser.table);
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'samples', mode: 'sheets' } });
  for (const html of [browse, result, renderDataView(store.getState()).main]) {
    const body = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/)[1];
    assert.equal(body.match(/data-value-state=/g)?.length, 2);
    assert.match(body, />0<\/span>/);
    assert.match(body, />NULL<\/span>[\s\S]*data-value-state="null"[^>]*>NULL<\/span>/);
    assert.match(body, /data-value-state="empty"[^>]*>EMPTY STRING<\/span>/);
  }
});

function sheetHeader(html, name) {
  const header = html.match(/<th\b[^>]*data-data-sheet-header[^>]*>[\s\S]*?<\/th>/g)
    ?.find(fragment => fragment.includes(`data-column-name="${name}"`));
  assert.ok(header, `Missing Sheets header for ${name}`);
  return header;
}

test('Sheets separates foreign key links from locks and keeps Browse headers unchanged', async t => {
  const { store, db } = await fixture(t);
  db.exec(`CREATE TABLE linked_items (
    id INTEGER PRIMARY KEY,
    other_id INTEGER REFERENCES other_items(id),
    note TEXT
  ); INSERT INTO linked_items(other_id, note) VALUES (1, 'Linked');`);
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'linked_items', mode: 'sheets' } });
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const html = renderDataView(store.getState()).main;

  assert.match(sheetHeader(html, 'id'), /data-sheet-column-lock="primary-key"[^>]*title="Primary-key identity columns cannot be edited\."/);
  assert.match(sheetHeader(html, 'other_id'), /data-sheet-column-link[^>]*title="Foreign key → other_items.id">link</);
  assert.doesNotMatch(sheetHeader(html, 'other_id'), /data-sheet-column-lock/);
  assert.doesNotMatch(sheetHeader(html, 'note'), /data-sheet-column-(lock|link)/);
  assert.equal(store.startDataCellEdit(0, 'other_id'), true);

  const readOnly = store.getState();
  readOnly.connections.active.readOnly = true;
  const header = sheetHeader(renderDataView(readOnly).main, 'other_id');
  assert.match(header, /data-sheet-column-link/);
  assert.match(header, /data-sheet-column-lock="read-only"/);

  await store.setRoute({ name: 'data', path: '/browse', params: { tableName: null, mode: 'browse' } });
  assert.doesNotMatch(renderDataView(store.getState()).main, /data-sheet-column-(lock|link)/);
});

test('Sheets distinguishes whole-column restrictions from individual BLOBs or missing row identities', async t => {
  const { store } = await fixture(t);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  store.setDataMode('sheets');
  const state = store.getState();
  state.dataBrowser.table.rows[0].__identity = null;
  const html = renderDataView(state).main;
  assert.match(sheetHeader(html, 'derived'), /data-sheet-column-lock="generated"/);
  assert.doesNotMatch(sheetHeader(html, 'payload'), /data-sheet-column-lock/);
  assert.doesNotMatch(sheetHeader(html, 'name'), /data-sheet-column-lock/);
  for (const [flag, kind] of [['notSafelyUpdatable', 'no-identity'], ['readOnly', 'read-only'], ['isShadow', 'shadow']]) {
    const copy = structuredClone(state);
    copy.dataBrowser.table[flag] = true;
    assert.ok(sheetHeader(renderDataView(copy).main, 'name').includes(`data-sheet-column-lock="${kind}"`));
  }
});

test('Sheets resolves implicit composite targets in primary key order and marks a shared primary and foreign key', async t => {
  const { db, store } = await fixture(t);
  db.exec(`CREATE TABLE parents (label TEXT, code TEXT, PRIMARY KEY (code, label));
    CREATE TABLE children (
      parent_code TEXT PRIMARY KEY, parent_label TEXT,
      FOREIGN KEY (PARENT_CODE, parent_label) REFERENCES parents
    );`);
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'children', mode: 'sheets' } });
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const html = renderDataView(store.getState()).main;
  const code = sheetHeader(html, 'parent_code');
  assert.match(code, /title="Foreign key → parents.code"/);
  assert.match(code, /data-sheet-column-lock="primary-key"/);
  assert.match(sheetHeader(html, 'parent_label'), /title="Foreign key → parents.label"/);
});

test('Sheets escapes all targets on one column and avoids guessing missing primary keys', async t => {
  const { db, store } = await fixture(t);
  db.exec(`CREATE TABLE "p<&>" ("code""a" TEXT UNIQUE);
    CREATE TABLE "a.b" (c INTEGER PRIMARY KEY);
    CREATE TABLE a ("b.c" INTEGER PRIMARY KEY);
    CREATE TABLE links (
      id INTEGER PRIMARY KEY,
      " key " TEXT REFERENCES "p<&>"("code""a") REFERENCES other_items(id),
      overlap INTEGER REFERENCES "a.b"(c) REFERENCES a("b.c"),
      missing_id INTEGER REFERENCES missing_parent
    );`);
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'links', mode: 'sheets' } });
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const html = renderDataView(store.getState()).main;
  const header = sheetHeader(html, ' key ');
  assert.equal(header.match(/data-sheet-column-link/g)?.length, 1);
  assert.match(header, /&quot;p&lt;&amp;&gt;&quot;\.&quot;code&quot;&quot;a&quot;/);
  assert.match(header, /other_items\.id/);
  assert.doesNotMatch(header, /p<&>/);
  const overlap = sheetHeader(html, 'overlap');
  assert.match(overlap, /&quot;a\.b&quot;\.c/);
  assert.match(overlap, /a\.&quot;b\.c&quot;/);
  assert.match(sheetHeader(html, 'missing_id'), /title="Foreign key → missing_parent \(primary key\)"/);
});

test('compact Browse keeps active filters and opens tables without changing desktop preferences', async t => {
  const writes = [];
  const { store, requests } = await fixture(t, { localStorage: {
    getItem: key => key === 'sqlite_hub_data_tables_visible' ? 'false' : null,
    setItem: key => writes.push(key),
  } });
  const { parseHash } = await import(moduleUrl('router.js'));
  const { renderDataView, buildDataSidebarSignature } = await import(moduleUrl('views/data.js'));
  const render = () => renderDataView(store.getState()).main;
  const desktopSignature = buildDataSidebarSignature(store.getState());
  store.setDataBrowserCompact(true);
  assert.notEqual(buildDataSidebarSignature(store.getState()), desktopSignature);
  assert.doesNotMatch(render(), /data-data-sidebar|data-bind="data-search-query"/);
  assert.match(render(), /data-bind="data-page-size"/);
  assert.match(render(), /data-action="open-table-in-sql-editor"/);
  store.toggleDataFilter();
  await store.setDataSearchColumn('name');
  await store.setDataSearchQuery('Al');
  assert.match(render(), /data-bind="data-search-query"/);
  const count = requests.length;
  store.toggleDataFilter();
  assert.doesNotMatch(render(), /data-bind="data-search-query"/);
  assert.match(render(), /name contains Al/);
  assert.match(render(), /data-action="clear-data-filter"/);
  store.toggleDataTablesPanel();
  assert.match(render(), /data-data-workspace inert/);
  await store.selectDataTable('items');
  assert.doesNotMatch(render(), /data-data-sidebar|data-data-workspace inert/);
  assert.equal(requests.length, count);
  store.toggleDataFilter();
  store.toggleDataTablesPanel();
  await store.selectDataTable('other_items');
  assert.doesNotMatch(render(), /data-data-sidebar|data-bind="data-search-query"|name contains Al/);
  await store.setRoute(parseHash('#/sheets'));
  assert.doesNotMatch(render(), /data-data-sidebar|toggle-data-filter|data-dropdown-button|data-page-size/);
  store.toggleDataTablesPanel();
  assert.match(render(), /data-data-sidebar/);
  store.toggleDataTablesPanel();
  store.setDataBrowserCompact(false);
  assert.match(render(), /data-data-sidebar/);
  await store.setRoute(parseHash('#/browse'));
  assert.doesNotMatch(render(), /data-data-sidebar/);
  assert.match(render(), /data-bind="data-search-query"/);
  assert.ok(!writes.some(key => key.endsWith('tables_visible')));
});

test('Browse and Sheets persist table-panel visibility independently', async t => {
  const values = new Map([
    ['sqlite_hub_data_tables_visible', 'false'],
    ['sqlite_hub_data_sheets_tables_visible', 'true'],
  ]);
  const localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
  const { store } = await fixture(t, { localStorage });
  const { parseHash } = await import(moduleUrl('router.js'));

  assert.equal(store.getState().dataBrowser.mode, 'browse');
  assert.equal(store.getState().dataBrowser.tablesVisible, false);
  await store.setRoute(parseHash('#/sheets'));
  assert.equal(store.getState().dataBrowser.tablesVisible, true);
  store.toggleDataTablesPanel();
  assert.equal(store.getState().dataBrowser.tablesVisible, false);
  assert.equal(values.get('sqlite_hub_data_sheets_tables_visible'), 'false');
  assert.equal(values.get('sqlite_hub_data_tables_visible'), 'false');

  await store.setRoute(parseHash('#/browse'));
  assert.equal(store.getState().dataBrowser.tablesVisible, false);
  store.toggleDataTablesPanel();
  assert.equal(store.getState().dataBrowser.tablesVisible, true);
  assert.equal(values.get('sqlite_hub_data_tables_visible'), 'true');
  assert.equal(values.get('sqlite_hub_data_sheets_tables_visible'), 'false');

  await store.setRoute(parseHash('#/sheets'));
  assert.equal(store.getState().dataBrowser.tablesVisible, false);
});

test('Enter targets the active database and row with just the changed column and refreshes generated values without GETs', async t => {
  const { store, requests, db } = await fixture(t);
  store.setDataMode('sheets');
  const before = store.getState().dataBrowser;
  const count = requests.length;
  assert.equal(store.startDataCellEdit(0, 'name'), true);
  store.updateDataCellDraft('Changed');
  await key(store, 'Enter');
  assert.equal(requests.length, count + 1);
  assert.equal(requests.at(-1).method, 'PATCH');
  assert.equal(requests.at(-1).url, '/api/data/items/rows');
  assert.deepEqual(JSON.parse(requests.at(-1).body), { connectionId: 'test', identity: before.table.rows[0].__identity, values: { name: 'Changed' } });
  const after = store.getState().dataBrowser;
  assert.equal(after.table.rows[0].name, 'Changed');
  assert.equal(after.table.rows[0].derived, 'CHANGED');
  assert.equal(after.editingCell, null);
  assert.equal(after.savingCell, null);
  assert.equal(db.prepare('SELECT name FROM items WHERE id=1').get().name, 'Changed');
  for (const field of ['selectedTable', 'page', 'pageSize', 'searchQuery', 'searchColumn', 'sortColumn', 'sortDirection']) assert.deepEqual(after[field], before[field]);
  store.setDataMode('browse');
  store.selectDataRow(0);
  assert.equal(store.getState().dataBrowser.table.rows[0].name, 'Changed');
});

test('Escape cancels; Tab and Shift+Tab save and skip read-only cells across row boundaries', async t => {
  const { store, requests } = await fixture(t);
  store.setDataMode('sheets');
  store.startDataCellEdit(0, 'name');
  store.updateDataCellDraft('Discard');
  const count = requests.length;
  await key(store, 'Escape');
  assert.equal(requests.length, count);
  assert.equal(store.getState().dataBrowser.table.rows[0].name, 'Alpha');
  assert.equal(store.getState().dataBrowser.editingCell, null);
  store.startDataCellEdit(0, 'name');
  store.updateDataCellDraft('Saved');
  await key(store, 'Tab');
  assert.equal(store.getState().dataBrowser.editingCell.columnName, 'score');
  store.updateDataCellDraft('8');
  await key(store, 'Tab');
  assert.equal(store.getState().dataBrowser.editingCell.columnName, 'name');
  assert.equal(store.getState().dataBrowser.editingCell.rowIndex, 1);
  store.updateDataCellDraft('Second');
  await key(store, 'Tab', true);
  assert.equal(store.getState().dataBrowser.editingCell.columnName, 'score');
  assert.equal(store.getState().dataBrowser.editingCell.rowIndex, 0);
  assert.equal(store.getState().dataBrowser.table.rows[1].name, 'Second');
});

test('SQLite CHECK, UNIQUE and STRICT errors keep original state and show useful errors; cells can be retried', async t => {
  const { store } = await fixture(t);
  store.setDataMode('sheets');
  for (const [column, value, message] of [['score', '-1', /CHECK/], ['name', 'Beta', /UNIQUE/], ['score', 'invalid', /cannot store TEXT/]]) {
    const before = store.getState().dataBrowser.table.rows;
    store.startDataCellEdit(0, column);
    store.updateDataCellDraft(value);
    await key(store, 'Enter');
    assert.deepEqual(store.getState().dataBrowser.table.rows, before);
    assert.equal(store.getState().dataBrowser.savingCell, null);
    assert.equal(store.getState().dataBrowser.editingCell, null);
    assert.match(store.getState().toasts.at(-1).message, message);
    assert.equal(store.startDataCellEdit(0, column), true);
    store.cancelDataCellEdit();
  }
});

test('Sheets skips unchanged values and saves deliberately cleared text as an empty string', async t => {
  const { store, requests, db } = await fixture(t);
  store.setDataMode('sheets');
  store.startDataCellEdit(0, 'name');
  const count = requests.length;
  await key(store, 'Enter');
  assert.equal(requests.length, count);
  store.startDataCellEdit(0, 'name');
  store.updateDataCellDraft('Changed');
  store.updateDataCellDraft('Alpha');
  await key(store, 'Enter');
  assert.equal(requests.length, count);
  store.startDataCellEdit(0, 'name');
  store.updateDataCellDraft('');
  await key(store, 'Enter');
  assert.deepEqual(JSON.parse(requests.at(-1).body).values, { name: '' });
  assert.equal(db.prepare('SELECT name FROM items WHERE id=1').get().name, '');
  store.startDataCellEdit(0, 'name');
  await key(store, 'Enter');
  assert.equal(requests.length, count + 1);
});

test('Sheets navigation preserves untouched NULL text and STRICT integers without a write or error', async t => {
  const { store, requests, db } = await fixture(t);
  db.exec('ALTER TABLE items ADD COLUMN note TEXT');
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'items', mode: 'sheets' } });
  const count = requests.length;
  assert.equal(store.startDataCellEdit(1, 'score'), true);
  assert.equal(store.getState().dataBrowser.editingCell.value, '');
  await key(store, 'Tab');
  assert.equal(store.getState().dataBrowser.editingCell.columnName, 'note');
  await key(store, 'Tab', true);
  assert.equal(store.getState().dataBrowser.editingCell.columnName, 'score');
  await key(store, 'Enter');
  assert.equal(store.getState().dataBrowser.editingCell, null);
  assert.equal(store.startDataCellEdit(1, 'note'), true);
  store.updateDataCellDraft('');
  await key(store, 'Enter');
  assert.equal(requests.length, count);
  assert.equal(store.getState().toasts.length, 0);
  assert.deepEqual(db.prepare('SELECT score, note FROM items WHERE id=2').get(), { score: null, note: null });
});

test('Sheets saves intentionally cleared NULL text and starts the next cell untouched', async t => {
  const { store, requests, db } = await fixture(t);
  db.exec('ALTER TABLE items ADD COLUMN note TEXT');
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'items', mode: 'sheets' } });
  const count = requests.length;
  assert.equal(store.startDataCellEdit(1, 'note'), true);
  store.updateDataCellDraft('temporary');
  store.updateDataCellDraft('');
  await key(store, 'Tab', true);
  assert.deepEqual(JSON.parse(requests.at(-1).body).values, { note: '' });
  assert.equal(store.getState().dataBrowser.editingCell.columnName, 'score');
  await key(store, 'Enter');
  assert.equal(requests.length, count + 1);
  assert.deepEqual(db.prepare('SELECT note, score FROM items WHERE id=2').get(), { note: '', score: null });
});

test('Sheets only offers and writes explicit SQL NULL for editable nullable columns', async t => {
  const { store, requests, db } = await fixture(t);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  store.setDataMode('sheets');
  const count = requests.length;
  const action = /data-action="set-data-cell-null"/;
  assert.equal(await store.commitDataCellEdit(0, { setNull: true }), false);
  assert.equal(store.startDataCellEdit(0, 'name'), true);
  assert.doesNotMatch(renderDataView(store.getState()).main, action);
  assert.equal(await store.commitDataCellEdit(0, { setNull: true }), false);
  assert.equal(requests.length, count);
  store.cancelDataCellEdit();

  assert.equal(store.startDataCellEdit(0, 'score'), true);
  const state = store.getState();
  assert.match(renderDataView(state).main, action);
  state.connections.active.readOnly = true;
  assert.doesNotMatch(renderDataView(state).main, action);
  store.updateDataCellDraft('123');
  assert.equal(await store.commitDataCellEdit(0, { setNull: true }), true);
  assert.deepEqual(JSON.parse(requests.at(-1).body).values, { score: null });
  assert.equal(store.getState().dataBrowser.table.rows[0].score, null);
  assert.equal(db.prepare('SELECT score FROM items WHERE id=1').get().score, null);
  assert.equal(store.startDataCellEdit(0, 'score'), true);
  await store.commitDataCellEdit(0, { setNull: true });
  assert.equal(requests.length, count + 1);
});

test('Sheets retains a pending Set NULL when scrolling loads another batch', async t => {
  const { store, db, setGate } = await fixture(t);
  const insert = db.prepare('INSERT INTO items(name) VALUES(?)');
  for (let i = 0; i < 100; i++) insert.run(`More ${i}`);
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'items', mode: 'sheets' } });
  let release;
  setGate(new Promise(resolve => { release = resolve; }));
  assert.equal(store.startDataCellEdit(0, 'score'), true);
  const pending = store.commitDataCellEdit(0, { setNull: true });
  assert.equal(await store.loadMoreDataSheets(), true);
  release();
  assert.equal(await pending, true);
  const browser = store.getState().dataBrowser;
  assert.equal(browser.editingCell, null);
  assert.equal(browser.table.rows.length, 102);
  assert.equal(browser.table.rows[0].score, null);
});

test('pending saves block duplicate commits and stale responses cannot overwrite reloaded pages', async t => {
  const { store, requests, setGate } = await fixture(t);
  store.setDataMode('sheets');
  store.startDataCellEdit(0, 'name');
  store.updateDataCellDraft('Pending');
  let release;
  setGate(new Promise(resolve => { release = resolve; }));
  const pending = store.commitDataCellEdit();
  assert.ok(store.getState().dataBrowser.savingCell);
  assert.equal(await store.commitDataCellEdit(), false);
  assert.equal(store.startDataCellEdit(1, 'name'), false);
  assert.equal(requests.filter(request => request.method === 'PATCH').length, 1);
  await store.setRoute({ name: 'data', path: '/data/items', params: { tableName: 'items' } });
  const reloaded = store.getState().dataBrowser.table.rows;
  release();
  assert.equal(await pending, false);
  assert.deepEqual(store.getState().dataBrowser.table.rows, reloaded);
  assert.equal(store.getState().dataBrowser.savingCell, null);
  assert.equal(store.getState().dataBrowser.editingCell, null);
});


test('NOT NULL, foreign key and read-only database errors use the same recoverable save path', async t => {
  const { store, db } = await fixture(t);
  db.exec(`CREATE TABLE parents(id INTEGER PRIMARY KEY);
    ALTER TABLE items ADD COLUMN parent_id INTEGER REFERENCES parents(id);
    CREATE TRIGGER require_name AFTER UPDATE OF name ON items WHEN new.name = 'trigger null'
    BEGIN UPDATE items SET name = NULL WHERE id = new.id; END;`);
  db.pragma('foreign_keys = ON');
  await store.setRoute({ name: 'data', path: '/data/items', params: { tableName: 'items' } });
  store.setDataMode('sheets');
  for (const [column, value, message] of [['name', 'trigger null', /NOT NULL/], ['parent_id', '999', /FOREIGN KEY/], ['name', 'Read only', /readonly database/]]) {
    if (value === 'Read only') db.pragma('query_only = ON');
    const before = store.getState().dataBrowser.table.rows;
    store.startDataCellEdit(0, column);
    store.updateDataCellDraft(value);
    assert.equal(await store.commitDataCellEdit(), false);
    assert.deepEqual(store.getState().dataBrowser.table.rows, before);
    assert.match(store.getState().toasts.at(-1).message, message);
    assert.equal(store.getState().dataBrowser.savingCell, null);
    assert.equal(store.startDataCellEdit(0, column), true);
    store.cancelDataCellEdit();
  }
});

test('Tab edges stop on the current page, and a mode change during saving keeps the returned row', async t => {
  const { store, setGate } = await fixture(t);
  store.setDataMode('sheets');
  store.startDataCellEdit(0, 'name');
  await key(store, 'Tab', true);
  assert.equal(store.getState().dataBrowser.editingCell, null);
  store.startDataCellEdit(1, 'score');
  store.updateDataCellDraft('10');
  await key(store, 'Tab');
  assert.equal(store.getState().dataBrowser.editingCell, null);
  store.startDataCellEdit(0, 'name');
  store.updateDataCellDraft('Mode changed');
  let release;
  setGate(new Promise(resolve => { release = resolve; }));
  const pending = store.commitDataCellEdit(1);
  store.setDataMode('browse');
  release();
  await pending;
  assert.equal(store.getState().dataBrowser.mode, 'browse');
  assert.equal(store.getState().dataBrowser.editingCell, null);
  assert.equal(store.getState().dataBrowser.table.rows[0].name, 'Mode changed');
});

test('cell-only patches leave unchanged cells and the scroll container mounted', async () => {
  const { patchDataGridCells } = await import(moduleUrl('components/editableDataCell.js'));
  const changed = { outerHTML: '<td>new</td>' };
  const same = { outerHTML: '<td>same</td>' };
  const replaced = [];
  const cells = [
    { outerHTML: '<td>old</td>', replaceWith: node => replaced.push(node) },
    { outerHTML: same.outerHTML, replaceWith: () => assert.fail('unchanged cell was replaced') },
  ];
  const current = { innerHTML: '<header>Sheets</header><tbody><tr><td>old</td><td>same</td></tr></tbody>', querySelectorAll: () => cells, scrollTop: 700, scrollLeft: 200 };
  const next = { innerHTML: '<header>Sheets</header><tbody><tr><td>new</td><td>same</td></tr></tbody>', querySelectorAll: () => [changed, same] };
  assert.equal(patchDataGridCells(current, next), true);
  assert.deepEqual(replaced, [changed]);
  assert.equal(current.scrollTop, 700);
  assert.equal(current.scrollLeft, 200);
  assert.equal(patchDataGridCells(current, { ...next, innerHTML: next.innerHTML.replace('Sheets', 'Browse') }), false);
});


test('a direct Sheets URL opens Sheets and browser history reloads each mode-specific range', async t => {
  const { store, requests } = await fixture(t);
  const { parseHash } = await import(moduleUrl('router.js'));
  await store.setRoute({ name: 'connections', path: '/connections', params: {} });
  await store.setRoute(parseHash('#/sheets'));
  assert.equal(store.getState().dataBrowser.mode, 'sheets');
  assert.equal(store.startDataCellEdit(0, 'name'), true);
  const count = requests.length;
  await store.setRoute(parseHash('#/browse'));
  assert.equal(store.getState().dataBrowser.mode, 'browse');
  assert.equal(store.getState().dataBrowser.editingCell, null);
  await store.setRoute(parseHash('#/sheets'));
  assert.equal(store.getState().dataBrowser.mode, 'sheets');
  assert.equal(requests.length, count + 2);
});

test('Sheets still renders a complete 100-row table without virtualization', async t => {
  const { store, db } = await fixture(t);
  const insert = db.prepare('INSERT INTO items(name) VALUES(?)');
  for (let i = 0; i < 98; i++) insert.run(`Small ${i}`);
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'items', mode: 'sheets' } });
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const html = renderDataView(store.getState()).main;
  assert.doesNotMatch(html, /data-virtual-sheets/);
  assert.match(html, /data-sheet-row-number[^>]*>\s*100\s*</);
  assert.match(html, /data-sheet-cell data-row-index="99" data-column-name="name"/);
});

test('Sheets fetches 100-row batches but only renders the initial window without pagination', async t => {
  const { store, db, requests } = await fixture(t);
  const insert = db.prepare('INSERT INTO items(name,score) VALUES(?,?)');
  for (let i = 0; i < 203; i++) insert.run(`Infinite ${i}`, i);
  const { parseHash } = await import(moduleUrl('router.js'));
  const { renderDataView } = await import(moduleUrl('views/data.js'));

  await store.setRoute(parseHash('#/sheets'));
  let state = store.getState();
  assert.equal(state.dataBrowser.table.rows.length, 100);
  assert.equal(state.dataBrowser.sheetsHasMore, true);
  assert.match(requests.at(-1).url, /limit=100/);
  assert.match(requests.at(-1).url, /offset=0/);
  let html = renderDataView(state).main;
  assert.match(html, /data-sheets-infinite-scroll/);
  assert.match(html, /data-virtual-sheets/);
  assert.match(html, /aria-rowcount="206"/);
  assert.match(html, /data-sheet-row-number[^>]*>\s*1\s*</);
  const cells = html.match(/<td[^>]*data-sheet-cell[^>]*data-column-name="name"/g) ?? [];
  assert.ok(cells.length > 0 && cells.length < 100);
  assert.doesNotMatch(html, /data-action="set-data-page"/);
  assert.doesNotMatch(html, /data-action="set-data-page-size"/);

  assert.equal(await store.loadMoreDataSheets(), true);
  state = store.getState();
  assert.equal(state.dataBrowser.table.rows.length, 200);
  assert.equal(state.dataBrowser.sheetsHasMore, true);
  assert.match(requests.at(-1).url, /offset=100/);
  html = renderDataView(state).main;
  assert.equal(state.dataBrowser.table.rows[199].id, 200);
  assert.match(html, /aria-rowcount="206"/);
  assert.doesNotMatch(html, /data-sheet-row-number[^>]*>\s*200\s*</);

  assert.equal(await store.loadMoreDataSheets(), true);
  state = store.getState();
  assert.equal(state.dataBrowser.table.rows.length, 205);
  assert.equal(state.dataBrowser.sheetsHasMore, false);
  assert.match(requests.at(-1).url, /offset=200/);
  const count = requests.length;
  assert.equal(await store.loadMoreDataSheets(), false);
  assert.equal(requests.length, count);
});

async function largeSheet(t, { filtered = false } = {}) {
  const context = await fixture(t);
  const { db, store } = context;
  db.exec(`WITH RECURSIVE seq(id) AS (SELECT 3 UNION ALL SELECT id + 1 FROM seq WHERE id < 1007)
    INSERT INTO items(id, name, score, payload)
    SELECT id, CASE WHEN id % 5 = 0 THEN 'Other ' ELSE 'Match ' END || id, id, x'01' FROM seq`);
  if (filtered) {
    await store.setDataSearchColumn('name');
    await store.setDataSearchQuery('Match');
    await store.sortDataTableByColumn('id');
    await store.sortDataTableByColumn('id');
  }
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'items', mode: 'sheets' } });
  return { ...context, browser: () => store.getState().dataBrowser };
}

test('Sheets evicts old pages, fetches backwards and jumps from the last partial batch to the first', async t => {
  const { store, browser, requests } = await largeSheet(t);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  async function load(index, expectedOffset) {
    const before = requests.length;
    assert.equal(await store.loadMoreDataSheets(index), true);
    assert.equal(requests.length, before + 1);
    const params = new URL(requests.at(-1).url, 'http://test').searchParams;
    assert.equal(params.get('limit'), '100');
    assert.equal(params.get('offset'), String(expectedOffset));
    const { rows, offset, rowCount } = browser().table;
    assert.equal(rowCount, 1007);
    assert.ok(rows.length <= 500);
    assert.deepEqual(rows.map(row => row.id), Array.from({ length: rows.length }, (_, i) => offset + i + 1));
    assert.equal(rows[expectedOffset - offset].id, expectedOffset + 1);
  }
  for (let offset = 100; offset <= 600; offset += 100) await load(undefined, offset);
  const first = browser().table.offset;
  assert.ok(first > 0);
  await load(first - 1, first - 100);
  await load(1006, 1000);
  assert.equal(browser().sheetsHasMore, false);
  assert.equal(browser().table.rows.at(-1).id, 1007);
  const html = renderDataView(store.getState()).main;
  assert.match(html, /aria-rowcount="1008"/);
  assert.match(html, /data-sheet-row-number[^>]*>\s*1,?001\s*</);
  assert.match(html, /data-sheet-cell data-row-index="1000" data-column-name="name"/);
  await load(0, 0);
  assert.equal(browser().sheetsHasMore, true);
  assert.equal(browser().table.offset, 0);
});

test('Sheets preserves the filter and descending sort on jumps and edits by absolute index', async t => {
  const { store, browser, db, requests } = await largeSheet(t, { filtered: true });
  const ids = db.prepare("SELECT id FROM items WHERE name LIKE '%Match%' ORDER BY id DESC").pluck().all();
  for (const index of [725, 125]) {
    assert.equal(await store.loadMoreDataSheets(index), true);
    const params = new URL(requests.at(-1).url, 'http://test').searchParams;
    assert.equal(params.get('filterColumn'), 'name');
    assert.equal(params.get('filterValue'), 'Match');
    assert.equal(params.get('sortColumn'), 'id');
    assert.equal(params.get('sortDirection'), 'desc');
    const { rows, offset, rowCount } = browser().table;
    assert.equal(rowCount, ids.length);
    assert.deepEqual(rows.map(row => row.id), ids.slice(offset, offset + rows.length));
    assert.equal(rows[index - offset].id, ids[index]);
  }
  assert.equal(store.startDataCellEdit(125, 'name'), true);
  assert.equal(browser().editingCell.rowIndex, 125);
  assert.equal(browser().editingCell.identity.values.id, ids[125]);
  store.updateDataCellDraft('Match edited');
  assert.equal(await store.commitDataCellEdit(1), true);
  const { table, editingCell } = browser();
  assert.equal(table.rows[125 - table.offset].name, 'Match edited');
  assert.equal(editingCell.columnName, 'score');
  assert.equal(editingCell.rowIndex, 125);
  assert.equal(editingCell.identity.values.id, ids[125]);
});

test('Sheets retains an evicted draft and an in-flight save without changing the new window', async t => {
  const { store, browser, db, setGate } = await largeSheet(t);
  assert.equal(store.startDataCellEdit(0, 'name'), true);
  store.updateDataCellDraft('Offscreen');
  assert.equal(await store.loadMoreDataSheets(725), true);
  assert.ok(browser().table.offset > 0);
  assert.equal(store.startDataCellEdit(725, 'name'), false);
  assert.equal(browser().editingCell.value, 'Offscreen');
  assert.equal(browser().editingCell.identity.values.id, 1);
  const visible = browser().table.rows;
  assert.equal(await store.commitDataCellEdit(), true);
  assert.deepEqual(browser().table.rows, visible);
  assert.equal(db.prepare('SELECT name FROM items WHERE id = 1').pluck().get(), 'Offscreen');

  assert.equal(store.startDataCellEdit(725, 'score'), true);
  const gate = Promise.withResolvers();
  setGate(gate.promise);
  const saving = store.commitDataCellEdit(0, { setNull: true });
  assert.equal(browser().savingCell.rowIndex, 725);
  assert.equal(await store.loadMoreDataSheets(0), true);
  assert.equal(browser().table.rows[0].name, 'Offscreen');
  const firstPage = browser().table.rows;
  gate.resolve();
  assert.equal(await saving, true);
  assert.equal(browser().editingCell, null);
  assert.equal(browser().savingCell, null);
  assert.deepEqual(browser().table.rows, firstPage);
  assert.equal(await store.loadMoreDataSheets(725), true);
  const { table } = browser();
  assert.equal(table.rows[725 - table.offset].score, null);
});

test('Sheets Tab and Shift+Tab can cross uncached page boundaries', async t => {
  const { store, browser } = await largeSheet(t);
  assert.equal(store.startDataCellEdit(99, 'score'), true);
  await key(store, 'Tab');
  assert.equal(browser().editingCell.rowIndex, 100);
  assert.equal(browser().editingCell.columnName, 'name');
  store.cancelDataCellEdit();
  await store.loadMoreDataSheets(700);
  assert.equal(store.startDataCellEdit(700, 'name'), true);
  await key(store, 'Tab', true);
  assert.equal(browser().editingCell.rowIndex, 699);
  assert.equal(browser().editingCell.columnName, 'score');
  assert.equal(browser().editingCell.identity.values.id, 700);
});

test('Sheets cancels an older read before inserting on the last page', async t => {
  const { db, store } = await fixture(t);
  db.exec(`WITH RECURSIVE seq(id) AS (SELECT 2 UNION ALL SELECT id + 1 FROM seq WHERE id < 307)
    INSERT INTO other_items(id, label) SELECT id, 'Item ' || id FROM seq`);
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'other_items', mode: 'sheets' } });
  await store.loadMoreDataSheets(306);
  const gate = Promise.withResolvers();
  const fetch = global.fetch;
  global.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (url.startsWith('/api/data/other_items?')) await gate.promise;
    return response;
  };
  let errors = 0;
  const pending = store.loadMoreDataSheets(299, { onError: () => { errors++; } });
  // Only delay the pre-insert read. The new contents must load before it resolves.
  global.fetch = fetch;
  assert.equal(await store.insertDataSheetRow(), true);
  gate.resolve();
  assert.equal(await pending, false);
  assert.equal(errors, 0);
  const { table, sheetsLoadingMore } = store.getState().dataBrowser;
  assert.equal(sheetsLoadingMore, false);
  assert.equal(table.offset, 300);
  assert.equal(table.rowCount, 308);
  assert.equal(table.rows.at(-1).id, 308);
});

test('Sheet viewport bounds the DOM and scroll extent for large row counts', async () => {
  const { sheetViewport } = await import(moduleUrl('components/virtualSheets.js'));
  for (const count of [101, 5000, 250000, 1000000]) {
    const start = sheetViewport(count, 0, 600);
    const max = start.offset(count) - 600;
    assert.ok(max < 16000000);
    assert.equal(start.first, 0);
    assert.equal(sheetViewport(count, max, 600).end, count);
    for (const fraction of [0, 0.1, 0.5, 0.9, 1]) {
      const top = max * fraction;
      const view = sheetViewport(count, top, 600);
      assert.ok(view.end - view.first <= 32);
      assert.ok(view.offset(view.first) <= top);
      assert.ok(view.offset(view.end) >= top + 600);
      assert.equal(view.offset(view.anchor + 1) - view.offset(view.anchor), 40);
    }
  }
});

test('Sheets shares a pending batch and ignores its late response after switching tables', async t => {
  const { store, browser, requests } = await largeSheet(t);
  const gate = Promise.withResolvers();
  const fetch = global.fetch;
  global.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (url.startsWith('/api/data/items?')) await gate.promise;
    return response;
  };
  const before = requests.length;
  const pending = store.loadMoreDataSheets(725);
  const samePage = store.loadMoreDataSheets(726);
  assert.equal(requests.length, before + 1);
  assert.equal(browser().sheetsLoadingMore, true);
  assert.equal(await store.selectDataTable('other_items'), true);
  const switched = browser().table;
  gate.resolve();
  assert.deepEqual(await Promise.all([pending, samePage]), [false, false]);
  assert.deepEqual(browser().table, switched);
  assert.equal(browser().table.name, 'other_items');
  assert.equal(browser().sheetsLoadingMore, false);
});

test('table selection keeps the route, refresh and mode changes on the same table', async t => {
  const { store, requests } = await fixture(t);
  const { parseHash } = await import(moduleUrl('router.js'));
  await store.setRoute(parseHash('#/sheets'));
  assert.equal(store.getState().route.path, '/sheets/items?connection=test');
  const before = requests.length;
  assert.equal(await store.selectDataTable('other_items'), true);
  const state = store.getState();
  assert.equal(requests.length, before + 1);
  assert.equal(state.route.path, '/sheets/other_items?connection=test');
  assert.equal(state.dataBrowser.mode, 'sheets');
  assert.equal(state.dataBrowser.selectedTable, 'other_items');
  assert.equal(state.dataBrowser.table.name, 'other_items');
  await store.refreshCurrentRoute();
  assert.equal(store.getState().dataBrowser.table.name, 'other_items');
  await store.setRoute(parseHash('#/browse'));
  assert.equal(store.getState().route.path, '/browse/other_items?connection=test');
});

test('a mismatch blocks same-name mode changes and refreshes, even if the linked database is unavailable', async t => {
  const { store, requests } = await fixture(t);
  const { parseHash } = await import(moduleUrl('router.js'));
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  store.selectDataRow(0);
  const before = requests.length;
  await store.setRoute(parseHash('#/sheets/items?connection=other'));
  await store.refreshCurrentRoute();
  assert.equal(requests.length, before);
  const state = store.getState();
  assert.equal(state.connections.active.id, 'test');
  assert.equal(state.dataBrowser.table, null);
  assert.equal(state.dataBrowser.selectedRowIndex, null);
  assert.deepEqual(state.dataBrowser.tables, []);
  const unavailable = renderDataView(state);
  assert.match(unavailable.main, /Database unavailable/);
  assert.doesNotMatch(unavailable.main, /switch-data-connection|Alpha|data-sheet-grid/);
  assert.equal(unavailable.panel, '');
  state.connections.active = null;
  state.connections.recent = [{ id: 'other', label: '<Other>', path: '/local/private.db' }];
  const available = renderDataView(state).main;
  assert.match(available, /switch-data-connection/);
  assert.match(available, /&lt;Other&gt;/);
  assert.doesNotMatch(available, /<Other>/);
  await store.setRoute(parseHash('#/browse/items?connection=test'));
  assert.equal(store.getState().dataBrowser.table.name, 'items');
});

test('a late table list cannot overwrite Discover or bind old tables to a new database', async t => {
  const { store, requests } = await fixture(t);
  const { parseHash } = await import(moduleUrl('router.js'));
  const fetchFixture = global.fetch;
  let gate = Promise.withResolvers();
  const respond = data => Response.json({ success: true, data });
  global.fetch = async (url, options) => {
    if (url === '/api/data') await gate.promise;
    if (url === '/api/connections/select-active' || url === '/api/connections/active') {
      return respond({ id: 'other' });
    }
    return fetchFixture(url, options);
  };
  await store.setRoute(parseHash('#/discovery'));
  const before = requests.length;
  const loading = store.setRoute(parseHash('#/browse'));
  await store.setRoute(parseHash('#/discovery'));
  gate.resolve();
  await loading;
  assert.equal(store.getState().route.name, 'discovery');
  assert.deepEqual(requests.slice(before).map(r => r.url), ['/api/data']);

  gate = Promise.withResolvers();
  const pending = store.setRoute(parseHash('#/browse'));
  await store.selectConnection('other');
  gate.resolve();
  await pending;
  const state = store.getState();
  assert.equal(state.connections.active.id, 'other');
  assert.equal(state.route.path, '/browse');
  assert.equal(state.dataBrowser.table, null);
});

test('a missing linked table never opens a row in another table and can be replaced manually', async t => {
  const { store, requests } = await fixture(t);
  const { parseHash } = await import(moduleUrl('router.js'));
  const before = requests.length;
  await store.setRoute(parseHash('#/data/removed#1'));
  assert.deepEqual(requests.slice(before).map(r => r.url), ['/api/data']);
  const browser = store.getState().dataBrowser;
  assert.equal(browser.selectedTable, null);
  assert.equal(browser.table, null);
  assert.equal(browser.pendingOpenRow, null);
  assert.equal(browser.error.code, 'TABLE_NOT_FOUND');
  assert.equal(browser.tablesVisible, true);
  assert.equal(await store.selectDataTable('items'), true);
  assert.equal(store.getState().dataBrowser.error, null);
  assert.equal(store.getState().dataBrowser.selectedRowIndex, null);
  assert.equal(store.getState().route.path, '/browse/items?connection=test');
  await store.setRoute(parseHash('#/data/items#1'));
  assert.equal(store.getState().dataBrowser.selectedRowIndex, 0);
  assert.equal(store.getState().route.params.rowPrimaryKey, null);
});

function sheetLayoutStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}

test('Sheets sizes headers and sampled values once per opening and persists only manual widths', async t => {
  const localStorage = sheetLayoutStorage();
  const layoutKey = 'sqlite_hub_data_sheet_layout:test:companies';
  const { store, db, requests } = await fixture(t, { localStorage });
  const { parseHash } = await import(moduleUrl('router.js'));
  db.exec(`CREATE TABLE companies (name TEXT, ticker TEXT, is_public INTEGER, company_registration_number TEXT);
    WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM seq WHERE id < 350)
    INSERT INTO companies SELECT
      CASE WHEN id = 3 THEN 'Northwest International Research Institute' ELSE 'Labs' END,
      CASE WHEN id >= 90 THEN 'Late outlier outside the initial sample' ELSE 'LAB' END,
      id % 2, 'A' FROM seq`);
  const widths = () => store.getState().dataBrowser.sheetColumnWidths;
  await store.setRoute(parseHash('#/sheets/companies'));
  const initial = widths();
  assert.ok(initial.name > 192);
  assert.ok(initial.is_public < 192);
  assert.ok(initial.ticker < 192);
  assert.ok(initial.company_registration_number > initial.is_public);
  assert.equal(requests.filter(request => request.url.startsWith('/api/data/companies?')).length, 1);
  assert.equal(localStorage.getItem(layoutKey), null);

  assert.equal(store.setDataSheetColumnWidth('is_public', 167), 167);
  assert.deepEqual(JSON.parse(localStorage.getItem(layoutKey)).widths, { is_public: 167 });
  assert.equal(await store.loadMoreDataSheets(320), true);
  assert.equal(store.getState().dataBrowser.table.offset, 300);
  assert.deepEqual(widths(), { ...initial, is_public: 167 });

  await store.selectDataTable('items');
  db.exec("UPDATE companies SET ticker = 'New value in the opening sample' WHERE rowid = 1");
  await store.selectDataTable('companies');
  assert.equal(widths().is_public, 167);
  assert.ok(widths().ticker > initial.ticker);
});

test('Sheets persists bounded column widths and applies column settings operations', async t => {
  const localStorage = sheetLayoutStorage();
  const layoutKey = 'sqlite_hub_data_sheet_layout:test:items';
  localStorage.setItem(layoutKey, JSON.stringify({ order: ['id', 'name'], widths: { id: 192, payload: 253 } }));
  const { store, db } = await fixture(t, { localStorage });
  const { parseHash } = await import(moduleUrl('router.js'));
  const { renderDataView } = await import(moduleUrl('views/data.js'));

  await store.setRoute(parseHash('#/sheets'));
  assert.equal(store.getState().dataBrowser.sheetColumnWidths.id, 192);
  assert.equal(store.getState().dataBrowser.sheetColumnWidths.payload, 253);
  assert.equal(store.setDataSheetColumnWidth('name', 20), 96);
  assert.equal(store.setDataSheetColumnWidth('score', 900), 480);
  let html = renderDataView(store.getState()).main;
  assert.match(html, /data-data-sheet-col="name"[^>]*width:96px/);
  assert.match(html, /data-data-sheet-col="score"[^>]*width:480px/);

  assert.equal(await store.insertDataSheetColumn('name', 'left'), true);
  let columns = store.getState().dataBrowser.table.columns;
  assert.ok(columns.indexOf('column_1') < columns.indexOf('name'));
  assert.ok(db.prepare('PRAGMA table_info(items)').all().some(column => column.name === 'column_1'));

  assert.equal(store.setDataSheetColumnWidth('column_1', 231), 231);
  store.openRenameDataSheetColumnModal('column_1');
  assert.equal(await store.submitRenameDataSheetColumn('notes'), true);
  columns = store.getState().dataBrowser.table.columns;
  assert.ok(columns.includes('notes'));
  assert.ok(!columns.includes('column_1'));
  assert.equal(store.getState().dataBrowser.sheetColumnWidths.notes, 231);

  store.openDeleteDataSheetColumnModal('notes');
  assert.equal(await store.submitDeleteDataSheetColumn(), true);
  assert.ok(!store.getState().dataBrowser.table.columns.includes('notes'));
  assert.ok(!db.prepare('PRAGMA table_info(items)').all().some(column => column.name === 'notes'));
  assert.deepEqual(JSON.parse(localStorage.getItem(layoutKey)).widths, { id: 192, payload: 253, name: 96, score: 480 });
});

async function assertSheetDeleteBlocked({ store, requests }, column) {
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const header = sheetHeader(renderDataView(store.getState()).main, column);
  assert.match(header, /<button\b(?=[^>]*data-action="open-delete-data-sheet-column-modal")[^>]*\sdisabled\b/);
  const count = requests.length;
  store.openDeleteDataSheetColumnModal(column);
  assert.equal(store.getState().modal, null);
  assert.equal(await store.submitDeleteDataSheetColumn(), false);
  assert.equal(requests.length, count);
  return header;
}

test('Sheets protects each key column and names incoming references in declared key order', async t => {
  const context = await fixture(t);
  const { db, store } = context;
  db.exec(`CREATE TABLE parents (label TEXT, code TEXT, sku TEXT, PRIMARY KEY (code, label));
    CREATE UNIQUE INDEX sku_idx ON parents(sku);
    CREATE TABLE children (first_key TEXT, second_key TEXT,
      FOREIGN KEY (first_key, second_key) REFERENCES parents);
    CREATE TABLE "other<&>" (product TEXT REFERENCES PARENTS(SKU));`);
  await store.setRoute({ name: 'data', path: '/sheets/parents', params: { mode: 'sheets', tableName: 'parents' } });
  const code = await assertSheetDeleteBlocked(context, 'code');
  const label = await assertSheetDeleteBlocked(context, 'label');
  assert.match(code, /primary[- ]key/i);
  assert.match(code, /children\.first_key/);
  assert.doesNotMatch(code, /second_key/);
  assert.match(label, /children\.second_key/);
  assert.doesNotMatch(label, /first_key/);
  const sku = await assertSheetDeleteBlocked(context, 'sku');
  assert.match(sku, /other&lt;&amp;&gt;/);
  assert.match(sku, /product/);
  assert.doesNotMatch(sku, /other<&>/);
  assert.throws(() => context.service.deleteTableColumn('parents', 'code'), /primary key/i);
  assert.throws(() => context.service.deleteTableColumn('parents', 'sku'), /foreign key/i);
  assert.deepEqual(db.pragma('table_info(parents)').map(column => column.name), ['label', 'code', 'sku']);
});

test('Sheets blocks deletion of the primary key and last visible column before any write', async t => {
  const context = await fixture(t);
  const { db, store, service } = context;
  db.exec('CREATE TABLE labels (name TEXT)');
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  await assertSheetDeleteBlocked(context, 'id');
  await store.setRoute({ name: 'data', path: '/sheets/labels', params: { mode: 'sheets', tableName: 'labels' } });
  await assertSheetDeleteBlocked(context, 'name');
  assert.throws(() => service.deleteTableColumn('labels', 'name'), /at least one column/i);
});

test('Sheets refuses column deletion on read-only connections', async t => {
  const context = await fixture(t, { readOnly: true });
  await context.store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  await assertSheetDeleteBlocked(context, 'score');
});

test('Sheets rechecks references at deletion time if the schema changed while confirming', async t => {
  const { db, store } = await fixture(t);
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  store.openDeleteDataSheetColumnModal('score');
  db.exec('CREATE UNIQUE INDEX score_key ON items(score); CREATE TABLE ratings (value INTEGER REFERENCES items(score))');
  assert.equal(await store.submitDeleteDataSheetColumn(), false);
  assert.match(store.getState().modal.error.message, /foreign key/i);
  assert.equal(db.prepare('SELECT score FROM items WHERE id = 1').pluck().get(), 5);
});

test('Sheets can drop a generated column even though its cells cannot be edited', async t => {
  const { store, db } = await fixture(t);
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  assert.equal(store.startDataCellEdit(0, 'derived'), false);
  store.openDeleteDataSheetColumnModal('derived');
  assert.equal(await store.submitDeleteDataSheetColumn(), true);
  assert.deepEqual(db.pragma('table_xinfo(items)').map(column => column.name), ['id', 'name', 'score', 'payload']);
  assert.deepEqual(db.prepare('SELECT name FROM items ORDER BY id').pluck().all(), ['Alpha', 'Beta']);
});

test('Sheets rejects invalid column renames before contacting the server', async t => {
  const { store, requests } = await fixture(t);
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  store.openRenameDataSheetColumnModal('name');
  const count = requests.length;
  for (const candidate of ['', '   ', 'name', ' name ', 'score', ' ScOrE ', 'a\0b', '__identity', '__rowid__']) {
    assert.equal(await store.submitRenameDataSheetColumn(candidate), false, JSON.stringify(candidate));
    assert.equal(store.getState().modal.columnName, 'name');
    assert.equal(requests.length, count);
  }
});

test('Sheets protects rowid aliases while allowing the same names in WITHOUT ROWID tables', async t => {
  const { store, db, requests } = await fixture(t);
  db.exec('CREATE TABLE labels (label TEXT); CREATE TABLE codes (code TEXT PRIMARY KEY, label TEXT) WITHOUT ROWID');
  await store.setRoute({ name: 'data', path: '/sheets/labels', params: { mode: 'sheets', tableName: 'labels' } });
  store.openRenameDataSheetColumnModal('label');
  const count = requests.length;
  for (const candidate of ['RowID', '_rowid_', 'OID']) {
    assert.equal(await store.submitRenameDataSheetColumn(candidate), false);
    assert.match(store.getState().modal.nameError, /identify rows/);
  }
  assert.equal(requests.length, count);
  store.closeModal();
  await store.setRoute({ name: 'data', path: '/sheets/codes', params: { mode: 'sheets', tableName: 'codes' } });
  store.openRenameDataSheetColumnModal('label');
  assert.equal(await store.submitRenameDataSheetColumn('RowID'), true);
});

test('Sheets cannot open or submit a column rename on a read-only connection', async t => {
  const { store, requests } = await fixture(t, { readOnly: true });
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  const count = requests.length;
  store.openRenameDataSheetColumnModal('name');
  assert.equal(store.getState().modal, null);
  assert.equal(await store.submitRenameDataSheetColumn('title'), false);
  assert.equal(requests.length, count);
});

test('Sheets keeps the layout, filter and sort when renaming a column with spaces and quotes', async t => {
  const localStorage = sheetLayoutStorage();
  const layoutKey = 'sqlite_hub_data_sheet_layout:test:items';
  localStorage.setItem(layoutKey, JSON.stringify({ order: ['name', 'id'], widths: { name: 234 } }));
  const { store } = await fixture(t, { localStorage });
  await store.setDataSearchColumn('name');
  await store.setDataSearchQuery('Alpha');
  await store.sortDataTableByColumn('name');
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  const [, ...remaining] = store.getState().dataBrowser.table.columns;
  const quoted = 'Display "Name"';
  for (const [from, to] of [['name', quoted], [quoted, 'name']]) {
    store.openRenameDataSheetColumnModal(from);
    assert.equal(await store.submitRenameDataSheetColumn(to), true);
    const { table, sheetColumnWidths } = store.getState().dataBrowser;
    assert.deepEqual(table.columns, [to, ...remaining]);
    assert.deepEqual(JSON.parse(localStorage.getItem(layoutKey)).widths, { [to]: 234 });
    assert.equal(sheetColumnWidths[to], 234);
    assert.equal(table.filter.column, to);
    assert.equal(table.sort.column, to);
    assert.deepEqual(table.rows.map(row => row[to]), ['Alpha']);
  }
});

function sheetHeaderAction(html, action) {
  const headers = html.match(/<header\b[^>]*>[\s\S]*?<\/header>/g) ?? [];
  const buttons = headers.join('').match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
  return buttons.find(button => button.includes(`data-action="${action}"`));
}

test('Sheets adds from both headers and refreshes the same full cache in SQLite order', async t => {
  const { db, store, requests } = await fixture(t);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  db.exec(`WITH RECURSIVE seq(id) AS (SELECT 2 UNION ALL SELECT id + 1 FROM seq WHERE id < 1403)
    INSERT INTO other_items(id, label) SELECT id, 'Item ' || id FROM seq`);
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'other_items', mode: 'sheets' } });
  await store.sortDataTableByColumn('id');
  await store.sortDataTableByColumn('id');
  for (const index of [300, 400, 500, 600, 700]) assert.equal(await store.loadMoreDataSheets(index), true);
  const before = store.getState().dataBrowser;
  assert.equal(before.table.offset, 300);
  assert.equal(before.table.rows.length, 500);
  assert.equal(before.sheetsHasMore, true);

  function checkHeaders(inserted) {
    for (const compact of [false, true]) {
      store.setDataBrowserCompact(compact);
      const { main } = renderDataView(store.getState());
      const add = sheetHeaderAction(main, 'insert-data-sheet-row');
      assert.match(add, /Add row/i);
      assert.doesNotMatch(add, /\sdisabled[\s=>]/);
      const show = sheetHeaderAction(main, 'show-new-sheet-row');
      if (inserted) {
        assert.match(show, /Show new row/i);
        assert.doesNotMatch(show, /\sdisabled[\s=>]/);
      } else assert.equal(show, undefined);
    }
  }
  checkHeaders(false);
  const count = requests.length;
  assert.equal(await store.insertDataSheetRow(), true);
  const { table, sheetsHasMore } = store.getState().dataBrowser;
  assert.equal(table.offset, before.table.offset);
  assert.equal(table.rowCount, 1404);
  assert.equal(table.totalRowCount, 1404);
  assert.equal(sheetsHasMore, true);
  assert.notEqual(table.rows[0].id, before.table.rows[0].id);
  const expected = db.prepare('SELECT id FROM other_items ORDER BY id DESC LIMIT 500 OFFSET 300').pluck().all();
  assert.deepEqual(table.rows.map(row => row.id), expected);
  const writes = requests.slice(count).filter(request => request.method === 'POST');
  assert.deepEqual(writes.map(request => request.url), ['/api/data/other_items/rows']);
  assert.equal(JSON.parse(writes[0].body).connectionId, 'test');
  for (const { url } of requests.slice(count).filter(request => request.url.startsWith('/api/data/other_items?'))) {
    assert.equal(new URL(url, 'http://test').searchParams.get('connectionId'), 'test');
  }
  checkHeaders(true);
});

test('Show new row opens the latest inserted identity without clearing the filter or replacing a draft', async t => {
  const { store, db, requests } = await fixture(t);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const { escapeHtml } = await import(moduleUrl('utils/format.js'));
  await store.selectDataTable('other_items');
  await store.setDataSearchColumn('label');
  await store.setDataSearchQuery('Other');
  await store.setRoute({ name: 'data', path: '/sheets', params: { mode: 'sheets' } });
  assert.equal(await store.insertDataSheetRow(), true);
  assert.equal(await store.insertDataSheetRow(), true);
  db.exec("UPDATE other_items SET label = 'Fresh <value>' WHERE id = 3");

  assert.equal(store.startDataCellEdit(0, 'label'), true);
  store.updateDataCellDraft('Still editing');
  const count = requests.length;
  assert.equal(await store.showNewSheetRow(), false);
  assert.equal(await store.insertDataSheetRow(), false);
  assert.equal(requests.length, count);
  assert.equal(store.getState().dataBrowser.editingCell.value, 'Still editing');
  store.cancelDataCellEdit();

  assert.equal(await store.showNewSheetRow(), true);
  const state = store.getState();
  const { table, mode, selectedRowIndex, selectedRow } = state.dataBrowser;
  assert.equal(mode, 'sheets');
  assert.equal(selectedRowIndex, null);
  assert.equal(selectedRow.id, 3);
  assert.equal(selectedRow.label, 'Fresh <value>');
  assert.equal(table.filter.value, 'Other');
  assert.deepEqual(table.rows.map(row => row.id), [1]);
  const targeted = requests.slice(count).filter(request => request.url === '/api/data/other_items/row');
  assert.equal(targeted.length, 1);
  assert.equal(targeted[0].method, 'POST');
  assert.deepEqual(JSON.parse(targeted[0].body), { connectionId: 'test', identity: selectedRow.__identity });
  const { main, panel } = renderDataView(state);
  assert.match(sheetHeaderAction(main, 'show-new-sheet-row'), /aria-expanded="true"/);
  assert.match(panel, /data-form="save-data-row"/);
  assert.match(panel, /name="rowIdentity"/);
  assert.ok(panel.includes(escapeHtml(JSON.stringify(selectedRow.__identity))));
  assert.doesNotMatch(panel, /name="rowIndex"/);
});

test('switching tables or routes drops the new-row shortcut and a late lookup cannot open a Browse drawer', async t => {
  const { store } = await fixture(t);
  const { renderDataView } = await import(moduleUrl('views/data.js'));
  const { parseHash } = await import(moduleUrl('router.js'));
  const render = () => renderDataView(store.getState()).main;
  await store.setRoute(parseHash('#/sheets/other_items'));
  assert.equal(await store.insertDataSheetRow(), true);
  await store.selectDataTable('items');
  assert.doesNotMatch(render(), /show-new-sheet-row/);
  assert.equal(await store.showNewSheetRow(), false);
  await store.selectDataTable('other_items');
  assert.doesNotMatch(render(), /show-new-sheet-row/);
  assert.equal(await store.insertDataSheetRow(), true);
  const gate = Promise.withResolvers();
  const fetch = global.fetch;
  global.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (url === '/api/data/other_items/row') await gate.promise;
    return response;
  };
  const opening = store.showNewSheetRow();
  await store.setRoute(parseHash('#/browse'));
  gate.resolve();
  assert.equal(await opening, false);
  assert.equal(store.getState().dataBrowser.selectedRow, null);
  const browse = render();
  assert.match(browse, /data-action="select-data-row"/);
  assert.match(browse, /data-action="open-data-export-modal"/);
  assert.doesNotMatch(browse, /insert-data-sheet-row|show-new-sheet-row/);
  assert.equal(await store.insertDataSheetRow(), false);
  assert.equal(await store.showNewSheetRow(), false);
  await store.setRoute(parseHash('#/sheets'));
  assert.doesNotMatch(render(), /show-new-sheet-row/);
});

for (const { reason, tableName, readOnly, shadow } of [
  { reason: 'read-only connection', tableName: 'other_items', readOnly: true },
  { reason: 'read-only connection with a required column', tableName: 'items', readOnly: true },
  { reason: 'shadow table', tableName: 'docs_content', shadow: true },
  { reason: 'required column without a default', tableName: 'items' },
]) {
  test(`Sheets blocks inserts for a ${reason} before sending a POST`, async t => {
    const { store, db, requests } = await fixture(t, { readOnly });
    const { renderDataView } = await import(moduleUrl('views/data.js'));
    if (shadow) {
      if (!db.pragma('module_list').some(row => row.name === 'fts5')) return t.skip('FTS5 not available');
      db.exec('CREATE VIRTUAL TABLE docs USING fts5(title)');
    }
    await store.setRoute({ name: 'data', path: '/sheets', params: { tableName, mode: 'sheets' } });
    const state = store.getState();
    assert.equal(state.dataBrowser.table.name, tableName);
    if (shadow) assert.equal(state.dataBrowser.table.isShadow, true);
    const { main } = renderDataView(state);
    const add = sheetHeaderAction(main, 'insert-data-sheet-row');
    assert.match(add, /\sdisabled[\s=>]/);
    assert.match(add, /aria-describedby="sheet-insert-reason"/);
    assert.match(main, /data-sheet-cell-status/);
    if (readOnly || shadow) {
      assert.match(main, /id="sheet-insert-reason"[^>]*>[^<]*read-only/i);
      assert.match(main, /data-action="insert-data-sheet-column-left"[^>]*disabled[^>]*title="[^"]*read-only/i);
    } else {
      assert.equal(state.dataBrowser.table.defaultInsertRequiresValues, true);
      assert.match(main, /id="sheet-insert-reason"[^>]*>Missing required values for &quot;name&quot;/);
      assert.doesNotMatch(main, /A default row would leave|Sheets needs values for required/);
    }
    const count = requests.length;
    assert.equal(await store.insertDataSheetRow(), false);
    assert.equal(requests.slice(count).some(request => request.method === 'POST'), false);
  });
}

test('Sheets adds a row with SQLite defaults to an empty table', async t => {
  const { store, db } = await fixture(t);
  db.exec(`CREATE TABLE defaults_table (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL DEFAULT 'New row',
    quantity INTEGER DEFAULT 0
  );`);
  await store.setRoute({ name: 'data', path: '/sheets', params: { tableName: 'defaults_table', mode: 'sheets' } });
  const { renderDataView } = await import(moduleUrl('views/data.js'));

  assert.match(renderDataView(store.getState()).main, /data-action="insert-data-sheet-row"/);
  assert.equal(await store.insertDataSheetRow(), true);
  assert.equal(store.getState().dataBrowser.table.rows.at(-1).title, 'New row');
  assert.equal(store.getState().dataBrowser.table.rows.at(-1).quantity, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM defaults_table').get().count, 1);
});

test('data service supports default rows and safe column schema operations', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE sheet_ops (id INTEGER PRIMARY KEY, title TEXT DEFAULT 'Untitled');`);
  const service = new DataBrowserService({
    connectionManager: { getActiveDatabase: () => db, assertWritable() {} },
  });

  try {
    assert.equal(service.addTableColumn('sheet_ops', { name: 'notes' }).added, true);
    assert.equal(service.renameTableColumn('sheet_ops', 'notes', { name: 'details' }).renamed, true);
    const inserted = service.insertTableRow('sheet_ops');
    assert.equal(inserted.row.title, 'Untitled');
    assert.ok(inserted.row.__identity);
    assert.equal(service.deleteTableColumn('sheet_ops', 'details').deleted, true);
    assert.deepEqual(
      db.prepare('PRAGMA table_info(sheet_ops)').all().map(column => column.name),
      ['id', 'title'],
    );
  } finally {
    db.close();
  }
});
