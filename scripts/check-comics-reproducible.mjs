// Runs `npm run sync:comics` twice and compares the SHA-256 of every generated Comics file.
// Needs network access to GitHub (set GITHUB_TOKEN if the anonymous API limit is reached).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const GENERATED = ["src/Batcave", "src/ReadComicsOnline", "src/utils/mmrcms"];

async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).replaceAll("\\", "/"))
    .sort();
}

async function snapshot() {
  const hashes = new Map();
  for (const directory of GENERATED) {
    for (const path of await files(directory)) {
      hashes.set(
        path,
        createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
      );
    }
  }
  return hashes;
}

function sync() {
  const result = spawnSync("npm", ["run", "--silent", "sync:comics"], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

sync();
const first = await snapshot();
sync();
const second = await snapshot();

const changed = [...new Set([...first.keys(), ...second.keys()])].filter(
  (path) => first.get(path) !== second.get(path),
);
if (changed.length) {
  console.error(`Generated Comics differ between two syncs:\n${changed.join("\n")}`);
  process.exit(1);
}
for (const [path, hash] of first) console.log(`${hash}  ${path}`);
console.log(`${first.size} generated files identical across two syncs.`);
