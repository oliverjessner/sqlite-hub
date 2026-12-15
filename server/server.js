const { createRuntime } = require("./bootstrap/createRuntime");
const { DEFAULT_HOST, DEFAULT_PORT, parsePortArgument, resolvePort, listen } = require("./bootstrap/listen");

let runtime;

// The public app and services share one runtime, even across multiple HTTP listeners.
function getRuntime() {
  runtime ??= createRuntime();
  return runtime;
}

function startServer({ port } = {}) {
  const resolvedPort = resolvePort(port);
  return listen(getRuntime().app, resolvedPort);
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_HOST,
  DEFAULT_PORT,
  parsePortArgument,
  resolvePort,
  startServer,
  get app() { return getRuntime().app; },
  get appStateStore() { return getRuntime().services.appStateStore; },
  get apiTokenService() { return getRuntime().services.apiTokenService; },
  get chartImageService() { return getRuntime().services.chartImageService; },
  get connectionManager() { return getRuntime().services.connectionManager; },
  get databaseCommandService() { return getRuntime().services.databaseCommandService; },
};

// Node's CommonJS lexer needs a static list to expose getters as named ESM imports.
0 && (module.exports = { app, appStateStore, apiTokenService, chartImageService, connectionManager, databaseCommandService });
