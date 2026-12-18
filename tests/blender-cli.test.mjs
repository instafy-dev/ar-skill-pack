import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the runtime can discover the Blender CLI without a tool or a working cache", (t) => {
  const skill = realpathSync(fileURLToPath(new URL("../skills/instafy-blender", import.meta.url)));
  const cwd = mkdtempSync(join(tmpdir(), "blender-help-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const run = (flag) => execFileSync(process.execPath, [join(skill, "scripts/blender.mjs"), flag], {
    cwd,
    env: { BLENDER_BIN: join(cwd, "missing"), INSTAFY_CACHE_DIR: cwd },
    encoding: "utf8",
    timeout: 5000,
  }).trim();
  assert.equal(run("--pack-dir"), skill);
  const help = run("--help");
  assert.match(help, /blend-scene build/);
  assert.match(help, /scene-edit recolor-part/);
  assert.equal(run("-h"), help);
  assert.deepEqual(readdirSync(cwd), []);
});
