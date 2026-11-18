#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(new URL("../web/package.json", import.meta.url));
const YAML = require("yaml");
const source = await readFile(new URL("../api/openapi.yaml", import.meta.url), "utf8");
const actual = await readFile(new URL("../api/openapi.json", import.meta.url), "utf8");
const expected = `${JSON.stringify(YAML.parse(source), null, 2)}\n`;
if (actual !== expected) {
  console.error("Generated OpenAPI JSON is stale. Run ./scripts/generate-openapi.sh.");
  process.exitCode = 1;
} else {
  console.log("Generated OpenAPI JSON is current.");
}
