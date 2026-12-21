import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "../skills/instafy-ar/scripts/geometry.mjs";
import { encode } from "../skills/instafy-ar/scripts/glb.mjs";
import { captureParent } from "../skills/instafy-blender/scripts/undo.mjs";

const cli = fileURLToPath(new URL("../skills/instafy-blender/scripts/blender.mjs", import.meta.url));
const blob = b => createHash("sha1").update("blob " + b.length + "\0").update(b).digest("hex");

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "blender-undo-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const file = name => join(cwd, name);
  const read = name => readFileSync(file(name));
  const write = (name, data) => writeFileSync(file(name), data);
  function save(stem, width, color, previous) {
    const glb = encode(build({ objects: [{ name: "Rim", shape: "box", size: [width/1000, .01, .01], color }] }));
    // Opaque scene bytes and no installed Blender. Undo must never run the source.
    const blend = Buffer.from("source " + stem);
    const record = {
      blender: "4.3.2", sizeMmXYZ: [width, 10, 10], parts: [{ name: "Rim", nodeIndex: 0 }],
      blend: { path: stem + ".blend", bytes: blend.length, blob: blob(blend) },
      glb: { path: stem + ".glb", bytes: glb.length, blob: blob(glb) },
      ...(previous && {
        parentBlob: previous.blend.blob,
        parentRecordBlob: blob(read(previous.glb.path.slice(0, -4) + ".scene.json")),
        selection: { name: "Rim", nodeIndex: 0, blob: previous.glb.blob },
      }),
    };
    write(record.glb.path, glb);
    write(record.blend.path, blend);
    write(stem + ".scene.json", JSON.stringify(record));
    return record;
  }
  const initial = save("initial", 10, "#BBBBBB");
  const larger = save("larger", 12, "#BBBBBB", initial);
  const gold = save("gold", 12, "#FFD700", larger);
  const args = ["gold.glb", gold.glb.blob, blob(read("gold.scene.json")), "larger.glb", "restored"];
  function undo(values, error) {
    const p = spawnSync(process.execPath, [cli, "undo", ...values], {
      cwd, env: { BLENDER_BIN: file("missing") }, encoding: "utf8", timeout: 5000,
    });
    assert.equal(p.status, error ? 1 : 0, p.stderr);
    if (error) assert.match(p.stderr, error);
    else return JSON.parse(p.stdout);
  }
  return { file, read, write, args, undo, initial, larger, gold };
}

test("manual scene saves and missing or stale previews cannot claim the old record as parent", t => {
  const { read, write, args, gold, larger } = fixture(t);
  const capture = (source = gold.blend.blob) => captureParent("gold.blend", source, { input: read, hash: blob });
  assert.equal(capture(), args[2]);
  write("gold.blend", "manual revision");
  assert.equal(capture(blob(read("gold.blend"))), undefined);
  write("gold.glb", read(larger.glb.path));
  assert.equal(capture(), undefined);
  assert.equal(captureParent("missing.blend", gold.blend.blob, { input: read, hash: blob }), undefined);
});

test("undo preserves the resize, discards the stale selection and can step back again", t => {
  const { undo, args, initial, larger, gold, read } = fixture(t);
  const restored = undo(args);
  assert.deepEqual(restored, JSON.parse(read("restored.scene.json")));
  assert.equal(restored.undoOf, gold.blend.blob);
  assert.equal(restored.undoOfRecordBlob, args[2]);
  assert.equal(restored.parentBlob, initial.blend.blob);
  assert.equal(restored.selection, undefined);
  assert.deepEqual(restored.sizeMmXYZ, larger.sizeMmXYZ);
  for (const ext of ["blend", "glb"]) {
    assert.equal(restored[ext].path, "restored." + ext);
    assert.deepEqual(read(restored[ext].path), read(larger[ext].path));
    assert.equal(blob(read(gold[ext].path)), gold[ext].blob);
  }
  const first = undo(["restored.glb", restored.glb.blob, blob(read("restored.scene.json")), "initial.glb", "first"]);
  assert.deepEqual(read(first.glb.path), read(initial.glb.path));
  assert.equal(first.parentBlob, undefined);
});

test("undo rejects stale inputs, unrelated parents and changed previews, sources or records", t => {
  const { file, read, write, args, undo, initial } = fixture(t);
  undo(args.with(1, initial.glb.blob), /Preview changed/);
  undo(args.with(3, "initial.glb"), /record changed/);
  for (const stem of ["gold", "larger"]) {
    for (const ext of ["glb", "blend", "scene.json"]) {
      const name = stem + "." + ext;
      const before = read(name);
      write(name, read("initial." + ext));
      undo(args, /saved record|record changed/);
      write(name, before);
    }
  }
  assert(!existsSync(file("restored.glb")));
});

test("unlinked, malformed and misdirected history cannot restore another model", t => {
  const { file, write, args, undo, gold, initial } = fixture(t);
  const bad = (patch, pattern) => {
    const record = Buffer.from(JSON.stringify({ ...gold, ...patch }));
    write("gold.scene.json", record);
    undo(args.with(2, blob(record)), pattern);
  };
  bad({ parentRecordBlob: undefined }, /No verified/);
  bad({ parentBlob: initial.blend.blob }, /previous revision/);
  bad({ selection: { blob: initial.glb.blob } }, /previous revision/);
  bad({ parts: [{ name: "Wrong", nodeIndex: 0 }] }, /saved record/);
  bad({ blend: { ...gold.blend, path: "../outside.blend" } }, /saved record/);
  assert(!existsSync(file("restored.blend")));
});

test("undo rejects links and rolls back a partially published trio on a collision", t => {
  const { file, read, write, args, undo } = fixture(t);
  undo(args.with(4, "../escape"), /Use undo/);
  write("restored.scene.json", "keep");
  undo(args, /already exists/);
  assert.equal(read("restored.scene.json").toString(), "keep");
  for (const ext of ["blend", "glb"]) assert(!existsSync(file("restored." + ext)));
  write("source", read("larger.blend"));
  rmSync(file("larger.blend"));
  symlinkSync(file("source"), file("larger.blend"));
  undo(args, /regular file|link/);
});
