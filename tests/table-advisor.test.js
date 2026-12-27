const assert = require("node:assert/strict");
const test = require("node:test");
const Database = require("better-sqlite3");

const {
  TableAdvisorService,
  analyzeTable,
  analyzeTableSchema,
  calculateScore,
  quoteIdentifier,
} = require("../server/services/sqlite/tableAdvisor");

function withDatabase(callback) {
  const db = new Database(":memory:");

  try {
    return callback(db);
  } finally {
    db.close();
  }
}

function getIssue(result, id) {
  return (result.issues ?? []).find((issue) => issue.id === id);
}

test("schema analysis keeps structural advice without reading or counting the table", t => {
  const statements = [];
  const db = new Database(":memory:", { verbose: sql => statements.push(sql) });
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE owners (id INTEGER PRIMARY KEY);
    CREATE TABLE tasks (
      owner_id INTEGER REFERENCES owners, user_id INTEGER, created_at TEXT,
      updated_at TEXT, data TEXT, email TEXT
    );
    CREATE INDEX by_owner ON tasks(owner_id);
    INSERT INTO tasks (email) VALUES (''), ('');
    PRAGMA query_only = ON;
  `);
  statements.length = 0;
  const result = analyzeTableSchema(db, "tasks");
  assert.ok(statements.length);
  assert.doesNotMatch(statements.join("\n"), /\bCOUNT\s*\(|\bFROM\s+(?:main\.)?["']?tasks\b/i);
  assert.equal(result.scope, "schema");
  assert.equal(result.canAnalyze, true);
  assert.equal(result.rowCount, null);
  assert.equal(result.score, null);
  assert.equal(result.analyzedAt, null);
  assert.deepEqual(result.columnProfiles, []);
  assert.equal(result.table.columnCount, 6);
  assert.equal(result.table.indexCount, 1);
  assert.equal(result.table.foreignKeyCount, 1);
  assert.deepEqual(result.issues.map(issue => issue.id).sort(), [
    "documentation:data:generic-name",
    "performance:user_id:missing-index",
    "schema:created_at:missing-created-default",
    "schema:missing-primary-key",
    "schema:updated_at:updated-at-maintenance",
    "schema:user_id:missing-foreign-key",
  ]);
  assert.match(getIssue(result, "performance:user_id:missing-index").sql, /CREATE INDEX/);
});

test("sample profiles the same first 1000 rows with native collation and no data fixes", t => {
  const statements = [];
  const db = new Database(":memory:", { verbose: sql => statements.push(sql) });
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE "odd"" contacts" (
      id INTEGER PRIMARY KEY, email TEXT COLLATE NOCASE, username TEXT,
      "note""s" TEXT, user_id INTEGER, status TEXT, copy TEXT AS (username)
    );
    CREATE INDEX reverse_email ON "odd"" contacts"(email DESC);
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq WHERE n < 1001)
    INSERT INTO "odd"" contacts" (id, email, username, "note""s", user_id, status)
    SELECT n, CASE n WHEN 1 THEN 'One' WHEN 2 THEN 'one' WHEN 1001 THEN 'ONE' ELSE n END,
      CASE n WHEN 1001 THEN 1 ELSE n END,
      CASE n WHEN 1 THEN ' ' WHEN 1001 THEN 'outside' END, 1, n % 2 FROM seq;
    PRAGMA query_only = ON;
  `);
  statements.length = 0;
  const progress = [];
  const result = analyzeTable(db, 'odd" contacts', { sample: true, onProgress: event => progress.push(event) });
  const reads = statements.filter(sql => /FROM main\."odd"" contacts"/i.test(sql));
  assert.ok(reads.length);
  for (const sql of reads) assert.match(sql, /LIMIT 1000\b/);
  assert.doesNotMatch(statements.join("\n"), /COUNT\(\*\) AS count FROM "odd"" contacts"/i);
  assert.equal(result.scope, "sample");
  assert.equal(result.canAnalyze, true);
  assert.equal(result.rowCount, 1000);
  assert.equal(result.score, null);
  assert.equal(new Date(result.analyzedAt).toISOString(), result.analyzedAt);
  const names = ["id", "email", "username", 'note"s', "user_id", "status"];
  assert.deepEqual(progress, [names[0], ...names].map((columnName, completed) => ({
    completed, total: names.length, columnName,
  })));
  assert.deepEqual(result.columnProfiles.map(profile => profile.name), names);
  const [id, email, username, notes] = result.columnProfiles;
  assert.equal(id.maxValue, 1000);
  assert.equal(email.distinctCount, 999);
  assert.equal(email.duplicateValues[0].count, 2);
  assert.equal(username.distinctCount, 1000);
  assert.equal(notes.nullCount, 999);
  assert.equal(notes.emptyStringCount, 1);
  for (const id of [
    "data-quality:email:duplicate-values", 'data-quality:note"s:mostly-null',
    'data-quality:note"s:empty-strings', "constraints:status:check-constraint",
  ]) {
    const issue = getIssue(result, id);
    assert.match(issue.evidence, /sample of 1000 rows/i);
    assert.equal(issue.sql, undefined);
    assert.equal(issue.fixAvailable, false);
  }
  assert.ok(!result.issues.some(issue => /missing-unique-index|nullable-required/.test(issue.id)));
  assert.equal(getIssue(result, "performance:user_id:missing-index").fixAvailable, true);

  const full = analyzeTable(db, 'odd" contacts');
  assert.equal(full.scope, "full");
  assert.equal(full.rowCount, 1001);
  assert.equal(full.score, calculateScore(full.issues));
  assert.ok(getIssue(full, "data-quality:username:duplicate-values"));
  assert.ok(getIssue(full, "constraints:username:nullable-required"));
});

