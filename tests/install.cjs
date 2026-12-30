const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const manifest = require("../package.json");
const { wrappedFixture, secret } = require("./fixtures/wrapped.cjs");

test("the npm tarball installs with a working CLI, frontend and SQL worker", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-hub-install-"));
  const source = path.join(root, "source");
  const prefix = path.join(root, "prefix");
  const env = {
    ...process.env,
    HOME: root, USERPROFILE: root, APPDATA: root, XDG_STATE_HOME: root,
    npm_config_cache: path.join(root, "cache"),
    npm_config_userconfig: path.join(root, ".npmrc"),
  };
  const windows = process.platform === "win32";
  function npm(cwd, ...args) {
    const options = { cwd, env, encoding: "utf8", timeout: 240_000 };
    if (process.env.npm_execpath) {
      return execFileSync(process.execPath, [process.env.npm_execpath, ...args], options);
    }
    return execFileSync("npm", args, options);
  }

  let runtime;
  let server;
  try {
    // Let prepack generate the CSS from scratch without changing the checkout.
    const project = path.resolve(__dirname, "..");
    for (const file of ["package.json", "README.md", "LICENSE", ".npmignore", ...manifest.files]) {
      fs.cpSync(path.join(project, file), path.join(source, file), { recursive: true });
    }
    fs.rmSync(path.join(source, "frontend/styles/tailwind.generated.css"), { force: true });
    fs.symlinkSync(path.join(project, "node_modules"), path.join(source, "node_modules"), "junction");

    // npm 11 returns an array, npm 12 an object keyed by package name.
    const packages = JSON.parse(npm(source, "pack", "--pack-destination", root, "--json"));
    const packed = Array.isArray(packages) ? packages[0] : packages[manifest.name];
    assert.equal(packed.name, manifest.name);
    assert.equal(packed.version, manifest.version);
    npm(root, "install", "--global", "--prefix", prefix, "--omit=dev", "--no-fund", "--no-audit",
      path.join(root, packed.filename));

    const installed = path.join(prefix, windows ? "" : "lib", "node_modules", manifest.name);
    assert.equal(fs.existsSync(path.join(installed, "node_modules/playwright")), false);
    const bin = path.join(prefix, windows ? "sqlite-hub.cmd" : "bin/sqlite-hub");
    fs.accessSync(bin, fs.constants.X_OK);
    const args = windows ? [path.join(installed, manifest.bin["sqlite-hub"]), "--version"] : ["--version"];
    const version = execFileSync(windows ? process.execPath : bin, args, {
      cwd: root, encoding: "utf8", timeout: 15_000,
      env: {
        ...env,
        SQLITE_HUB_TEST_STATE_ROOT: root,
        NODE_OPTIONS: `--require="${path.join(__dirname, "fixtures/mcp-isolation.cjs")}"`,
      },
    });
    assert.equal(version.trim(), `SQLite Hub CLI version ${manifest.version}`);
    assert.equal(typeof require(installed).startServer, "function");

    // Install the tarball locally in an independent consumer. npx must find
    // this exact version without a global installation on PATH or a registry.
    const consumer = path.join(root, "consumer");
    fs.mkdirSync(consumer);
    fs.writeFileSync(path.join(consumer, "package.json"), '{"private":true}');
    npm(consumer, "install", "--offline", "--omit=dev", "--no-fund", "--no-audit", path.join(root, packed.filename));
    const fixture = wrappedFixture(root);
    function npx(...args) {
      const options = {
        cwd: consumer, encoding: "utf8", timeout: 15_000,
        env: {
          ...fixture.env, npm_config_cache: env.npm_config_cache,
          npm_config_userconfig: env.npm_config_userconfig, npm_config_offline: "true",
        },
      };
      if (process.env.npm_execpath) {
        const npxCli = path.join(path.dirname(process.env.npm_execpath), "npx-cli.js");
        return execFileSync(process.execPath, [npxCli, "sqlite-hub", ...args], options);
      }
      return execFileSync("npx", ["sqlite-hub", ...args], options);
    }
    const json = npx("wrapped", "--json");
    const summary = npx("scan");
    assert.deepEqual(JSON.parse(json), fixture.expected);
    assert.match(summary, /SQLite files: 2 · Without extension: 1/);
    assert.doesNotMatch(json + summary, new RegExp(secret));
    // --version may create a CLI log in an OS default app folder.
    assert.equal(npx("--version").trim(), version.trim());

    const { createRuntime } = require(path.join(installed, "server/bootstrap/createRuntime"));
    const { listen } = require(path.join(installed, "server/bootstrap/listen"));
    runtime = createRuntime({ appStateDbPath: path.join(root, "state.db") });
    const listener = await listen(runtime.app, 0);
    server = listener.server;
    async function request(route, body) {
      const response = await fetch(listener.url + route, {
        signal: AbortSignal.timeout(15_000),
        method: body ? "POST" : "GET",
        headers: body && { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 200, route);
      return response;
    }
    assert.match(await (await request("/")).text(), /<title>SQLite Hub<\/title>/);
    for (const route of [
      "/js/app.js", "/styles/tailwind.generated.css", "/vendor/material-symbols/outlined.css",
      "/js/lib/featureLibraries.js", "/vendor/echarts/dist/echarts.min.js",
      "/vendor/marked/lib/marked.umd.js", "/vendor/cytoscape/dist/cytoscape.esm.min.mjs",
    ]) {
      assert.ok((await (await request(route)).text()).length > 0, route);
    }
    await (await request("/api/connections/create", { path: path.join(root, "sample.db") })).json();
    const result = await (await request("/api/sql/execute", {
      sql: "CREATE TABLE items (id INTEGER); INSERT INTO items VALUES (42); SELECT sum(id) AS total FROM items;",
    })).json();
    assert.deepEqual(result.data.rows, [{ total: 42 }]);
    assert.ok(runtime.services.queryWorker.worker.threadId > 0);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await runtime?.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
