import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  mkdtempSync,
  rmSync,
  readFileSync as read,
  writeFileSync as write,
  copyFileSync,
  symlinkSync,
  existsSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
const skill = fileURLToPath(new URL("../skills/instafy-blender", import.meta.url));
const id = (b) =>
  createHash("sha1")
    .update("blob " + b.length + "\0")
    .update(b)
    .digest("hex");
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "blender-space-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const workspace = join(cwd, ".agents", "skills", "instafy-blender");
  cpSync(skill, workspace, { recursive: true });
  const cli = join(process.env.TEST_MANAGED_BLENDER ? "/opt/instafy/skill-packs/instafy-blender" : workspace, "scripts/blender.mjs");
  const call = (args, env = process.env) =>
    spawnSync(process.execPath, [cli, ...args], { env, cwd, timeout: 75000, encoding: "utf8" });
  const run = (...args) => {
    const a = call(args);
    assert.equal(a.status, 0, a.stderr);
    return JSON.parse(a.stdout);
  };
  const bad = (args, pattern) => {
    const a = call(args);
    assert.equal(a.status, 1, a.stderr);
    assert.match(a.stderr, pattern);
  };
  const file = (name) => join(cwd, name);
  const put = (name, data) => write(file(name), JSON.stringify(data));
  return { cwd, cli, call, run, bad, file, put };
}
// Check the actual exported meshes as well as Blender's scene record.
function preview(file, meta) {
  const buf = read(file(meta.glb.path));
  assert.equal(id(buf), meta.glb.blob);
  const gltf = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)));
  return Object.fromEntries(gltf.nodes.map((node) => {
    const primitive = gltf.meshes[node.mesh].primitives[0];
    return [node.name, {
      indices: gltf.accessors[primitive.indices].count,
      color: gltf.materials[primitive.material].pbrMetallicRoughness.baseColorFactor,
    }];
  }));
}
test("setup reports a missing installation and refuses a workspace executable", (t) => {
  const { call, file } = fixture(t);
  copyFileSync(process.execPath, file("blender"));
  for (const program of [file("missing"), file("blender"), "relative"]) {
    const a = call(["doctor"], { ...process.env, BLENDER_BIN: program });
    assert.equal(a.status, 1);
    assert.match(a.stderr, /unavailable on this runtime/);
  }
});
test("Blender creates editable, versioned models inside a space", (t) => {
  const { run, bad, file, put } = fixture(t);
  const health = run("doctor");
  assert(health.background && health.glb);
  assert.equal(health.runtime.platform, process.platform);
  assert.equal(health.runtime.architecture, process.arch);
  if (process.env.TEST_MANAGED_BLENDER) assert.equal(health.runtime.cache, "hit");
  else assert.match(health.runtime.executable, /^\//);
  copyFileSync(join(skill, "examples/radio.json"), file("radio.json"));
  copyFileSync(join(skill, "examples/teal.json"), file("teal.json"));
  const a = run("build", "radio.json", "radio");
  assert.deepEqual(a.sizeMmXYZ, [210, 89.975, 173.5]);
  assert.equal(a.parts.length, 50);
  assert.equal(a.blend.blob, id(read(file("radio.blend"))));
  const b = run("revise", "radio.blend", a.blend.blob, "teal.json", "second");
  assert.deepEqual(b.parts, a.parts);
  assert.deepEqual(b.sizeMmXYZ, a.sizeMmXYZ);
  assert.notEqual(b.glb.blob, a.glb.blob);
  assert.equal(b.parentBlob, a.blend.blob);
  assert.equal(a.blend.blob, id(read(file("radio.blend"))));
  bad(["revise", "second.blend", a.blend.blob, "teal.json", "stale"], /Scene changed/);
  assert(!existsSync(file("stale.blend")));
  put("unknown.json", { changes: [{ name: "Dial", color: "#123456" }] });
  bad(["revise", "radio.blend", a.blend.blob, "unknown.json", "wrong"], /existing part/);
  assert(!existsSync(file("wrong.blend")));
});
test("revisions resize local axes, round edges, add parts and scale about the model center", (t) => {
  const { run, file, put } = fixture(t);
  const plate = {
    name: "Plate", shape: "box", size: [40, 20, 10], rotation: [0, 0, 90],
    center: [50, 20, 5], color: "#315966",
  };
  put("plate.json", { parts: [plate] });
  const original = run("build", "plate.json", "original");
  function revise(parent, change, stem) {
    put("edit.json", change);
    const next = run("revise", parent.blend.path, parent.blend.blob, "edit.json", stem);
    assert.equal(next.parentBlob, parent.blend.blob);
    assert.equal(id(read(file(parent.blend.path))), parent.blend.blob);
    return next;
  }
  const rounded = revise(original, { changes: [{ name: "Plate", size: [50, 30, 10], bevel: 2 }] }, "rounded");
  assert.deepEqual(rounded.sizeMmXYZ, [30, 50, 10]);
  assert.deepEqual(rounded.parts[0].size, [50, 30, 10]);
  const before = preview(file, original).Plate;
  const after = preview(file, rounded).Plate;
  assert(after.indices > before.indices);
  assert.deepEqual(after.color, before.color);

  const post = { name: "Post", shape: "cylinder", size: [4, 4, 10], center: [60, 20, 15], color: "#FFA000" };
  const assembly = revise(rounded, { add: [post] }, "assembly");
  assert.deepEqual(assembly.sizeMmXYZ, [30, 50, 20]);
  assert.deepEqual(preview(file, assembly).Plate, after);
  const wider = revise(assembly, { scale: [1.2, 1, 1] }, "wider");
  assert.deepEqual(wider.sizeMmXYZ, [36, 50, 20]);
  assert.deepEqual(wider.parts.find((p) => p.name === "Plate").center, plate.center);
  assert.deepEqual(wider.parts.find((p) => p.name === "Post").center, [62, 20, 15]);
  assert.deepEqual(preview(file, wider).Post.color, preview(file, assembly).Post.color);
});
test("invalid geometry revisions fail without publishing or changing the source", (t) => {
  const { run, file, put, bad } = fixture(t);
  const part = { name: "Foot", shape: "box", size: [10, 10, 2], center: [0, 0, 1], color: "#315966" };
  put("design.json", { parts: [part] });
  const original = run("build", "design.json", "base");
  for (const [request, error] of [
    [{ scale: [1, 0, 1] }, /scale|range/i],
    [{ changes: [{ name: part.name, bevel: 1 }] }, /bevel|radius|range/i],
    [{ changes: [{ name: part.name, size: [10, -5, 2] }] }, /size|dimension|range/i],
    [{ changes: [{ name: part.name, size: part.size, sizeFactor: [2, 1, 1] }] }, /size/i],
    [{ add: [part] }, /name/i],
    [{ add: Array.from({ length: 96 }, (_, i) => ({ ...part, name: "Foot " + i })) }, /96/],
  ]) {
    put("edit.json", request);
    bad(["revise", original.blend.path, original.blend.blob, "edit.json", "bad"], error);
    for (const ext of ["blend", "glb", "scene.json"]) assert(!existsSync(file("bad." + ext)));
  }
  assert.equal(id(read(file(original.blend.path))), original.blend.blob);
  assert.equal(id(read(file(original.glb.path))), original.glb.blob);
});
test("paths, unsupported requests and partial output collisions fail without replacing files", (t) => {
  const { file, put, bad } = fixture(t);
  put("design.json", {
    parts: [
      { name: "Shelf", shape: "box", center: [0, 0, 5], size: [145, 80, 10], color: "#116644", bevel: 2 },
    ],
  });
  symlinkSync(file("design.json"), file("link.json"));
  bad(["build", "link.json", "linked"], /link/);
  bad(["build", "../design.json", "escape"], /workspace root/);
  bad(["build", "design.json", "../out"], /output name/);
  put("instructions.json", { parts: [], python: "unexpected" });
  bad(["build", "instructions.json", "bad"], /fields/);
  write(file("copy.glb"), "user data");
  bad(["build", "design.json", "copy"], /already exists/);
  assert.equal(read(file("copy.glb"), "utf8"), "user data");
  assert(!existsSync(file("copy.blend")));
  assert(!existsSync(file("copy.scene.json")));
});
test("interrupting an in-flight job publishes nothing", async (t) => {
  const { cwd, cli, file } = fixture(t);
  copyFileSync(join(skill, "examples/radio.json"), file("radio.json"));
  const child = spawn(process.execPath, [cli, "build", "radio.json", "cancel"], {
    cwd,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = new Promise((ok, no) => {
    child.on("error", no);
    child.on("exit", ok);
  });
  let stderr = "";
  child.stderr.on("data", (b) => {
    stderr += b;
  });
  await wait(300);
  child.kill("SIGTERM");
  assert.equal(await exited, 1);
  assert.match(stderr, /cancelled/);
  for (const suffix of [".blend", ".glb", ".scene.json"]) assert(!existsSync(file("cancel" + suffix)));
});
test("a verified selection recolors one original node and refuses stale or forged mappings", (t) => {
  const { run, put, bad, file } = fixture(t);
  const pieces = ["Base", "Top"].map((name, i) => ({
    name,
    shape: "cylinder",
    size: [70, 70, 8],
    center: [0, 0, i * 8 + 4],
    color: "#315966",
    bevel: 1,
  }));
  put("two.json", { parts: pieces });
  const a = run("build", "two.json", "two");
  const pick = a.parts.find((p) => p.name === "Top");
  const args = ["recolor-part", a.glb.path, a.glb.blob, String(pick.nodeIndex), "#0047ab"];
  const b = run(...args, "next");
  assert.equal(b.parentBlob, a.blend.blob);
  assert.deepEqual(b.parts, a.parts);
  assert.deepEqual(b.selection, { blob: a.glb.blob, name: pick.name, nodeIndex: pick.nodeIndex });
  assert.deepEqual(preview(file, a).Base, preview(file, b).Base);
  assert.notDeepEqual(preview(file, a).Top.color, preview(file, b).Top.color);
  bad([...args.slice(0, 3), "88", args[4], "no"], /unambiguous node/);
  bad([args[0], args[1], b.glb.blob, ...args.slice(3), "no"], /Preview changed/);
  put("two.scene.json", {
    ...a,
    parts: a.parts.map((p) => ({ ...p, name: p.name === "Base" ? "Top" : "Base" })),
  });
  bad([...args, "no"], /mapping changed/);
  put("two.scene.json", a);
  copyFileSync(file(b.blend.path), file(a.blend.path));
  bad([...args, "no"], /Scene changed/);
  put("two.scene.json", { ...a, blend: { ...a.blend, blob: b.blend.blob } });
  bad([...args, "no"], /no longer matches/);
  for (const ext of ["blend", "glb", "scene.json"]) assert(!existsSync(file("no." + ext)));
});
test("a geometry selection changes only the picked part and cannot be redirected", (t) => {
  const { run, put, bad, file } = fixture(t);
  const base = { name: "Base", shape: "box", size: [60, 40, 8], center: [0, 0, 4], color: "#315966" };
  put("design.json", { parts: [base, { ...base, name: "Top", center: [0, 0, 12] }] });
  const a = run("build", "design.json", "two");
  const { name, nodeIndex } = a.parts.find((p) => p.name === "Top");
  const args = ["change-part", a.glb.path, a.glb.blob, String(nodeIndex), "edit.json"];
  put("edit.json", { shape: "cylinder", sizeFactor: [1.25, 1.5, 1.5], center: [0, 0, 14] });
  const b = run(...args, "round");
  assert.deepEqual(b.selection, { blob: a.glb.blob, name, nodeIndex });
  assert.equal(b.parentBlob, a.blend.blob);
  assert.deepEqual(b.sizeMmXYZ, [75, 60, 20]);
  const before = preview(file, a);
  const after = preview(file, b);
  assert.deepEqual(before.Base, after.Base);
  assert.deepEqual(before.Top.color, after.Top.color);
  assert(after.Top.indices > before.Top.indices);
  bad([args[0], args[1], b.glb.blob, ...args.slice(3), "no"], /Preview changed/);
  for (const forbidden of [{ name: "Base" }, { scale: [2, 1, 1] }, { add: [base] }]) {
    put("edit.json", { size: [10, 10, 10], ...forbidden });
    bad([...args, "no"], /select/i);
  }
  assert.equal(id(read(file(a.blend.path))), a.blend.blob);
  for (const ext of ["blend", "glb", "scene.json"]) assert(!existsSync(file("no." + ext)));
});
