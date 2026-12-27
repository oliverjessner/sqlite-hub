const { quoteIdentifier } = require("../../utils/identifier");

function getSchemaMap(db, tables, indexCount) {
  const adjacency = new Map(tables.map(({ name }) => [name, new Set()]));
  const foreignKeys = db.prepare(`SELECT "table" FROM pragma_foreign_key_list(?, 'main')`).pluck();
  let relationshipCount = 0;
  for (const { name } of tables) {
    // Each column in a composite key contributes a mapping, but only one graph edge.
    for (const target of foreignKeys.all(name)) {
      if (!adjacency.has(target)) continue;
      relationshipCount += 1;
      adjacency.get(name).add(target);
      adjacency.get(target).add(name);
    }
  }

  let fkClusters = 0;
  let isolatedTables = 0;
  const visited = new Set();
  for (const [name, neighbors] of adjacency) {
    if (!neighbors.size) {
      isolatedTables += 1;
      continue;
    }
    if (visited.has(name)) continue;
    fkClusters += 1;
    const stack = [name];
    visited.add(name);
    while (stack.length) {
      for (const neighbor of adjacency.get(stack.pop())) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        stack.push(neighbor);
      }
    }
  }
  return { tableCount: tables.length, indexCount, relationshipCount, fkClusters, isolatedTables };
}

function countRows(db, name) {
  try {
    return db.prepare(`SELECT COUNT(*) FROM main.${quoteIdentifier(name)}`).pluck().get();
  } catch {
    // A table can be listed but unreadable, for example when its virtual module is missing.
    return null;
  }
}

function getOverviewDetails(db) {
  const entries = db.prepare(`
    SELECT type, name FROM main.sqlite_schema
    WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `).all();
  const tables = entries.filter(entry => entry.type === "table");
  const schemaMap = getSchemaMap(db, tables, entries.length - tables.length);

  // Unlike the schema total, each table's count includes automatic constraint indexes.
  const countIndexes = db.prepare("SELECT COUNT(*) FROM pragma_index_list(?, 'main')").pluck();
  const topTablesByRowCount = tables
    .map(({ name }) => ({ name, rowCount: countRows(db, name) }))
    .sort((left, right) => (right.rowCount ?? 0) - (left.rowCount ?? 0))
    .slice(0, 10)
    .map(table => ({ ...table, indexCount: countIndexes.get(table.name) }));

  const warnings = [];
  let topTablesByEstimatedSize = [];
  try {
    topTablesByEstimatedSize = db.prepare(`
      SELECT name, pgsize AS sizeBytes FROM dbstat('main')
      WHERE aggregate = 1 AND name NOT LIKE 'sqlite_%'
      ORDER BY sizeBytes DESC LIMIT 10
    `).all();
  } catch {
    warnings.push("Estimated table sizes unavailable because dbstat is not enabled.");
  }

  return { schemaMap, topTablesByRowCount, topTablesByEstimatedSize, warnings };
}

function checkIntegrity(db) {
  const messages = db.pragma("integrity_check").map(row => row.integrity_check);
  return {
    ok: messages.length === 1 && messages[0] === "ok",
    checkedAt: new Date().toISOString(),
    messages,
  };
}

module.exports = { getOverviewDetails, checkIntegrity };