test("WITHOUT ROWID samples use the same composite key order across covering and unindexed columns", () => {
  withDatabase(db => {
    db.exec(`
      CREATE TABLE contacts (
        "org""name" TEXT, id INTEGER, email TEXT, note TEXT,
        PRIMARY KEY ("org""name" COLLATE NOCASE, id DESC)
      ) WITHOUT ROWID;
      CREATE INDEX by_email ON contacts(email ASC);
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq WHERE n < 1001)
      INSERT INTO contacts SELECT
        CASE n % 2 WHEN 1 THEN 'A' ELSE 'a' END, n,
        CASE WHEN n > 1 THEN printf('%04d', n) END,
        CASE WHEN n > 1 THEN 'present' END
      FROM seq;
    `);
    const sample = analyzeTable(db, "contacts", { sample: true });
    const [, id, email, note] = sample.columnProfiles;
    // The primary key orders 1001 down to 2. The secondary index starts with the excluded NULL.
    assert.equal(sample.rowCount, 1000);
    assert.equal(id.minValue, 2);
    assert.equal(id.maxValue, 1001);
    assert.equal(email.nullCount, 0);
    assert.equal(note.nullCount, 0);
  });
});

test("short samples count only available rows and full analysis reports completed columns", () => {
  withDatabase(db => {
    db.exec(`
      CREATE TABLE people (id INTEGER PRIMARY KEY, email TEXT) WITHOUT ROWID;
      INSERT INTO people VALUES (1, 'one'), (2, 'two');
    `);
    const sample = analyzeTable(db, "people", { sample: true });
    assert.equal(sample.rowCount, 2);
    assert.equal(getIssue(sample, "constraints:email:missing-unique-index"), undefined);
    const progress = [];
    const full = analyzeTable(db, "people", { onProgress: event => progress.push(event) });
    assert.deepEqual(progress.map(event => event.completed), [0, 1, 2]);
    assert.doesNotMatch(getIssue(full, "constraints:email:missing-unique-index").explanation, /sample/i);
  });
});

test("table advisor reports a missing primary key", () => {
  withDatabase((db) => {
    db.exec("CREATE TABLE events (name TEXT)");

    const result = analyzeTable(db, "events");
    const issue = getIssue(result, "schema:missing-primary-key");

    assert.equal(issue?.severity, "critical");
    assert.equal(issue?.category, "schema");
    assert.equal(issue?.risk, "high");
  });
});

test("table advisor suggests a unique index for unique email values", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
      INSERT INTO users (email) VALUES ('a@example.com'), ('b@example.com');
    `);

    const result = analyzeTable(db, "users");
    const issue = getIssue(result, "constraints:email:missing-unique-index");

    assert.equal(issue?.severity, "warning");
    assert.match(issue?.sql ?? "", /CREATE UNIQUE INDEX/);
    assert.match(issue?.sql ?? "", /"email"/);
    assert.match(issue?.sql ?? "", /^BEGIN TRANSACTION;/);
    assert.equal(issue?.fixAvailable, true);
    assert.equal(issue?.queryOrigin, "Generated by Advisor");
    assert.deepEqual(issue?.affectedObjects.columns, ["email"]);
    assert.ok(issue?.warnings.some((warning) => /database schema/i.test(warning)));

    db.exec(issue.sql);
    db.exec(issue.sql);
    assert.ok(
      db.prepare("PRAGMA index_list(\"users\")").all().some((index) => index.name === "idx_users_email_unique")
    );
  });
});

test("table advisor reports duplicate emails without suggesting a unique index", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
      INSERT INTO users (email) VALUES ('a@example.com'), ('a@example.com'), ('b@example.com');
    `);

    const result = analyzeTable(db, "users");

    assert.ok(getIssue(result, "data-quality:email:duplicate-values"));
    assert.equal(getIssue(result, "constraints:email:missing-unique-index"), undefined);
  });
});

