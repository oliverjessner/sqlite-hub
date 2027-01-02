const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

async function loadModule() {
  return import(pathToFileURL(path.resolve(__dirname, "../frontend/js/views/backups.js")).href);
}

function createState(overrides = {}) {
  return {
    connections: {
      active: { id: "db-one", label: "Customers", path: "/tmp/source.sqlite", readOnly: false },
    },
    backups: {
      items: [],
      loading: false,
      operationLoading: false,
      error: null,
    },
    ...overrides,
  };
}

test("restore preview reverses counts, schema changes and row examples without altering the comparison", async () => {
  const { renderRestorePreview } = await loadModule();
  const data = {
    summary: { rowsAdded: 2, rowsChanged: 0, rowsRemoved: 1, skippedTables: 1, schemaChanges: 3 },
    schema: {
      added: [{ type: "table", name: "new_table" }],
      changed: [{ name: "existing", changes: [{ action: "added", objectType: "column", name: "new_field" }] }],
      removed: [{ type: "view", name: "old_view" }],
    },
    data: { tables: [{
      name: "existing", status: "comparable", added: 2, removed: 1, changed: 0,
      samples: {
        added: [{ values: { item: "Current only" } }],
        removed: [{ values: { item: "Backup only" } }],
        changed: [],
      },
    }] },
  };
  const original = structuredClone(data);
  const preview = activeTab => renderRestorePreview({ backupName: "Safe <copy>", activeTab, data })
    .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const schema = preview("schema");
  assert.match(schema, /Safe &lt;copy&gt;/);
  assert.match(schema, /After restore/);
  assert.match(schema, /Schema 3 Added \+1 Changed 0 Removed −2 Skipped 1/);
  assert.match(schema, /Row counts exclude 1 skipped table\. Restoring will replace that table too\./);
  assert.match(schema, /Added view: old_view/);
  assert.match(schema, /Removed column: new_field/);
  assert.match(schema, /Removed table: new_table/);
  const rows = preview("data");
  assert.match(rows, /existing comparable 1 0 2/);
  assert.match(rows, /Rows added Column Backup item Backup only/);
  assert.match(rows, /Rows removed Column Current item Current only/);
  assert.deepEqual(data, original);
});

test("backup summaries show direction, skipped tables and unsigned zeros in both views", async () => {
  const { renderBackupDiffDrawer, renderRestorePreview } = await loadModule();
  const summary = { schemaChanges: 0, rowsAdded: 0, rowsChanged: 0, rowsRemoved: 0, skippedTables: 0 };
  const diff = {
    visible: true,
    backupCreatedAt: "2026-06-24T12:30:00.000Z",
    currentLabel: "Accounts <live>",
    data: { summary, schema: { added: [], changed: [], removed: [] }, data: { tables: [] } },
  };
  const compare = () => renderBackupDiffDrawer(createState({ backups: { diff } }));
  const preview = () => renderRestorePreview(diff);
  const text = html => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  for (const result of [compare(), preview()]) {
    assert.match(text(result), /Schema 0 Added 0 Changed 0 Removed 0 Skipped 0/);
    assert.match(result, /No changes found/);
    assert.doesNotMatch(result, /data-backup-diff-skipped|Row counts exclude/);
  }

  summary.skippedTables = 2;
  const direct = text(compare());
  const reverse = text(preview());
  assert.match(direct, /Since backup \d+ Jun 2026, \d\d:\d\d → to Accounts &lt;live&gt;/);
  assert.match(reverse, /After restore Accounts &lt;live&gt; → to \d+ Jun 2026, \d\d:\d\d/);
  for (const result of [direct, reverse]) {
    assert.match(result, /Row counts exclude 2 skipped tables\./);
    assert.doesNotMatch(result, /No changes found/);
  }
  assert.doesNotMatch(direct, /Restoring will replace/);
  assert.match(reverse, /Restoring will replace those tables too\./);
});

