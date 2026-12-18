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
  assert.deepEqual(b.selection, { blob: a.glb.blob, ...pick });
  function paint(meta) {
    const buf = read(file(meta.glb.path));
    const gltf = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)));
    return Object.fromEntries(
      gltf.nodes.map((n) => [
        n.name,
        gltf.materials[gltf.meshes[n.mesh].primitives[0].material].pbrMetallicRoughness.baseColorFactor,
      ]),
    );
  }
  assert.deepEqual(paint(a).Base, paint(b).Base);
  assert.notDeepEqual(paint(a).Top, paint(b).Top);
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
