import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("importing the skill does not declare a setup job before the first Blender request", () => {
  const guide = readFileSync(new URL("../skills/instafy-blender/SKILL.md", import.meta.url), "utf8");
  // Instafy runs the Getting started section immediately on an import with --start.
  assert.doesNotMatch(guide, /^## Getting started\s*$/im);
  const keywords = guide.split("\n---\n", 1)[0].match(/^routing_keywords: (.+)$/m)?.[1].split(/,\s*/);
  for (const phrase of ["editable 3D model", "3D model from a photo", "3D model from photos", "turned part", "scene-edit", "blend-scene"]) {
    assert.ok(keywords?.includes(phrase), `Missing routing keyword: ${phrase}`);
  }
  assert.match(guide, /blender\.mjs --project-cache build/);
});

test("the managed skill fits in an Instafy space with its runtime note and marker", () => {
  const skill = new URL("../skills/instafy-blender/", import.meta.url);
  const guide = readFileSync(new URL("SKILL.md", skill), "utf8");
  // runtime_pack_files.rs skips the entire space skill above 12,000 bytes.
  assert(Buffer.byteLength(guide) + 512 <= 12000);
  for (const [, path] of guide.matchAll(/`(references\/[a-z-]+\.md)`/g)) {
    assert(readFileSync(new URL(path, skill), "utf8").length);
  }
});

test("the runtime can display every live label without dropping the pack's activity map", () => {
  const file = new URL("../skills/instafy-blender/.instafy-pack.json", import.meta.url);
  const { activity } = JSON.parse(readFileSync(file, "utf8"));
  for (const commands of Object.values(activity)) {
    for (const { live } of Object.values(commands)) assert.ok([...live].length <= 40, live);
  }
});

test("the runtime can discover the Blender CLI without a tool or a working cache", (t) => {
  const skill = realpathSync(fileURLToPath(new URL("../skills/instafy-blender", import.meta.url)));
  const cwd = mkdtempSync(join(tmpdir(), "blender-help-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const run = (...args) => execFileSync(process.execPath, [join(skill, "scripts/blender.mjs"), ...args], {
    cwd,
    env: { BLENDER_BIN: join(cwd, "missing"), INSTAFY_CACHE_DIR: cwd },
    encoding: "utf8",
    timeout: 5000,
  }).trim();
  assert.equal(run("--pack-dir"), skill);
  const help = run("--help");
  assert.match(help, /blend-scene build/);
  assert.match(help, /blend-scene bpy/);
  assert.match(help, /--project-cache/);
  assert.match(help, /scene-edit recolor-part/);
  assert.match(help, /scene-edit change-part/);
  assert.match(help, /scene-edit part-scope/);
  assert.match(help, /scene-edit repeat-size/);
  assert.match(help, /blend-scene undo/);
  assert.match(help, /sizeFactor/);
  assert.equal(run("-h"), help);
  const repeat = run("repeat-size", "--help");
  assert.ok(help.includes(repeat));
  assert.match(repeat, /^scene-edit repeat-size /);
  assert.match(repeat, /nextWrite.resize .*without scope/);
  assert.equal(run("repeat-size", "-h"), repeat);
  assert.deepEqual(readdirSync(cwd), []);
});

test("bpy validates bounded UTF-8 stdin before provisioning and takes no script path", (t) => {
  const cli = fileURLToPath(new URL("../skills/instafy-blender/scripts/blender.mjs", import.meta.url));
  const cwd = mkdtempSync(join(tmpdir(), "blender-input-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const error = (input, ...args) => {
    const result = spawnSync(process.execPath, [cli, "bpy", ...args, "model"], {
      input, cwd, env: { BLENDER_BIN: join(cwd, "missing") }, encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 1, result.stderr);
    return JSON.parse(result.stderr).error;
  };
  const limit = "#" + "é".repeat(32767) + "\n";
  assert.match(error(limit), /unavailable on this runtime/);
  assert.match(error(limit + "a"), /64 KiB/);
  assert.match(error(""), /nonempty/i);
  assert.match(error("pass\0"), /NUL/);
  assert.match(error(Buffer.from([0xff])), /UTF-8/i);
  assert.match(error("pass", "imported.py"), /help|arguments|stdin/i);
  assert.deepEqual(readdirSync(cwd), []);
});

test("publishing commands reject stems that would leave an unreadable scene record", () => {
  const cli = fileURLToPath(new URL("../skills/instafy-blender/scripts/blender.mjs", import.meta.url));
  const stem = "a".repeat(71);
  for (const args of [
    ["build", "design.json", stem],
    ["repeat-size", "current.glb", "id", "1", "record", "previous.glb", "change.json", stem],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /short output name/);
  }
});

test("project downloads require an import and respect an explicit Blender executable", (t) => {
  const skill = fileURLToPath(new URL("../skills/instafy-blender", import.meta.url));
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "blender-import-")));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const run = (folder, args) => {
    const result = spawnSync(process.execPath, [join(folder, "scripts/blender.mjs"), ...args], {
      cwd,
      env: { BLENDER_BIN: join(cwd, "missing") },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(result.status, 1, result.stderr);
    return JSON.parse(result.stderr).error;
  };
  assert.match(run(skill, ["--project-cache", "doctor"]), /root of a space/);
  const imported = join(cwd, ".agents/skills/instafy-blender");
  cpSync(skill, imported, { recursive: true });
  assert.match(run(imported, ["--project-cache", "doctor"]), /unavailable on this runtime/);
  assert.match(run(imported, ["doctor"]), /unavailable on this runtime/);
  assert.deepEqual(readdirSync(cwd), [".agents"]);
});