test("the Backups dialog names the active database and keeps edits on failure while Connections retains its defaults", async t => {
  const store = await import("../frontend/js/store.js?manual-backup");
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const active = { id: "local", label: "Ledger & <June>", path: "/tmp/ledger.db" };
  t.mock.method(globalThis, "fetch", async (url, { method }) => {
    if (url === "/api/backups" && method === "POST") {
      return Response.json({ success: false, message: "Backup failed" }, { status: 500 });
    }
    return Response.json({ success: true, data: url === "/api/connections/active" ? active : [] });
  });

  await store.setRoute({ name: "connections", path: "/connections", params: {} });
  await store.createActiveConnectionBackup();
  const connections = renderModal(store.getState());
  assert.match(connections, /<h2[^>]*>\s*Create backup\s*<\/h2>/);
  assert.doesNotMatch(connections, /Managed SQLite snapshot/);
  assert.match(connections, /placeholder="Manual backup"[^>]*value=""/);
  assert.match(connections, /placeholder="Optional backup notes"/);
  store.closeModal();

  await store.setRoute({ name: "backups", path: "/backups", params: {} });
  store.openCreateBackupModal({ name: "Before migration" });
  const html = renderModal(store.getState());
  assert.match(html, /<code>Ledger &amp; &lt;June&gt;<\/code>/);
  assert.match(html, /value="Before migration"/);
  assert.doesNotMatch(html, /Managed SQLite snapshot|Optional backup notes/);

  await store.submitCreateBackupConfirmation({ name: "Revised", notes: "One & two" });
  const failed = renderModal(store.getState());
  assert.match(failed, /Backup failed/);
  assert.match(failed, /value="Revised"/);
  assert.match(failed, /One &amp; two<\/textarea>/);
});

test("backup deletion identifies missing files and keeps the selected backup on failure", async t => {
  const store = await import("../frontend/js/store.js?delete-backup");
  const { renderModal } = await import("../frontend/js/components/modal.js");
  const backup = {
    id: "chosen", name: "Accounts <trial>", fileExists: false,
    fileName: "Ledger & " + "June".repeat(45) + ".SQLite", createdAt: "2026-06-21T11:42:18.000Z",
  };
  t.mock.method(globalThis, "fetch", async (url, { method }) => {
    if (url === "/api/backups/chosen" && method === "DELETE") {
      return Response.json({ success: false, message: "Backup is busy" }, { status: 409 });
    }
    if (url === "/api/connections/active") return Response.json({ success: true, data: { id: "local" } });
    const data = url === "/api/backups" ? [backup] : [];
    return Response.json({ success: true, data });
  });
  await store.refreshCurrentRoute();
  await store.setRoute({ name: "backups", path: "/backups", params: {} });
  store.openDeleteBackupModal(backup.id);
  const html = renderModal(store.getState());
  assert.match(html, /aria-describedby="delete-backup-description"/);
  assert.match(html, /Accounts &lt;trial&gt;/);
  assert.ok(html.includes("Ledger &amp; " + "June".repeat(45) + ".SQLite</code>"));
  assert.match(html, /delete the file if it exists/);

  const pending = store.submitDeleteBackupConfirmation();
  store.closeModal();
  assert.match(renderModal(store.getState()), /type="submit" disabled/);
  assert.equal(await pending, false);
  assert.match(renderModal(store.getState()), /role="alert"[\s\S]*Backup is busy/);
  assert.equal(store.getState().modal.backupId, backup.id);
  store.closeModal();
  assert.equal(store.getState().modal, null);
});

test("backup manager renders empty state and create action", async () => {
  const { renderBackupsView } = await loadModule();
  const rendered = renderBackupsView(createState()).main;

  assert.match(rendered, /No backups yet/);
  assert.match(rendered, /data-action="open-create-backup-modal"/);
});

test("backup manager renders backup rows with status and actions", async () => {
  const { renderBackupsView } = await loadModule();
  const rendered = renderBackupsView(
    createState({
      backups: {
        items: [
          {
            id: "backup-one",
            name: "Before migration",
            notes: "Schema update",
            sizeBytes: 1024,
            status: "verified",
            sqliteHubVersion: "1.1.2",
            sqliteVersion: "3.50.0",
            fileExists: true,
            fileName: "backup.sqlite",
            path: "/tmp/backup.sqlite",
            connectionId: "db-one",
            sourcePath: "/tmp/source.sqlite",
            createdAt: "2026-06-21T11:42:18.000Z",
          },
        ],
        loading: false,
        operationLoading: false,
        error: null,
      },
    })
  ).main;

  assert.match(rendered, /Before migration/);
  assert.match(rendered, /Total backup usage/);
  assert.match(rendered, /1\.0 KB/);
  assert.match(rendered, /1 \/\/ 1 available/);
  assert.match(rendered, /Verified/);
  assert.match(rendered, /SQLite Hub/);
  assert.match(rendered, /v1\.1\.2/);
  assert.match(rendered, /SQLite/);
  assert.match(rendered, /v3\.50\.0/);
  assert.match(rendered, /PK \/\/ backup-one/);
  assert.match(rendered, /grid-cols-\[minmax\(18rem,1\.2fr\)_minmax\(17rem,0\.85fr\)_minmax\(18rem,1fr\)_14rem\]/);
  assert.doesNotMatch(rendered, /<table/);
  assert.match(rendered, /\[overflow-wrap:anywhere\]/);
  assert.match(rendered, /whitespace-pre-wrap/);
  assert.match(rendered, /data-action="open-edit-backup-modal"/);
  assert.match(rendered, />\s*Edit\s*</);
  assert.match(rendered, /data-action="open-compare-backup-drawer"/);
  assert.ok(
    rendered.indexOf('data-action="open-compare-backup-drawer"') <
      rendered.indexOf('data-action="open-restore-backup-modal"')
  );
  assert.match(rendered, /data-action="open-restore-backup-modal"/);
  assert.match(rendered, /data-action="download-backup"/);
  assert.match(rendered, /data-action="open-delete-backup-modal"/);
});

