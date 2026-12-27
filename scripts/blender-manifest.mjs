// Check the managed pack by default. Only --write updates its manifest.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--write")) {
  throw new Error("Usage: node scripts/blender-manifest.mjs [--write]");
}

const root = fileURLToPath(new URL("../skills/instafy-blender", import.meta.url));
const filename = ".instafy-pack.json";
const entry = "scripts/blender.mjs";
if (!lstatSync(root).isDirectory()) throw new Error("Expected a Blender pack directory");
const names = [];
const folders = [""];
for (const folder of folders) {
  for (const item of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = folder + item.name;
    if (item.isDirectory()) folders.push(path + "/");
    else if (!item.isFile()) throw new Error(`Unsupported pack entry: ${path}`);
    else if (path !== filename) names.push(path);
  }
}
for (const required of ["SKILL.md", entry, "scripts/scene.py", "scripts/author.py", "scripts/client.mjs"]) {
  if (!names.includes(required)) throw new Error(`Missing ${required}`);
}

// Instafy hashes NUL-delimited paths and contents in UTF-8 byte order.
const hash = createHash("sha256");
let bytes = 0;
for (const name of names.map(path => Buffer.from(path)).sort(Buffer.compare)) {
  const content = readFileSync(join(root, name.toString()));
  bytes += content.length;
  hash.update(name).update("\0").update(content).update("\0");
}
if (names.length > 256 || bytes > 8 * 1024 * 1024) throw new Error("Pack exceeds Instafy limits");

const manifest = {
  schema: 1,
  name: "instafy-blender",
  version: "0.8.0",
  tools: { blender: "4.3.2" },
  description: "Create editable models with Blender Python or measured parts, refine designs from photos, size for AR and undo edits.",
  license: "AGPL-3.0-only",
  settings: [],
  writes: [],
  skill: "SKILL.md",
  entry,
  bin: { "blend-scene": entry, "scene-edit": entry },
  engines: { node: ">=22" },
  env: ["BLENDER_BIN"],
  activity: {
    "blend-scene": {
      doctor: { live: "Checking Blender", role: "quiet" },
      bpy: { live: "Modeling in Blender", done: "saved the model", role: "outcome", when: "success" },
      build: { live: "Building the model", done: "created the model", role: "outcome", when: "success" },
      revise: { live: "Revising the model", done: "updated the model", role: "outcome", when: "success" },
      undo: { live: "Restoring the previous model", done: "restored the previous model", role: "outcome", when: "success" },
    },
    "scene-edit": {
      "part-scope": { live: "Checking related parts", role: "quiet" },
      "repeat-size": { live: "Checking remaining parts", role: "quiet" },
      "change-part": { live: "Editing the selection", done: "edited the selection", role: "outcome", when: "success" },
      "recolor-part": { live: "Recoloring the selected part", done: "recolored the selected part", role: "outcome", when: "success" },
    },
  },
  files: names.length,
  bytes,
  tree_sha256: hash.digest("hex"),
};
const file = join(root, filename);
const expected = JSON.stringify(manifest, null, 2) + "\n";
if (args.length) writeFileSync(file, expected);
else if (readFileSync(file, "utf8") !== expected) {
  throw new Error("Stale Blender manifest. Run node scripts/blender-manifest.mjs --write");
}
console.log(manifest.name, manifest.version, manifest.tree_sha256);
