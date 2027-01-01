const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

let structureViewModulePromise = null;

function loadStructureViewModule() {
  if (!structureViewModulePromise) {
    structureViewModulePromise = import(
      pathToFileURL(path.resolve(__dirname, "../frontend/js/views/structure.js")).href
    );
  }

  return structureViewModulePromise;
}

function buildStructureState() {
  return {
    connections: { active: { id: "conn_demo" } },
    structure: {
      data: {
        grouped: {
          tables: [{ name: "companies", type: "table" }],
          views: [],
          indexes: [],
          triggers: [],
        },
        graph: {
          relationshipCount: 0,
          tables: [{ name: "companies", type: "table", columns: [], foreignKeys: [] }],
        },
      },
      detail: null,
      detailLoading: false,
      error: null,
      loading: false,
      selectedName: "companies",
      tableSearchQuery: "",
      tablesVisible: true,
    },
  };
}

function table(name, foreignKeys = []) {
  return { name, type: "table", columns: [], foreignKeys };
}

function foreignKey(id, referencedTable, columns) {
  const mappings = Object.entries(columns).map(([from, to], sequence) => ({ sequence, from, to }));
  return { id, referencedTable, mappings };
}

async function checkInspectorCounts(tables, expected) {
  const { renderStructureView } = await loadStructureViewModule();
  const state = buildStructureState();
  state.structure.data.grouped.tables = tables;
  state.structure.data.graph.tables = tables;
  for (const [name, [outgoing, incoming]] of Object.entries(expected)) {
    state.structure.selectedName = name;
    const { main } = renderStructureView(state);
    assert.doesNotMatch(main, /FK Links/);
    const cards = main.matchAll(/structure-graph__summary-label">([^<]+)<\/div>\s*<div class="structure-graph__summary-value">(\d+)</g);
    const counts = Object.fromEntries(Array.from(cards, ([, label, value]) => [label, Number(value)]));
    assert.equal(counts.References, outgoing, `${name} references`);
    assert.equal(counts["Referenced by"], incoming, `${name} referenced by`);
  }
}

test("Structure counts each foreign key once and preserves every composite join condition", async () => {
  const { buildGraphElements } = await import("../frontend/js/components/structureGraph.js");
  const tables = [
    table("markets"),
    table("listings", [foreignKey(0, "markets", { country: "country", market: "code" })]),
    table("users"),
    table("messages", [foreignKey(0, "Users", { sender: "id" }), foreignKey(1, "users", { recipient: "id" })]),
  ];
  await checkInspectorCounts(tables, { markets: [0, 1], listings: [1, 0], users: [0, 2], messages: [2, 0] });

  const edges = buildGraphElements({ tables }).filter(element => element.group === "edges");
  assert.equal(edges.length, 3);
  assert.equal(new Set(edges.map(edge => edge.data.id)).size, 3);
  const listing = edges.find(edge => edge.data.sourceTable === "listings");
  assert.deepEqual(listing.data.joinConditions, [
    { sourceTable: "listings", targetTable: "markets", sourceColumn: "country", targetColumn: "country" },
    { sourceTable: "listings", targetTable: "markets", sourceColumn: "market", targetColumn: "code" },
  ]);
});

test("Structure keeps long composite labels compact without dropping column pairs", async () => {
  const { buildGraphElements } = await import("../frontend/js/components/structureGraph.js");
  const key = foreignKey(0, "parent", { a: "w", b: "x", c: "y", d: "z" });
  const elements = buildGraphElements({ tables: [table("parent"), table("child", [key])] });
  const edge = elements.find(element => element.group === "edges");
  assert.equal(edge.data.label, "4 column pairs");
  assert.deepEqual(edge.data.joinConditions.map(pair => pair.targetColumn), ["w", "x", "y", "z"]);
});

test("Structure counts cycles and self-references in both directions and excludes shadow links", async () => {
  const tables = [
    table("teams", [foreignKey(0, "members", { leader: "id" })]),
    table("members", [foreignKey(0, "teams", { team: "id" })]),
    table("folders", [foreignKey(0, "folders", { parent: "id" })]),
    table("isolated"),
    { ...table("docs"), isVirtual: true },
    { ...table("docs_data"), isShadow: true, shadowOwnerTable: "docs" },
  ];
  await checkInspectorCounts(tables, {
    teams: [1, 1], members: [1, 1], folders: [1, 1], isolated: [0, 0], docs: [0, 0], docs_data: [0, 0],
  });
});

test("structure toolbar groups graph format actions in a dropdown", async () => {
  const { renderStructureView } = await loadStructureViewModule();
  const { main } = renderStructureView(buildStructureState());

  assert.match(main, /data-dropdown-button/);
  assert.match(main, /Open companies/);
  assert.match(main, /data-to="\/browse\/companies\?connection=conn_demo"/);
  assert.match(main, /data-to="\/table-designer\/companies"/);
  assert.match(main, /data-to="\/table-advisor\/companies"/);
  assert.match(main, /Table Advisor/);
  assert.match(main, /data-action="open-table-in-sql-editor"/);
  assert.match(main, /Format graph/);
  assert.match(main, /Fit Graph/);
  assert.match(main, /data-structure-graph-action="fit"/);
  assert.match(main, /Recalculate Layout/);
  assert.match(main, /data-structure-graph-action="relayout"/);
  assert.match(main, /Clear Selection/);
  assert.match(main, /data-structure-graph-action="clear"/);
});

test("structure toolbar exposes generate types scope actions", async () => {
  const { renderStructureView } = await loadStructureViewModule();
  const state = buildStructureState();
  state.structure.detail = {
    type: "table",
    name: "companies",
    tableName: "companies",
    columns: [{ name: "id", visible: true, primaryKeyPosition: 1, declaredType: "INTEGER" }],
    foreignKeys: [],
    indexes: [],
    triggers: [],
    ddl: "CREATE TABLE companies (id INTEGER PRIMARY KEY)",
  };
  const { main } = renderStructureView(state);

  assert.match(main, /Generate Types/);
  assert.match(main, /Selected table/);
  assert.match(main, /All tables/);
  assert.match(main, /data-action="open-generate-types-modal"/);
  assert.match(main, /data-table-name="companies"/);
  assert.match(main, /data-type-scope="selected"/);
  assert.match(main, /data-type-scope="all"/);
});

test("structure view renders no active sidebar table when selection is cleared", async () => {
  const { renderStructureView } = await loadStructureViewModule();
  const state = buildStructureState();
  state.structure.selectedName = null;
  state.structure.detail = {
    type: "table",
    name: "companies",
    columns: [],
    foreignKeys: [],
    indexes: [],
    triggers: [],
    ddl: "CREATE TABLE companies (id INTEGER PRIMARY KEY)",
  };
  const { main } = renderStructureView(state);

  assert.match(main, /Graph Ready/);
  assert.match(main, /title="Open table"/);
  assert.doesNotMatch(main, /title="Open companies"/);
  assert.doesNotMatch(
    main,
    /border-primary-container\/30 bg-surface-container-high" data-action="select-structure-entry" data-entry-name="companies"/
  );
});
