import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import YAML from "yaml";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const sourcePath = resolve(repositoryRoot, "api/openapi.yaml");
const targetPath = resolve(repositoryRoot, "api/openapi.json");
const source = await readFile(sourcePath, "utf8");
const document = YAML.parse(source);

await writeFile(targetPath, `${JSON.stringify(document, null, 2)}\n`);
