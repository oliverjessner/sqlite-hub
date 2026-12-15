const { once } = require("node:events");
const { LOOPBACK_HOST, listenOnLoopback } = require("../middleware/localRequestSecurity");
const { version } = require("../../package.json");

const DEFAULT_HOST = LOOPBACK_HOST;
const DEFAULT_PORT = 4173;

function parsePortArgument(argv = process.argv.slice(2)) {
  for (const [index, argument] of argv.entries()) {
    if (argument.startsWith("--port=")) return argument.slice("--port=".length);
    if (argument === "--port") return argv[index + 1];
  }
  return undefined;
}

function resolvePort(value = process.env.PORT ?? parsePortArgument()) {
  if (value === undefined || value === null || value === "") return DEFAULT_PORT;

  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${value}`);
  }
  return port;
}

async function listen(app, port) {
  const server = listenOnLoopback(app, port);
  await once(server, "listening");
  const listeningPort = server.address().port;
  const url = `http://${DEFAULT_HOST}:${listeningPort}`;

  console.log(`SQLite Hub url: ${url} Version: ${version}`);
  return { port: listeningPort, server, url };
}

module.exports = { DEFAULT_HOST, DEFAULT_PORT, parsePortArgument, resolvePort, listen };
