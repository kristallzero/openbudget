const { spawnSync } = require("node:child_process");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { defaultServer, serverOrigin } = require("../boundary.cjs");

const root = join(__dirname, "..");
const output = join(root, "build");
const server = process.env.OPENBUDGET_DEFAULT_SERVER || defaultServer;
mkdirSync(output, { recursive: true });
writeFileSync(join(output, "default-server.json"), JSON.stringify({ server: serverOrigin(server) }));

const result = spawnSync(
  process.execPath,
  [require.resolve("electron-builder/cli.js"), "--publish", "never", ...process.argv.slice(2)],
  { cwd: root, stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