test("backup manager usage summary excludes missing backup files", async () => {
  const { renderBackupsView } = await loadModule();
  const rendered = renderBackupsView(
    createState({
      backups: {
        items: [
          {
            id: "backup-one",
            name: "Available backup",
            notes: "",
            sizeBytes: 1024,
            status: "verified",
            fileExists: true,
            fileName: "available.sqlite",
            path: "/tmp/available.sqlite",
            connectionId: "db-one",
            sourcePath: "/tmp/source.sqlite",
            createdAt: "2026-06-21T11:42:18.000Z",
          },
          {
            id: "backup-two",
            name: "Missing backup",
            notes: "",
            sizeBytes: 2048,
            status: "failed",
            fileExists: false,
            fileName: "missing.sqlite",
            path: "/tmp/missing.sqlite",
            connectionId: "db-one",
            sourcePath: "/tmp/source.sqlite",
            createdAt: "2026-06-21T11:43:18.000Z",
          },
        ],
        loading: false,
        operationLoading: false,
        error: null,
      },
    })
  ).main;
  const usageSummary = rendered.slice(0, rendered.indexOf('<div class="overflow-auto'));

  assert.match(usageSummary, /Total backup usage/);
  assert.match(usageSummary, /1\.0 KB/);
  assert.match(usageSummary, /2 \/\/ 1 available \/\/ 1 missing/);
  assert.doesNotMatch(usageSummary, /2\.0 KB/);
});

test("backup comparison shows the current table and row progress with an accessible Cancel button", async () => {
  const { renderBackupDiffDrawer } = await loadModule();
  const panel = progress => renderBackupDiffDrawer(createState({
    backups: { diff: { visible: true, loading: true, progress } },
  }));
  const checking = panel({ phase: "checking" });
  assert.match(checking, /data-backup-diff-progress[^>]*role="status"/);
  assert.match(checking, /Checking backup/);
  assert.doesNotMatch(checking, /<progress[^>]*value=|rows compared/);
  assert.match(checking, /<button[^>]*data-action="cancel-backup-diff"[^>]*>Cancel<\/button>/);
  assert.match(checking, /aria-label="Close backup comparison"/);

  const single = panel({
    phase: "comparing", tableIndex: 1, tableCount: 1, tableName: "events", rowsCompared: 4096,
  });
  assert.match(single, /4,096 rows compared/);
  assert.match(single, /aria-label="Comparing rows"/);
  assert.doesNotMatch(single, /<progress[^>]*value=/);

  const comparing = panel({
    phase: "comparing", tableIndex: 2, tableCount: 4, tableName: "a < b & c", rowsCompared: 12000,
  });
  assert.match(comparing, /Table 2 of 4/);
  assert.match(comparing, /a &lt; b &amp; c/);
  assert.match(comparing, /12,000 rows compared in this table/);
  assert.match(comparing, /<progress[^>]*value="1" max="4"/);
  assert.match(comparing, /data-action="cancel-backup-diff"/);
  assert.doesNotMatch(comparing, /set-backup-diff-tab/);
});

