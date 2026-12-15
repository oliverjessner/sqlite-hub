const { ValidationError } = require("../../utils/errors");

// Only top-level tokens count. A comment, quoted literal or trigger body may
// mention BEGIN or COMMIT without changing the transaction boundary.
function skipSqlComments(sql) {
  let rest = sql.trimStart();
  while (rest.startsWith("--") || rest.startsWith("/*")) {
    const end = rest.startsWith("--") ? "\n" : "*/";
    const index = rest.indexOf(end, 2);
    if (index === -1) return "";
    rest = rest.slice(index + end.length).trimStart();
  }
  return rest;
}

function getFirstKeyword(statement) {
  return skipSqlComments(statement).match(/^[A-Za-z_]+/)?.[0].toUpperCase() ?? "";
}

function splitSqlStatements(sql) {
  if (sql.includes("\0")) {
    throw new ValidationError("SQL text cannot contain a NUL character.");
  }
  const statements = [];
  let current = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inBracket = false;
  let inLineComment = false;
  let inBlockComment = false;
  let token = "";
  let recentTokens = [];
  let inTrigger = false;
  let blockDepth = 0;

  function pushToken() {
    if (!token) {
      return;
    }

    const upperToken = token.toUpperCase();
    recentTokens.push(upperToken);
    recentTokens = recentTokens.slice(-4);

    const looksLikeCreateTrigger =
      upperToken === "TRIGGER" &&
      recentTokens.includes("CREATE");

    if (looksLikeCreateTrigger) {
      inTrigger = true;
    }

    if (inTrigger) {
      if (upperToken === "BEGIN" || upperToken === "CASE") {
        blockDepth += 1;
      } else if (upperToken === "END" && blockDepth > 0) {
        blockDepth -= 1;
      }
    }

    token = "";
  }

  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index];
    const nextChar = sql[index + 1];

    current += char;

    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false;
      }
      continue;
    }

    if (inBlockComment) {
      if (char === "*" && nextChar === "/") {
        current += nextChar;
        index += 1;
        inBlockComment = false;
      }
      continue;
    }

    if (!inSingleQuote && !inDoubleQuote && !inBacktick && !inBracket) {
      if (char === "-" && nextChar === "-") {
        pushToken();
        inLineComment = true;
        continue;
      }

      if (char === "/" && nextChar === "*") {
        pushToken();
        current += nextChar;
        index += 1;
        inBlockComment = true;
        continue;
      }
    }

    if (char === "'" && !inDoubleQuote && !inBacktick && !inBracket) {
      inSingleQuote = !inSingleQuote;
      pushToken();
      continue;
    }

    if (char === '"' && !inSingleQuote && !inBacktick && !inBracket) {
      inDoubleQuote = !inDoubleQuote;
      pushToken();
      continue;
    }

    if (char === "`" && !inSingleQuote && !inDoubleQuote && !inBracket) {
      inBacktick = !inBacktick;
      pushToken();
      continue;
    }

    if (char === "[" && !inSingleQuote && !inDoubleQuote && !inBacktick) {
      inBracket = true;
      pushToken();
      continue;
    }

    if (char === "]" && inBracket) {
      inBracket = false;
      pushToken();
      continue;
    }

    if (inSingleQuote || inDoubleQuote || inBacktick || inBracket) {
      continue;
    }

    if (/[A-Za-z_]/.test(char)) {
      token += char;
      continue;
    }

    if (token) {
      pushToken();
    }

    if (char === ";") {
      if (!inTrigger || blockDepth === 0) {
        const statement = current.trim();
        if (statement) {
          statements.push(statement);
        }
        current = "";
        token = "";
        recentTokens = [];
        inTrigger = false;
        blockDepth = 0;
      }
    }
  }

  if (token) {
    pushToken();
  }

  if (current.trim()) {
    statements.push(current.trim());
  }

  // Invalid statements must reach SQLite so a syntax error rolls back earlier writes.
  return statements.filter((statement) => {
    const body = skipSqlComments(statement);
    return body && body !== ";";
  });
}

module.exports = { getFirstKeyword, skipSqlComments, splitSqlStatements };