test("table advisor does not present an observed enum as an executable CHECK migration", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE tasks (id INTEGER PRIMARY KEY, status TEXT NOT NULL);
      INSERT INTO tasks (status) VALUES ('open'), ('closed'), ('open');
    `);

    const result = analyzeTable(db, "tasks");
    const issue = getIssue(result, "constraints:status:check-constraint");

    assert.equal(issue?.severity, "info");
    assert.equal(issue?.risk, "high");
    assert.equal(issue?.fixAvailable, false);
    assert.equal(issue?.sql, undefined);
    assert.match(issue?.fixUnavailableReason ?? "", /Observed values do not prove/);
  });
});

test("table advisor suggests an index for foreign-key-like columns", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE comments (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, body TEXT);
      INSERT INTO comments (user_id, body) VALUES (1, 'one'), (2, 'two');
    `);

    const result = analyzeTable(db, "comments");
    const issue = getIssue(result, "performance:user_id:missing-index");

    assert.equal(issue?.severity, "warning");
    assert.equal(issue?.risk, "low");
    assert.match(issue?.sql ?? "", /CREATE INDEX/);
    db.exec(issue.sql);
  });
});

test("table advisor explains why created_at default changes need a complete rebuild", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE notes (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL);
      INSERT INTO notes (created_at) VALUES ('2026-06-28T10:00:00Z');
    `);

    const result = analyzeTable(db, "notes");
    const issue = getIssue(result, "schema:created_at:missing-created-default");

    assert.equal(issue?.severity, "warning");
    assert.equal(issue?.fixAvailable, false);
    assert.equal(issue?.sql, undefined);
    assert.match(issue?.fixUnavailableReason ?? "", /complete rebuild/);
  });
});

test("table advisor detects empty text strings", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE contacts (id INTEGER PRIMARY KEY, email TEXT);
      INSERT INTO contacts (email) VALUES (''), ('a@example.com');
    `);

    const result = analyzeTable(db, "contacts");
    const issue = getIssue(result, "data-quality:email:empty-strings");

    assert.equal(issue?.severity, "critical");
    assert.equal(issue?.destructive, true);
    assert.equal(issue?.backupRecommended, true);
    assert.match(issue?.sql ?? "", /UPDATE/);
    assert.match(issue?.sql ?? "", /NULL/);
    db.exec(issue.sql);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM contacts WHERE email IS NULL").get().count, 1);
  });
});

test("table advisor does not suggest NULL cleanup for a NOT NULL column", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE contacts (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
      INSERT INTO contacts (email) VALUES (''), ('a@example.com');
    `);

    const issue = getIssue(analyzeTable(db, "contacts"), "data-quality:email:empty-strings");

    assert.equal(issue?.fixAvailable, false);
    assert.equal(issue?.sql, undefined);
    assert.match(issue?.fixUnavailableReason ?? "", /NOT NULL/);
  });
});

test("table advisor does not suggest cleanup that could violate CHECK constraints", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE contacts (
        id INTEGER PRIMARY KEY,
        email TEXT CHECK(email IS NOT NULL)
      );
      INSERT INTO contacts (email) VALUES (''), ('a@example.com');
    `);

    const issue = getIssue(analyzeTable(db, "contacts"), "data-quality:email:empty-strings");

    assert.equal(issue?.fixAvailable, false);
    assert.match(issue?.fixUnavailableReason ?? "", /CHECK constraints/);
  });
});