test("only recoverable comparisons offer reload and codes are escaped in technical details", async () => {
  const { renderBackupDiffDrawer, renderRestorePreview } = await loadModule();
  const diff = { visible: true, error: { code: "BACKUP_DATABASE_CHANGED", canReload: true } };
  const drawer = loading => renderBackupDiffDrawer(createState({ backups: { diff, loading } }));
  for (const html of [drawer(false), renderRestorePreview(diff)]) {
    assert.match(html, /role="alert"[\s\S]*The database changed/);
    assert.match(html, /data-action="reload-backup-diff"[^>]*>\s*Reload comparison/);
    assert.match(html, /<summary[^>]*>Technical details<\/summary>[\s\S]*BACKUP_DATABASE_CHANGED[\s\S]*Copy code/);
    assert.doesNotMatch(html, /data-action="backup-safety-continue"/);
  }
  assert.match(drawer(true), /data-action="reload-backup-diff" disabled/);
  diff.error = { code: "ERROR<code>", message: "Invalid <file>" };
  assert.match(drawer(false), /Invalid &lt;file&gt;[\s\S]*ERROR&lt;code&gt;/);
  assert.doesNotMatch(drawer(false), /reload-backup-diff/);
});

test("backup manager renders compare results in the right drawer", async () => {
  const { renderBackupsView } = await loadModule();
  const rendered = renderBackupsView(
    createState({
      backups: {
        items: [],
        loading: false,
        operationLoading: false,
        error: null,
        diff: {
          visible: true,
          backupId: "backup-one",
          backupName: "Before migration",
          backupCreatedAt: "2026-06-24T12:30:00.000Z",
          currentLabel: "Customers",
          activeTab: "data",
          loading: false,
          error: null,
          data: {
            backup: {
              id: "backup-one",
              name: "Before migration",
              createdAt: "2026-06-24T12:30:00.000Z",
            },
            current: {
              connectionId: "db-one",
              label: "Customers",
            },
            summary: {
              schemaChanges: 2,
              rowsAdded: 1,
              rowsChanged: 1,
              rowsRemoved: 0,
              skippedTables: 0,
            },
            schema: {
              added: [],
              changed: [],
              removed: [],
            },
            data: {
              tables: [
                {
                  name: "users",
                  status: "comparable",
                  statusLabel: "Comparable",
                  reason: "",
                  added: 1,
                  changed: 1,
                  removed: 0,
                  samples: {
                    added: [{
                      identityLabel: "id = 9223372036854775807",
                      values: { id: { __type: "integer", value: "9223372036854775807" } },
                    }],
                    removed: [],
                    changed: [
                      {
                        identityLabel: "id = 42",
                        columns: [
                          {
                            name: "status",
                            backup: "trial",
                            current: "active",
                          },
                          {
                            name: "total",
                            backup: { __type: "integer", value: "-9223372036854775808" },
                            current: { __type: "integer", value: "9007199254740993" },
                          },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    })
  );

  assert.match(rendered.panel, /aria-label="Backup comparison"/);
  assert.match(rendered.panel, /Since backup/);
  assert.match(rendered.panel, /<dt aria-label="Rows added">Added<\/dt>\s*<dd>\+1<\/dd>/);
  assert.doesNotMatch(rendered.panel, /data-backup-diff-skipped|After restore/);
  assert.match(rendered.panel, /Before migration/);
  assert.match(rendered.panel, /Customers/);
  assert.doesNotMatch(rendered.panel, />\s*Base\s*</);
  assert.match(rendered.panel, /data-action="close-backup-diff-drawer"/);
  assert.match(rendered.panel, /query-history-icon-button/);
  assert.match(rendered.panel, /Schema changes/);
  assert.match(rendered.panel, /mt-5 flex flex-col items-start gap-2/);
  assert.match(rendered.panel, /charts-height-toggle/);
  assert.match(rendered.panel, /standard-button charts-height-toggle__button/);
  assert.match(rendered.panel, /data-action="set-backup-diff-tab"/);
  assert.match(rendered.panel, /data-tab="schema"/);
  assert.match(rendered.panel, /data-tab="data"/);
  assert.match(rendered.panel, /id = 42/);
  assert.match(rendered.panel, /trial/);
  assert.match(rendered.panel, /active/);
  assert.match(rendered.panel, /id = 9223372036854775807/);
  assert.match(rendered.panel, />9223372036854775807<\/td>/);
  assert.match(rendered.panel, />-9223372036854775808<\/td>/);
  assert.match(rendered.panel, />9007199254740993<\/td>/);
  assert.doesNotMatch(rendered.panel, /data-backup-diff-progress|cancel-backup-diff/);
});
