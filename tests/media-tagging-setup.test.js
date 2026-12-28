const assert = require("node:assert/strict");
const test = require("node:test");

async function render(mediaTagging, subView = "setup") {
  const { renderMediaTaggingView } = await import("../frontend/js/views/mediaTagging.js");
  return renderMediaTaggingView({ mediaTagging }, { subView }).main;
}

const source = { name: "media_assets", columns: [{ name: "id" }, { name: "path" }, { name: "tagged" }] };
const draft = { mediaTable: source.name, pathColumn: "path", taggedColumn: "tagged" };
const tables = [source, { name: "media_tags", columns: [{ name: "id" }] }, { name: "media_asset_tags" }];

test("Media Source separates empty databases, missing saved tables and load errors", async () => {
  const empty = await render({ schemaTables: [], issues: [{ code: "TAG_TABLE_NOT_FOUND" }] });
  assert.match(empty, /Table Designer/);
  assert.doesNotMatch(empty, /TAG_TABLE_NOT_FOUND|media-tagging-checklist|create-media-tagging/);
  const missing = await render({ schemaTables: [source], draft: { mediaTable: "<old>" } });
  assert.match(missing, /&lt;old&gt;” is missing/);
  assert.doesNotMatch(missing, /<old>|create-media-tagging/);
  const error = await render({ error: { code: "READ_FAILED", message: "Failed to read the schema" } });
  assert.match(error, /Failed to read the schema/);
  assert.doesNotMatch(error, /<details>|Table Designer/);
});

test("the setup checklist groups query problems and flags an incompatible join table", async () => {
  const media = {
    draft, schemaTables: tables,
    issues: [
      { scope: "mapping", code: "MAPPING_TABLE_NOT_AVAILABLE", message: "Missing foreign key" },
      { scope: "tagging", code: "UNTAGGED_QUERY_INVALID", message: "Invalid <query>" },
      { scope: "tagging", code: "TAGGED_QUERY_INVALID", message: "Missing column" },
    ],
  };
  const setup = await render(media);
  const [summary, diagnostics] = setup.split("<details>");
  assert.match(summary, /Check that media_asset_tags links media_assets to media_tags/);
  assert.equal(summary.match(/Review the queue queries/g)?.length, 1);
  assert.doesNotMatch(summary, /QUERY_INVALID|MAPPING_TABLE_NOT_AVAILABLE/);
  assert.match(diagnostics, /UNTAGGED_QUERY_INVALID.*Invalid &lt;query&gt;/);
  assert.match(diagnostics, /TAGGED_QUERY_INVALID/);
  assert.match(setup, /Check mapping/);
  const queue = await render(media, "queue");
  assert.match(queue, /dismiss-media-tagging-issue/);
  assert.match(queue, /MAPPING_TABLE_NOT_AVAILABLE/);
  assert.doesNotMatch(queue, /media-tagging-checklist/);
});

test("a configured read-only source keeps SQL previews and configuration saving available", async () => {
  const fk = { mappings: [{ from: "asset", to: "id" }] };
  const setup = await render({
    draft, schemaTables: tables, connection: { readOnly: true },
    mappingCandidates: [{ tableName: "media_asset_tags", mediaForeignKey: fk, tagForeignKey: fk }],
  });
  assert.match(setup, /database is read-only/);
  assert.doesNotMatch(setup, /media-tagging-checklist|<details>/);
  assert.equal(setup.match(/Preview SQL/g)?.length, 2);
  assert.match(setup, /data-action="save-media-tagging" type="button"\s*>/);
});
