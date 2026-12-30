const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

let sidebarModulePromise = null;

function loadSidebarModule() {
  if (!sidebarModulePromise) {
    sidebarModulePromise = import(
      pathToFileURL(path.resolve(__dirname, "../frontend/js/components/sidebar.js")).href
    );
  }

  return sidebarModulePromise;
}

test("sidebar renders the primary navigation in the requested group order", async () => {
  const { renderSidebar } = await loadSidebarModule();
  const markup = renderSidebar({
    route: { name: "data" },
    connections: {
      active: null,
      recent: [],
    },
  });

  assert.doesNotMatch(markup, />\s*Data\s*</);
  assert.match(
    markup,
    /Connections[\s\S]*SQL_Editor[\s\S]*Tables[\s\S]*SCHEMA[\s\S]*Insights[\s\S]*Workspace[\s\S]*MEDIA_TAGGING[\s\S]*Settings/,
  );
});

test("Overview and Backups shortcuts require an active database and preserve the group links", async () => {
  const { renderSidebar } = await loadSidebarModule();
  const saved = { id: "local", label: "Research", readOnly: true };
  const render = (name, active) => renderSidebar({ route: { name }, connections: { active, recent: [saved] } });
  assert.doesNotMatch(render("editor", null), /sidebar-database-shortcuts/);
  for (const route of ["overview", "backups", "editor"]) {
    const [navigation, footer] = render(route, saved).split('<div class="sidebar-footer">');
    const shortcuts = footer.split("</details>")[1];
    assert.match(shortcuts, /aria-label="Active database shortcuts"/);
    assert.doesNotMatch(shortcuts, /select-connection|data-connection-id/);
    const links = [...shortcuts.matchAll(/<a [^>]+>([^<]+)<\/a>/g)];
    assert.deepEqual(links.map(match => match[1]), ["Overview", "Backups"]);
    for (const [markup, label] of links) {
      const key = label.toLowerCase();
      assert.ok(markup.includes(`href="#/${key}"`));
      assert.equal(markup.includes('aria-current="page"'), route === key);
      assert.match(navigation, new RegExp(`class="sidebar-sublink[^"]*"\\s+href="#/${key}"`));
    }
  }
});

test("each sidebar group has a separate disclosure button and a matching panel", async () => {
  const { renderSidebar } = await loadSidebarModule();
  const markup = renderSidebar({ route: { name: "backups" }, connections: { active: null, recent: [] } });
  const groups = [...markup.matchAll(/<div class="sidebar-group">([\s\S]*?)<div class="sidebar-sublinks"([^>]*)>/g)];
  assert.equal(groups.length, 5);
  for (const [, header, panel] of groups) {
    const key = header.match(/<a [^>]+data-group="(\w+)"/)[1];
    const expanded = key === "workspace";
    assert.match(header, /<\/a>\s*<button [^>]*type="button"/);
    assert.match(header, new RegExp(`data-action="toggle-sidebar-group" data-group="${key}"`));
    assert.match(header, /aria-label="Toggle [^"]+ submenu"/);
    assert.ok(header.includes(`aria-expanded="${expanded}"`));
    assert.ok(header.includes(`aria-controls="sidebar-sublinks-${key}"`));
    assert.ok(panel.includes(`id="sidebar-sublinks-${key}"`));
    assert.equal(panel.includes("hidden"), !expanded);
  }
  assert.equal(markup.match(/aria-current="page"/g).length, 1);
  assert.match(markup, /href="#\/backups"\s+aria-current="page"/);
});

test("sidebar exposes table advisor inside the schema group", async () => {
  const { renderSidebar } = await loadSidebarModule();
  const markup = renderSidebar({
    route: { name: "tableAdvisor" },
    connections: {
      active: null,
      recent: [],
    },
  });

  assert.match(markup, /SCHEMA/);
  assert.match(markup, /href="#\/table-advisor"/);
  assert.match(markup, /STRUCTURE[\s\S]*ADVISOR[\s\S]*DESIGNER/);
  assert.match(markup, /sidebar-link is-active/);
  assert.match(markup, /sidebar-sublink is-active[\s\S]*ADVISOR/);
});

test("sidebar groups reopen their last visited submenu", async (t) => {
  const oldLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem(key) {
        return values.get(key) ?? null;
      },
      setItem(key, value) {
        values.set(key, String(value));
      },
    },
  });
  t.after(() => {
    if (oldLocalStorageDescriptor) {
      Object.defineProperty(globalThis, 'localStorage', oldLocalStorageDescriptor);
    } else {
      delete globalThis.localStorage;
    }
  });

  const { renderSidebar } = await loadSidebarModule();
  renderSidebar({
    route: { name: 'tableAdvisor' },
    connections: { active: null, recent: [] },
  });
  const markup = renderSidebar({
    route: { name: 'editor' },
    connections: { active: null, recent: [] },
  });

  assert.match(markup, /href="#\/table-advisor" data-group="schema"/);
});