test("table advisor does not suggest cleanup with unexplained trigger side effects", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE contacts (id INTEGER PRIMARY KEY, email TEXT);
      CREATE TABLE contact_audit (contact_id INTEGER);
      CREATE TRIGGER audit_contacts AFTER UPDATE ON contacts
      BEGIN
        INSERT INTO contact_audit (contact_id) VALUES (NEW.id);
      END;
      INSERT INTO contacts (email) VALUES (''), ('a@example.com');
    `);

    const issue = getIssue(analyzeTable(db, "contacts"), "data-quality:email:empty-strings");

    assert.equal(issue?.fixAvailable, false);
    assert.match(issue?.fixUnavailableReason ?? "", /trigger/i);
  });
});

test("table advisor avoids schema-wide index name collisions", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE archived_comments (id INTEGER PRIMARY KEY, user_id INTEGER);
      CREATE INDEX idx_comments_user_id ON archived_comments(user_id);
      CREATE TABLE comments (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL);
      INSERT INTO comments (user_id) VALUES (1), (2);
    `);

    const issue = getIssue(analyzeTable(db, "comments"), "performance:user_id:missing-index");

    assert.match(issue?.sql ?? "", /"idx_comments_user_id_2"/);
    assert.deepEqual(issue?.affectedObjects.indexes, ["idx_comments_user_id_2"]);
    db.exec(issue.sql);
  });
});

test("table advisor quotes unusual schema identifiers in executable fixes", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE "order"" items" (
        "id" INTEGER PRIMARY KEY,
        "user""_id" INTEGER NOT NULL
      );
      INSERT INTO "order"" items" ("user""_id") VALUES (1), (2);
    `);

    const issue = getIssue(
      analyzeTable(db, 'order" items'),
      'performance:user"_id:missing-index'
    );

    assert.equal(issue?.fixAvailable, true);
    assert.match(issue?.sql ?? "", /ON "order"" items" \("user""_id"\)/);
    db.exec(issue.sql);
  });
});

test("table advisor emits a complete, idempotent updated_at trigger transaction", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE notes (
        id INTEGER PRIMARY KEY,
        body TEXT,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO notes (body) VALUES ('before');
    `);

    const issue = getIssue(analyzeTable(db, "notes"), "schema:updated_at:updated-at-maintenance");

    assert.equal(issue?.fixAvailable, true);
    assert.equal(issue?.destructive, false);
    assert.match(issue?.sql ?? "", /^BEGIN TRANSACTION;/);
    assert.match(issue?.sql ?? "", /CREATE TRIGGER IF NOT EXISTS/);
    db.exec(issue.sql);
    db.exec(issue.sql);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'trigger'").get().count,
      1
    );
  });
});

test("table advisor respects existing triggers when considering updated_at maintenance", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE notes (
        id INTEGER PRIMARY KEY,
        body TEXT,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TRIGGER existing_notes_trigger AFTER UPDATE ON notes BEGIN SELECT 1; END;
    `);

    const issue = getIssue(analyzeTable(db, "notes"), "schema:updated_at:updated-at-maintenance");

    assert.equal(issue?.fixAvailable, false);
    assert.equal(issue?.sql, undefined);
    assert.match(issue?.fixUnavailableReason ?? "", /Existing triggers/);
  });
});

test("table advisor protects internal SQLite tables", () => {
  withDatabase((db) => {
    db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)");
    const result = analyzeTable(db, "sqlite_sequence");

    assert.equal(result.canAnalyze, false);
    assert.equal(result.scope, "schema");
    assert.deepEqual(analyzeTableSchema(db, "sqlite_sequence"), result);
    assert.deepEqual(analyzeTable(db, "sqlite_sequence", { sample: true, onProgress: assert.fail }), result);
    assert.equal(result.issues.length, 1);
    assert.equal(result.issues[0].fixAvailable, false);
    assert.equal(result.issues[0].sql, undefined);
    assert.match(result.issues[0].fixUnavailableReason, /never generates changes/i);
  });
});

test("table advisor score uses deterministic penalties", () => {
  const score = calculateScore([
    { severity: "critical" },
    { severity: "warning" },
    { severity: "info" },
  ]);

  assert.equal(score, 70);
});

test("table advisor exposes safe SQLite identifier quoting", () => {
  assert.equal(quoteIdentifier('we"ird'), '"we""ird"');
});

test("table advisor does not recommend a unique index that already exists", () => {
  withDatabase((db) => {
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
      CREATE UNIQUE INDEX idx_users_email_unique ON users (email);
      INSERT INTO users (email) VALUES ('a@example.com'), ('b@example.com');
    `);

    const result = new TableAdvisorService().analyzeTable(db, "users");

    assert.equal(getIssue(result, "constraints:email:missing-unique-index"), undefined);
  });
});