test("the sidebar keeps the last page in this tab when storage is disabled", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() { throw new Error("Storage unavailable"); },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  const { renderSidebar } = await loadSidebarModule();
  const connections = { active: null, recent: [] };
  renderSidebar({ route: { name: "mediaTaggingQueue" }, connections });
  const markup = renderSidebar({ route: { name: "editor" }, connections });
  assert.match(markup, /href="#\/media-tagging\/queue" data-group="mediaTagging"/);
});

test("sidebar expands insights and workspace children in their requested order", async () => {
  const { renderSidebar } = await loadSidebarModule();
  const insightsMarkup = renderSidebar({
    route: { name: "charts" },
    connections: {
      active: null,
      recent: [],
    },
  });
  const workspaceMarkup = renderSidebar({
    route: { name: "documents" },
    connections: {
      active: null,
      recent: [],
    },
  });

  assert.match(insightsMarkup, /Insights[\s\S]*CHARTS[\s\S]*OVERVIEW/);
  assert.match(workspaceMarkup, /Workspace[\s\S]*DOCUMENTS[\s\S]*BACKUPS/);
  assert.match(workspaceMarkup, /DOCUMENTS[\s\S]*BACKUPS[\s\S]*TEXT2STRUCT[\s\S]*DISCOVER/);
  assert.doesNotMatch(workspaceMarkup, /<span>Backups<\/span>/);
});

test("Text2Struct is an active Workspace submenu and not a top-level item", async () => {
  const { renderSidebar } = await loadSidebarModule();
  const markup = renderSidebar({
    route: { name: "textToStruct" },
    connections: { active: null, recent: [] },
  });

  assert.match(markup, /sidebar-link is-active[^>]*href="#\/text-to-struct"[^>]*data-group="workspace"/);
  assert.match(markup, /sidebar-sublink is-active[^>]*href="#\/text-to-struct"[\s\S]*TEXT2STRUCT/);
  assert.doesNotMatch(markup, /<span>Text2Struct<\/span>/);
});

test("Documents and Backups keep Workspace active with their own submenu selected", async () => {
  const { renderSidebar } = await loadSidebarModule();
  const documents = renderSidebar({ route: { name: "documents" }, connections: { active: null, recent: [] } });
  const backups = renderSidebar({ route: { name: "backups" }, connections: { active: null, recent: [] } });

  assert.match(documents, /sidebar-sublink is-active[^>]*href="#\/documents"/);
  assert.doesNotMatch(documents, /sidebar-sublink is-active[^>]*href="#\/backups"/);
  assert.match(backups, /sidebar-sublink is-active[^>]*href="#\/backups"/);
  assert.doesNotMatch(backups, /sidebar-sublink is-active[^>]*href="#\/documents"/);
});

test("Tables uses the shared submenu with Browse and Sheets and highlights only the selected mode", async () => {
  const { renderSidebar } = await loadSidebarModule();
  for (const mode of ['browse', 'sheets']) {
    const markup = renderSidebar({
      route: { name: 'data', path: `/${mode}` },
      connections: { active: null, recent: [] },
      dataBrowser: { mode, selectedTable: 'order items' },
    });
    assert.match(markup, /sidebar-link is-active[^>]*data-group="data"/);
    const tables = markup.match(/id="sidebar-sublinks-data"\s*>([\s\S]*?)<\/div>/)[1];
    const sublinks = [...tables.matchAll(/<a class="sidebar-sublink[^>]*>[\s\S]*?<\/a>/g)].map(match => match[0]);
    assert.equal(sublinks.length, 2);
    assert.match(sublinks[0], />\s*Browse\s*<\/a>/);
    assert.match(sublinks[1], />\s*Sheets\s*<\/a>/);
    for (const link of sublinks) {
      assert.match(link, /href="#\/(browse|sheets)"/);
      assert.doesNotMatch(link, /data-action=/);
      const active = link.includes(`data-mode="${mode}"`);
      assert.equal(link.includes('sidebar-sublink is-active'), active);
      assert.equal(link.includes('aria-current="page"'), active);
    }
  }
});

test("Discover is the current Workspace child on a direct link without an active database", async () => {
  const { renderSidebar } = await loadSidebarModule();
  const { parseHash } = await import("../frontend/js/router.js");
  const route = parseHash("#/discovery");
  assert.deepEqual(route, { name: "discovery", path: "/discovery", params: {} });
  const markup = renderSidebar({ route, connections: { active: null, recent: [] } });
  assert.match(markup, /sidebar-link is-active[^>]*href="#\/discovery"[^>]*data-group="workspace"/);
  assert.match(markup, /aria-controls="sidebar-sublinks-workspace" aria-expanded="true"/);
  assert.match(markup, /sidebar-sublink is-active[^>]*href="#\/discovery"[^>]*aria-current="page"[^>]*>\s*DISCOVER/);
});
