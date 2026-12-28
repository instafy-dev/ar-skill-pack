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
import { decode, inspect } from "../skills/instafy-ar/scripts/glb.mjs";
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
  const call = (args, options) =>
    spawnSync(process.execPath, [cli, ...args], { cwd, timeout: 75000, encoding: "utf8", ...options });
  const invoke = (args, input) => {
    const a = call(args, { input });
    assert.equal(a.status, 0, a.stderr);
    return JSON.parse(a.stdout);
  };
  const run = (...args) => invoke(args);
  const bpy = (input, ...args) => invoke(["bpy", ...args], input);
  const bad = (args, pattern, input) => {
    const a = call(args, { input });
    assert.equal(a.status, 1, a.stderr);
    assert.match(a.stderr, pattern);
  };
  const file = (name) => join(cwd, name);
  const put = (name, data) => write(file(name), JSON.stringify(data));
  return { cwd, cli, call, run, bpy, bad, file, put };
}
// Check the actual exported meshes as well as Blender's scene record.
function preview(file, meta) {
  const buf = read(file(meta.glb.path));
  assert.equal(id(buf), meta.glb.blob);
  const gltf = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)));
  return Object.fromEntries(gltf.nodes.map((node) => {
    const primitive = gltf.meshes[node.mesh].primitives[0];
    const pbr = gltf.materials[primitive.material].pbrMetallicRoughness;
    return [node.name, {
      indices: gltf.accessors[primitive.indices].count,
      color: pbr.baseColorFactor,
      roughness: Number((pbr.roughnessFactor ?? 1).toFixed(4)),
      metallic: Number((pbr.metallicFactor ?? 1).toFixed(4)),
    }];
  }));
}
test("bpy builds a custom mesh, keeps a picked recolor through a native edit and undoes it", t => {
  const { bpy, run, bad, file, put } = fixture(t);
  const ramp = bpy(`import bpy
scene = bpy.context.scene
assert not scene.objects and scene.unit_settings.system == "METRIC"
assert scene.unit_settings.scale_length == 1
mesh = bpy.data.meshes.new("Wedge")
vertices = [(x,y,z) for y in (-.04,.04) for x,z in [(-.06,0),(.06,0),(-.06,.04)]]
mesh.from_pydata(vertices, [], [(0,1,2),(3,5,4),(0,3,4,1),(1,4,5,2),(2,5,3,0)])
mat = bpy.data.materials.new("Clay")
mat.diffuse_color = (1,0,0,1)
mesh.materials.append(mat)
scene.collection.objects.link(bpy.data.objects.new("Ramp", mesh))
`, "ramp");
  assert.deepEqual(ramp.sizeMmXYZ, [120, 80, 40]);
  assert.equal(preview(file, ramp).Ramp.indices, 24);
  // Inspect the exported geometry in AR's Y-up coordinate system, independently of Blender's record.
  const arSize = model => {
    const { size, min } = inspect(decode(read(file(model.glb.path))));
    assert.equal(min[1], 0);
    return size;
  };
  assert.deepEqual(arSize(ramp), [.12, .04, .08]);
  const blue = run("recolor-part", ramp.glb.path, ramp.glb.blob, String(ramp.parts[0].nodeIndex), "#0000FF", "blue");
  assert.equal(blue.selection.name, "Ramp");
  assert.deepEqual(preview(file, blue).Ramp.color, [0, 0, 1, 1]);
  const edit = `import bpy
mesh = bpy.data.objects["Ramp"].data
for v in mesh.vertices:
    v.co.z *= 2
mesh.update()`;
  const high = bpy(edit, blue.blend.path, blue.blend.blob, "high");
  assert.deepEqual(high.sizeMmXYZ, [120, 80, 80]);
  assert.deepEqual(arSize(high), [.12, .08, .08]);
  assert.deepEqual(preview(file, high), preview(file, blue));
  assert.equal(high.parentBlob, blue.blend.blob);
  assert.equal(high.parentRecordBlob, id(read(file("blue.scene.json"))));
  const undo = run("undo", high.glb.path, high.glb.blob, id(read(file("high.scene.json"))), blue.glb.path, "undo");
  assert.deepEqual(read(file(undo.blend.path)), read(file(blue.blend.path)));
  assert.deepEqual(read(file(undo.glb.path)), read(file(blue.glb.path)));

  bad(["bpy", blue.blend.path, ramp.blend.blob, "no"], /changed|stale/i, edit);
  const incomplete = JSON.parse(read(file("ramp.scene.json")));
  delete incomplete.parts;
  put("ramp.scene.json", incomplete);
  bad(["bpy", ramp.blend.path, ramp.blend.blob, "no"], /matching record|saved record/i, edit);
  copyFileSync(file(ramp.glb.path), file(blue.glb.path));
  bad(["bpy", blue.blend.path, blue.blend.blob, "no"], /match|preview|record/i, edit);
  for (const ext of ["blend", "glb", "scene.json"]) assert(!existsSync(file("no." + ext)));
});

test("contact checks cover a detailed closed mesh and still bound larger drafts", t => {
  const { bpy } = fixture(t);
  const model = segments => `import bpy
bpy.ops.mesh.primitive_cube_add(size=.10, location=(0, 0, .05))
bpy.ops.mesh.primitive_torus_add(major_radius=.04, minor_radius=.005,
    major_segments=${segments}, minor_segments=48, location=(0, 0, .106))
`;
  // 4,032 vertices and 8,064 triangles, one millimetre above the block.
  const ring = bpy(model(84), "ring");
  assert.equal(ring.connections.components, 2);
  assert.equal(ring.connections.gaps[0].mm, 1);
  const touching = bpy(model(84) + "bpy.context.object.location.z -= .002\n", "touch");
  assert.equal(touching.connections.components, 1);
  assert.match(bpy(model(96), "dense").connections.incomplete, /detail/);
});

test("bpy reports the author's line and refuses unsupported scenes without publishing", t => {
  const { bad, file } = fixture(t);
  bad(["bpy", "no"], /line 2\b.*bad dimensions/i, "import bpy\nraise ValueError('bad dimensions')");
  bad(["bpy", "no"], /mesh/i, "import bpy\nbpy.ops.object.camera_add()");
  bad(["bpy", "no"], /loose/i, `import bpy
bpy.ops.mesh.primitive_cube_add(size=.1)
mesh = bpy.context.object.data
mesh.vertices.add(1)
mesh.vertices[-1].co = (0,0,1)
mesh.update()
`);
  bad(["bpy", "no"], /embedded scripts/i, `import bpy
bpy.ops.mesh.primitive_cube_add(size=.1)
text = bpy.data.texts.new("extra.py")
text.use_fake_user = True
text.write("# embedded")
`);
  for (const ext of ["blend", "glb", "scene.json"]) assert(!existsSync(file("no." + ext)));
});

test("a photo reference scales the whole model, survives edits, corrects and undoes", (t) => {
  const { run, bad, file, put } = fixture(t);
  const lamp = JSON.parse(read(join(skill, "examples/lamp.json")));
  // The initial recipe can be offset, with proportions in rough units.
  for (const part of lamp.parts) part.center = part.center.map((n, i) => n + [50, -20, -40][i]);
  put("lamp.json", lamp);
  const a = run("build", "lamp.json", "lamp");
  assert.deepEqual(a.sizeMmXYZ, [240, 240, 450]);
  assert.deepEqual(a.placement, { ...lamp.placement, matchesReference: true });
  const piece = (m, name) => m.parts.find(p => p.name === name);
  assert.deepEqual(piece(a, "Foot").center, [0, 0, 7.5]);
  const shade = piece(a, "Shade");
  put("shade.json", { shape: "cylinder", color: "#008C87" });
  const b = run("change-part", a.glb.path, a.glb.blob, String(shade.nodeIndex), "shade.json", "teal");
  assert.deepEqual(b.placement, a.placement);
  assert.deepEqual(piece(b, "Foot"), piece(a, "Foot"));
  assert.notDeepEqual(preview(file, b).Shade, preview(file, a).Shade);
  const revise = (m, request, out) => {
    put("edit.json", request);
    return run("revise", m.blend.path, m.blend.blob, "edit.json", out);
  };
  const placement = { axis: "height", mm: 360, basis: "measured" };
  const c = revise(b, { placement }, "corrected");
  assert.deepEqual(c.placement, { ...placement, matchesReference: true });
  assert.deepEqual(c.sizeMmXYZ, [192, 192, 360]);
  assert.deepEqual(piece(c, "Foot").center, [0, 0, 6]);
  assert.deepEqual(preview(file, c), preview(file, b));
  const d = revise(c, { scale: [1, 1, 2] }, "double");
  assert.equal(d.placement.matchesReference, false);
  assert.deepEqual(piece(d, "Foot").center, [0, 0, 12]);
  const restored = run("undo", d.glb.path, d.glb.blob, id(read(file("double.scene.json"))), c.glb.path, "undo");
  assert.deepEqual(restored.placement, c.placement);
  assert.equal(restored.blend.blob, c.blend.blob);
  const e = revise(restored, { changes: [{ name: "Shade", center: [50, 0, 288] }] }, "offset");
  assert.deepEqual(piece(e, "Foot"), piece(c, "Foot"));
  assert.deepEqual(e.placement, c.placement);
  const f = revise(e, { placement: { axis: "width", mm: 412, basis: "estimate" } }, "wide");
  assert.deepEqual(piece(f, "Foot").center, [0, 0, 12]);
  assert.deepEqual(f.sizeMmXYZ, [412, 384, 720]);
  put("lift.json", { center: [0, 0, 50] });
  bad(["change-part", e.glb.path, e.glb.blob, String(piece(e, "Foot").nodeIndex),
    "lift.json", "lift"], /ground/);
  assert(!existsSync(file("lift.glb")));
});

test("two views constrain independent extents and part finishes survive recoloring and correction", (t) => {
  const { run, bad, file, put } = fixture(t);
  const lamp = JSON.parse(read(join(skill, "examples/lamp.json")));
  // The measured side depth differs from the round outline inferred from the front.
  lamp.placement = { axis: "height", mm: 450, basis: "measured", fixedMm: { depth: 192 } };
  put("lamp.json", lamp);
  const a = run("build", "lamp.json", "lamp");
  assert.deepEqual(a.sizeMmXYZ, [240, 192, 450]);
  assert.deepEqual(a.placement, { ...lamp.placement, matchesReference: true });
  assert.equal(a.connections.expectedJoints, 2);
  assert.equal(a.connections.components, 1);
  assert.deepEqual(a.connections.gaps, []);
  const stem = m => m.parts.find(p => p.name === "Stem");
  const pick = m => [m.glb.path, m.glb.blob, String(stem(m).nodeIndex)];
  const material = m => preview(file, m).Stem;
  assert.equal(material(a).roughness, .32);
  assert.equal(material(a).metallic, .9);
  const teal = run("recolor-part", ...pick(a), "#008C87", "teal");
  assert.notDeepEqual(material(teal).color, material(a).color);
  assert.deepEqual(material(teal), { ...material(a), color: material(teal).color });
  put("matte.json", { roughness: .8 });
  const matte = run("change-part", ...pick(teal), "matte.json", "matte");
  assert.deepEqual(material(matte), { ...material(teal), roughness: .8 });
  assert.deepEqual(preview(file, matte).Shade, preview(file, a).Shade);
  const resize = (m, axis, mm, extra, name) => {
    put("edit.json", { placement: { axis, mm, basis: "measured", ...extra } });
    return run("revise", m.blend.path, m.blend.blob, "edit.json", name);
  };
  const b = resize(matte, "height", 480, {}, "taller");
  assert.deepEqual(b.sizeMmXYZ, [256, 192, 480]);
  const c = resize(b, "depth", 240, {}, "deeper");
  assert.deepEqual(c.placement.fixedMm, { height: 480 });
  assert.deepEqual(c.sizeMmXYZ, [320, 240, 480]);
  const d = resize(c, "height", 450, { fixedMm: {} }, "proportional");
  assert.deepEqual(d.sizeMmXYZ, [300, 225, 450]);
  assert.deepEqual(material(d), material(matte));
  assert.deepEqual(d.connections.gaps, []);

  for (const fixedMm of [{ height: 1 }, { length: 1 }, { width: false }, { depth: -1 }, null]) {
    put("edit.json", { placement: { ...lamp.placement, fixedMm } });
    bad(["revise", a.blend.path, a.blend.blob, "edit.json", "no"], /fixedMm|range/);
  }
  for (const finish of [{ roughness: 1.01 }, { metallic: true }, { metallic: -1 }]) {
    put("edit.json", finish);
    bad(["change-part", ...pick(a), "edit.json", "no"], /range/);
  }
  assert(!existsSync(file("no.glb")));
});

test("a manual save keeps non-node finishes and edits only the shader connected to Surface", t => {
  const { cwd, run, bad, file, put } = fixture(t);
  const blender = process.env.BLENDER_BIN || run("doctor").runtime.executable;
  if (!blender) return t.skip("A manual save requires an accessible Blender binary.");
  const parts = ["Flat", "Shaded"].map((name, i) => ({
    name, shape: "box", size: [10, 10, 10], center: [10*i, 0, 5], color: "#123456",
  }));
  put("boxes.json", { parts });
  run("build", "boxes.json", "boxes");
  // Simulate manual material edits after the plugin's initial save. Each object
  // retains a misleading default node, disconnected or disabled in Blender.
  write(file("manual.py"), `
import bpy
import os
flat = bpy.data.objects["Flat"].active_material
flat.use_nodes = False
flat.diffuse_color = (.4, .3, .2, 1)
flat.metallic = .6
flat.roughness = .7
tree = bpy.data.objects["Shaded"].active_material.node_tree
surface = tree.nodes.get("Material Output").inputs["Surface"]
shader = tree.nodes.new("ShaderNodeBsdfPrincipled")
shader.inputs["Base Color"].default_value = (.1, .2, .3, 1)
shader.inputs["Metallic"].default_value = .85
shader.inputs["Roughness"].default_value = .65
tree.links.new(shader.outputs[0], surface)
bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath("manual.blend"))
tree.links.new(tree.nodes.new("ShaderNodeBsdfDiffuse").outputs[0], surface)
bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath("custom.blend"))
bpy.data.objects["Flat"].data.materials.clear()
bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath("bare.blend"))
`);
  const result = spawnSync(blender, ["--background", "--factory-startup", "--disable-autoexec",
    "--offline-mode", "--threads", "2", "boxes.blend", "--python-exit-code", "2", "--python", "manual.py"],
    { cwd, env: { ...process.env, HOME: cwd, BLENDER_USER_RESOURCES: file("user") }, timeout: 60000, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const source = stem => ["revise", stem+".blend", id(read(file(stem+".blend")))];
  put("refresh.json", { changes: [] });
  const a = preview(file, run(...source("manual"), "refresh.json", "before"));
  assert.deepEqual([a.Flat.metallic, a.Flat.roughness, a.Shaded.metallic, a.Shaded.roughness], [.6, .7, .85, .65]);
  put("finish.json", { changes: parts.map(({ name }) => ({ name, roughness: .25 })) });
  const b = preview(file, run(...source("manual"), "finish.json", "after"));
  for (const { name } of parts) assert.deepEqual(b[name], { ...a[name], roughness: .25 });
  bad([...source("custom"), "finish.json", "no"], /Principled BSDF/);
  bad([...source("bare"), "finish.json", "no"], /color/);
  for (const ext of ["blend", "glb", "scene.json"]) assert(!existsSync(file("no." + ext)));
});

test("separated layers report actual gaps after placement, correction and undo", t => {
  const { run, file, put } = fixture(t);
  const layer = (name, bottom, height) => ({ name, shape: "box", size: [80, 80, height],
    center: [0, 0, bottom + height/2], color: "#ABCDEF" });
  put("layers.json", { parts: [layer("Post", 0, 203), layer("Rim", 205, 7), layer("Seat", 213, 12)],
    placement: { axis: "height", mm: 450, basis: "target" } });
  const a = run("build", "layers.json", "stool");
  assert.equal(a.connections.components, 3);
  assert.deepEqual(a.connections.gaps, [
    { between: ["Rim", "Seat"], mm: 2 },
    { between: ["Post", "Rim"], mm: 4 },
  ]);
  assert.equal(a.parts.find(p => p.name === "Rim").center[2], 417);
  put("repair.json", { changes: [{ name: "Rim", size: [160, 160, 20], center: [0, 0, 416] }] });
  const b = run("revise", a.blend.path, a.blend.blob, "repair.json", "flush");
  assert.equal(b.connections.components, 1);
  assert.deepEqual(b.connections.gaps, []);
  assert.deepEqual(b.sizeMmXYZ, a.sizeMmXYZ);
  const undo = run("undo", b.glb.path, b.glb.blob, id(read(file("flush.scene.json"))), a.glb.path, "undo");
  assert.deepEqual(undo.connections, a.connections);
  assert.equal(undo.glb.blob, a.glb.blob);
});

test("surface checks distinguish deliberate separation, missed direct joints and crossed edges", t => {
  const { run, bad, put } = fixture(t);
  const beam = { name: "Beam", shape: "box", size: [10, 200, 40], center: [0, 0, 20], color: "#ABCDEF" };
  const cross = { ...beam, name: "Rail", rotation: [0, 0, 90], center: [0, 0, 60] };
  const top = { ...beam, name: "Top", center: [0, 0, 100] };
  const parts = [beam, cross, top];
  put("job.json", { parts, joints: [["Top", "Beam"]] });
  const a = run("build", "job.json", "rack");
  // The middle rail connects both pieces, without any corners on its contact patches.
  assert.equal(a.connections.components, 1);
  assert.deepEqual(a.connections.gaps, [{ between: ["Beam", "Top"], mm: 40 }]);
  put("lift.json", { changes: [{ name: "Top", center: [0, 0, 103] }], joints: [] });
  const b = run("revise", a.blend.path, a.blend.blob, "lift.json", "separate");
  assert.equal(b.connections.components, 2);
  assert.deepEqual(b.connections.gaps, []);
  const round = { ...beam, name: "A", shape: "cylinder", size: [40, 40, 50], bevel: 4 };
  const bolts = [round, { ...round, name: "B", center: [30, 30, 20] }];
  put("job.json", { parts: bolts });
  const c = run("build", "job.json", "bolts");
  // The two round parts' bounding boxes overlap by 10 mm on both axes.
  assert.equal(c.connections.components, 2);
  assert(Math.abs(c.connections.gaps[0].mm - (Math.hypot(30, 30) - 40)) < .001);
  for (const joints of [null, [["Top", "Top"]], [["Top", "Missing"]], [["Top", "Beam"], ["Beam", "Top"]]]) {
    put("job.json", { parts, joints });
    bad(["build", "job.json", "no"], /joint/);
  }
});

test("placement measures evaluated bounds after edits and rejects ambiguous or invalid references", (t) => {
  const { run, bad, file, put } = fixture(t);
  const parts = [{ name: "Frame", shape: "box", size: [80, 60, 10], center: [10, 0, 50],
    rotation: [45, 0, 0], bevel: 1, color: "#FFFFFF" }];
  put("legacy.json", { parts });
  const a = run("build", "legacy.json", "legacy");
  assert.equal(a.placement, undefined);
  assert.equal(a.parts[0].center[2], 50);
  const placement = { axis: "depth", mm: 200, basis: "estimate" };
  put("depth.json", { changes: [{ name: "Frame", size: [80, 80, 20] }], placement });
  const b = run("revise", a.blend.path, a.blend.blob, "depth.json", "depth");
  assert(Math.abs(b.sizeMmXYZ[1] - 200) < .001);
  assert(Math.abs(b.parts[0].center[2] - 100) < .001);
  assert.deepEqual(b.placement, { ...placement, matchesReference: true });
  for (const wrong of [{ axis: "Z" }, { basis: "known" }, { mm: true }, { mm: 0 }, { mm: 10001 }, { path: "photo.jpg" }]) {
    put("bad.json", { parts, placement: { ...placement, ...wrong } });
    bad(["build", "bad.json", "bad"], /fields|basis|range/);
  }
  put("bad.json", { placement, scale: [2, 2, 2] });
  bad(["revise", a.blend.path, a.blend.blob, "bad.json", "bad"], /either scale or placement/);
  assert(!existsSync(file("bad.blend")));
});

test("placement accepts exact scale limits despite float32 conversion", (t) => {
  const { run, put } = fixture(t);
  for (const [size, mm] of [[10, 1000], [100, 1]]) {
    put("limit.json", { placement: { axis: "height", mm, basis: "target" },
      parts: [{ name: "Block", shape: "box", size: [size, size, size], center: [0, 0, 0], color: "#FFFFFF" }] });
    const m = run("build", "limit.json", "block" + size);
    assert.deepEqual(m.sizeMmXYZ, [mm, mm, mm]);
  }
});

test("setup reports a missing installation and refuses a workspace executable", (t) => {
  const { call, file } = fixture(t);
  copyFileSync(process.execPath, file("blender"));
  for (const program of [file("missing"), file("blender"), "relative"]) {
    const a = call(["doctor"], { env: { ...process.env, BLENDER_BIN: program } });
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

test("the picked assembly, its matching set and one repeated member have separate scopes", (t) => {
  const { run, bad, file, put } = fixture(t);
  const turned = (name, x, y, d, width) => ({
    name, shape: "cylinder", size: [d, d, width], rotation: [0, 90, 0],
    center: [x, y, 25], color: "#283544",
  });
  const parts = [
    turned("L outer", -50, 0, 50, 20), turned("L ring", -60, 0, 32, 2), turned("L cap", -61, 0, 12, 3),
    turned("R outer", 50, 0, 50, 20), turned("R ring", 60, 0, 32, 2), turned("R cap", 61, 0, 12, 3),
    turned("Spare", 100, 0, 50, 20), turned("Different", -50, 60, 42, 20),
    turned("Different ring", -60, 60, 32, 2),
    { name: "Base", shape: "box", size: [90, 35, 18], center: [0, 0, 40], color: "#1964AB" },
  ];
  put("design.json", { parts });
  const original = run("build", "design.json", "original");
  const byName = (result, name) => result.parts.find(p => p.name === name);
  const pick = (result, name) => [result.glb.path, result.glb.blob, String(byName(result, name).nodeIndex)];
  const selected = pick(original, "R ring");
  const initial = run("part-scope", ...selected);
  const expected = ["R", "L"].map(s => ["outer", "ring", "cap"].map(
    m => byName(original, s + " " + m).nodeIndex,
  ));
  assert.deepEqual(initial.groups, expected);
  assert(!("nextWrite" in initial));
  assert.equal(initial.parts.length, 6);
  assert(!existsSync(file(selected[2] + ".scene.json")));
  bad(["part-scope", ...pick(original, "Spare")], /assembly/);
  bad(["part-scope", ...pick(original, "Base")], /round/);
  bad(["part-scope", selected[0], "0".repeat(40), selected[2]], /Preview changed/);
  const diameter = { diameterFactor: 1.2, anchor: "bottom" };
  const change = (target, request, name) => {
    put("edit.json", request);
    return run("change-part", ...target, "edit.json", name);
  };
  // The same tire pick supports both “just this tire” and “just this wheel”.
  const tire = pick(original, "R outer");
  const onlyTire = change(tire, { sizeFactor: [1.2, 1.2, 1] }, "tire");
  assert.deepEqual(byName(onlyTire, "R outer").size, [60, 60, 20]);
  for (const part of original.parts) {
    if (part.name !== "R outer") assert.deepEqual(byName(onlyTire, part.name), part);
  }
  const { groups } = run("part-scope", ...tire);
  assert.deepEqual(groups, expected);
  const one = change(tire, { scope: "assembly", groups: [groups[0]], ...diameter }, "one");
  assert.deepEqual(one.editedParts, ["R outer", "R ring", "R cap"]);
  for (const [name, d] of [["R outer", 60], ["R ring", 38.4], ["R cap", 14.4]]) {
    const before = byName(original, name), after = byName(one, name);
    assert.deepEqual(after.size, [d, d, before.size[2]]);
    assert.deepEqual(after.center, [before.center[0], 0, 30]);
  }
  for (const part of original.parts) {
    if (!one.editedParts.includes(part.name)) assert.deepEqual(byName(one, part.name), part);
  }
  // The new copy no longer has an equal-size counterpart for that pick.
  const following = pick(one, "R outer");
  assert.equal(run("part-scope", ...following).groups.length, 1);
  const repeat = ["repeat-size", ...following, id(read(file("one.scene.json"))), original.glb.path, "repeat.json"];
  put("repeat.json", diameter);
  const remaining = run(...repeat);
  assert.deepEqual(remaining.parts.map(p => p.name), ["L outer", "L ring", "L cap"]);
  assert(!existsSync(file("repeat.json.glb")));
  put("repeat.json", { ...diameter, groups: remaining.groups });
  const completed = run(...repeat, "completed");
  assert.deepEqual(completed.editedParts, ["L outer", "L ring", "L cap"]);
  assert.equal(completed.parentBlob, one.blend.blob);
  assert.equal(completed.parentRecordBlob, repeat[4]);
  assert.deepEqual(completed.followUp, { blob: completed.glb.blob, nodeIndex: byName(completed, "R outer").nodeIndex });
  assert.deepEqual(JSON.parse(read(file("completed.scene.json"))).followUp, completed.followUp);
  const back = run("undo", completed.glb.path, completed.glb.blob, id(read(file("completed.scene.json"))),
    one.glb.path, "back");
  assert.equal(back.blend.blob, one.blend.blob);
  assert.equal(back.glb.blob, one.glb.blob);
  assert(!("followUp" in JSON.parse(read(file("back.scene.json")))));
  const all = change(selected, { scope: "matching", groups: expected, ...diameter }, "all");
  assert.equal(completed.glb.blob, all.glb.blob);
  assert.equal(all.editedParts.length, 6);
  for (const name of ["L outer", "R outer"]) assert.deepEqual(byName(all, name).size, [60, 60, 20]);
  for (const name of ["Spare", "Base", "Different", "Different ring"]) {
    assert.deepEqual(byName(all, name), byName(original, name));
  }
  assert.deepEqual(all.followUp, { blob: all.glb.blob, nodeIndex: byName(all, "R ring").nodeIndex });
  const current = pick(all, "R ring");
  const scope = run("part-scope", ...current);
  const color = { scope: "matching", groups: scope.groups, memberIndex: scope.groups[0][1], color: "#D4AF37" };
  const gold = change(current, color, "gold");
  assert.deepEqual(gold.parts, all.parts);
  const before = preview(file, all), after = preview(file, gold);
  for (const { name } of parts) {
    if (name === "L ring" || name === "R ring") assert.notDeepEqual(before[name].color, after[name].color);
    else assert.deepEqual(before[name], after[name]);
  }
  const restored = run("undo", gold.glb.path, gold.glb.blob, id(read(file("gold.scene.json"))), all.glb.path, "undo");
  for (const ext of ["glb", "blend"]) assert.equal(restored[ext].blob, all[ext].blob);
  assert.equal(restored.undoOf, gold.blend.blob);
  for (const request of [
    { ...color, memberIndex: byName(all, "Base").nodeIndex },
    { ...color, groups: [scope.groups[1]] }, { ...color, scope: "assembly" },
    { ...color, name: "Base" }, { ...color, ...diameter },
  ]) {
    put("edit.json", request);
    bad(["change-part", ...current, "edit.json", "bad"], /scope|member|fields/i);
  }
  assert(!existsSync(file("bad.blend")));
  assert.equal(id(read(file(original.glb.path))), original.glb.blob);
});

test("repeat-size requires an exact replay and a fresh, complete set of untouched matches", t => {
  const { run, bad, file, put } = fixture(t);
  const parts = [-75, -25, 25, 75].flatMap((x, i) => [40, 20].map(d => ({
    name: `Stack ${i} diameter ${d}`, shape: "cylinder", size: [d, d, 4], rotation: [0, 90, 0],
    center: [x + (d === 40 ? 0 : 4), 0, 20], color: "#283544",
  })));
  put("design.json", { parts });
  const a = run("build", "design.json", "start");
  const pick = [a.glb.path, a.glb.blob, String(a.parts[3].nodeIndex)];
  const { groups } = run("part-scope", ...pick);
  assert.equal(groups.length, 4);
  const resize = { diameterFactor: 1.2, anchor: "bottom" };
  put("change.json", { ...resize, scope: "assembly", groups: [groups[0]] });
  const b = run("change-part", ...pick, "change.json", "first");
  // A replacement worker only has the saved trios, not the earlier command results.
  const saved = JSON.parse(read(file("first.scene.json")));
  assert.deepEqual(saved.followUp, b.followUp);
  assert.equal(saved.followUp.blob, saved.glb.blob);
  assert.equal(saved.selection.blob, a.glb.blob);
  const args = ["repeat-size", b.glb.path, saved.followUp.blob, String(saved.followUp.nodeIndex),
    id(read(file("first.scene.json"))), a.glb.path, "repeat.json"];
  put("repeat.json", resize);
  const { groups: remaining, nextWrite } = run(...args);
  assert.equal(remaining.length, 3);
  assert.deepEqual(nextWrite.args, args);
  assert.deepEqual(nextWrite.resize, { ...resize, groups: remaining });
  // A fresh worker must keep using repeat-size even though the original pick is now unique.
  const wrongAction = ["change-part", ...args.slice(1, 4), "wrong.json", "no"];
  put("wrong.json", nextWrite.resize);
  bad(wrongAction, /repeat-size/);
  put("wrong.json", { ...nextWrite.resize, scope: "matching" });
  bad(wrongAction, /repeat-size/);
  bad([...args, "no"], /fields/);
  bad(args.with(2, a.glb.blob), /Preview changed/);
  bad(args.with(3, String(remaining[0][0])), /same part/);
  bad(args.with(4, "0".repeat(40)), /record changed/);
  bad(args.with(5, b.glb.path), /No verified/);
  bad(args.with(3, "from-record"), /same part/);
  // Simulate a pre-0.6 save that only recorded the pick on the parent.
  const originalRecord = read(file("first.scene.json"));
  for (const followUp of [null, { ...saved.followUp, blob: a.glb.blob }, { ...saved.followUp, nodeIndex: remaining[0][0] }]) {
    put("first.scene.json", { ...saved, followUp });
    const changed = args.with(4, id(read(file("first.scene.json"))));
    bad(changed, /same part/);
    bad(changed.with(3, "from-record"), /same part/);
  }
  delete saved.followUp;
  put("first.scene.json", saved);
  const recover = args.with(3, "from-record").with(4, id(read(file("first.scene.json"))));
  const inspected = run(...recover);
  assert.deepEqual(inspected.groups, remaining);
  assert.deepEqual(inspected.nextWrite.args, recover.with(3, String(b.followUp.nodeIndex)));
  assert.equal(inspected.selection.blob, saved.glb.blob);
  assert.equal(inspected.selection.nodeIndex, b.followUp.nodeIndex);
  bad(recover.with(4, args[4]), /record changed/);
  bad(recover.with(2, a.glb.blob), /Preview changed/);
  bad(["part-scope", ...recover.slice(1, 4)], /node index/);
  put("repeat.json", { ...resize, groups: remaining });
  bad([...recover, "no"], /node index/);
  put("first.scene.json", { ...saved, selection: { ...saved.selection, name: "Missing part" } });
  bad(recover.with(4, id(read(file("first.scene.json")))), /unambiguous node/);
  write(file("first.scene.json"), originalRecord);
  for (const patch of [
    { diameterFactor: 1.5 }, { anchor: "center" }, { color: "#FFFFFF" },
    { groups: remaining.slice(0, 2) }, { groups }, { groups: [...remaining].reverse() },
  ]) {
    put("repeat.json", { ...resize, groups: remaining, ...patch });
    bad([...args, "no"], /preview|fields|scope/i);
  }
  for (const ext of ["blend", "glb", "scene.json"]) assert(!existsSync(file("no." + ext)));
  put("repeat.json", nextWrite.resize);
  const c = run(...nextWrite.args, "rest");
  assert.equal(c.editedParts.length, 6);
  assert(!c.editedParts.some(name => b.editedParts.includes(name)));
  assert.equal(run("part-scope", c.glb.path, c.glb.blob, String(c.followUp.nodeIndex)).groups.length, 4);
  assert.equal(id(read(file(a.glb.path))), a.glb.blob);
  assert.equal(id(read(file(b.glb.path))), b.glb.blob);
});

test("a turned profile exports one closed, outward-facing mesh at the requested diameters", (t) => {
  const { run, file, put } = fixture(t);
  const stem = {
    name: "Stem", shape: "turned", profile: [[0, .5], [.25, 1], [.75, .4], [1, .6]],
    size: [80, 60, 120], center: [0, 0, 60], color: "#995544",
  };
  put("stem.json", { parts: [stem] });
  const result = run("build", "stem.json", "stem");
  assert.deepEqual(result.sizeMmXYZ, stem.size);
  assert.equal(result.parts.length, 1);
  assert.deepEqual(result.parts[0].center, stem.center);

  // Check the actual triangle winding, including both caps. glTF uses Y up.
  const data = read(file(result.glb.path));
  const end = 20 + data.readUInt32LE(12);
  const doc = JSON.parse(data.subarray(20, end));
  const primitive = doc.meshes[0].primitives[0];
  const values = (id, width, readValue) => {
    const a = doc.accessors[id], view = doc.bufferViews[a.bufferView];
    const start = end + 8 + (view.byteOffset || 0) + (a.byteOffset || 0);
    return Array.from({ length: a.count }, (_, i) => readValue(start + i * (view.byteStride || width)));
  };
  const points = values(primitive.attributes.POSITION, 12, (p) => [0, 4, 8].map(i => data.readFloatLE(p + i)));
  assert.equal(doc.accessors[primitive.indices].componentType, 5123);
  const indices = values(primitive.indices, 2, (p) => data.readUInt16LE(p));
  const rings = new Map(stem.profile.map(([h, d]) => [(h - .5) * 120, d]));
  assert.equal(indices.length, 6 * (64 * rings.size - 2));
  assert.deepEqual(new Set(points.map(([, y]) => Math.round(y * 1000))), new Set(rings.keys()));
  for (const [x, y, z] of points) {
    const diameter = Math.hypot(x / .04, z / .03);
    assert(Math.abs(y * 1000 - Math.round(y * 1000)) < 1e-5);
    assert(Math.abs(diameter - rings.get(Math.round(y * 1000))) < 1e-6);
  }
  // The exporter splits cap normals. Match directed edges by position.
  const edges = new Set();
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3).map(j => points[j]);
    const [u, v, w] = b.map((x, j) => x - a[j]);
    const [p, q, r] = c.map((x, j) => x - a[j]);
    if (v === 0 && q === 0) assert((w * p - u * r) * a[1] > 0);
    else assert((v * r - w * q) * a[0] + (u * q - v * p) * a[2] > 0);
    for (const [from, to] of [[a, b], [b, c], [c, a]]) edges.add(from + "/" + to);
  }
  assert.equal(edges.size, indices.length);
  for (const edge of edges) assert(edges.has(edge.split("/").reverse().join("/")));

  const profile = Array.from({ length: 16 }, (_, i) => [i / 15, i % 2 ? 1 : .5]);
  const size = [.1, .1, 10000];
  put("edit.json", { changes: [{ name: stem.name, shape: "turned", profile, size }] });
  const changed = run("revise", result.blend.path, result.blend.blob, "edit.json", "tall");
  assert.deepEqual(changed.sizeMmXYZ, size);
  assert.equal(preview(file, changed).Stem.indices, 6 * (64 * 16 - 2));
});

test("turned parts support selection, profile replacement, resizing and recoloring", (t) => {
  const { run, bad, file, put } = fixture(t);
  const base = { name: "Base", shape: "box", size: [80, 60, 8], center: [0, 0, 4], color: "#315966" };
  const stem = { ...base, name: "Stem", size: [20, 20, 120], center: [0, 0, 68], bevel: 1 };
  put("design.json", { parts: [base, stem] });
  const original = run("build", "design.json", "lamp");
  const pick = (m) => [m.glb.path, m.glb.blob, String(m.parts.find(p => p.name === "Stem").nodeIndex)];
  const change = (m, edit, output) => {
    put("edit.json", edit);
    return run("change-part", ...pick(m), "edit.json", output);
  };
  const shape = { shape: "turned", profile: [[0, 1], [.5, .4], [1, .8]] };
  put("edit.json", shape);
  bad(["change-part", ...pick(original), "edit.json", "bad"], /bevel/i);
  const turned = change(original, { ...shape, bevel: 0 }, "turned");
  const before = preview(file, turned);
  assert.deepEqual(before.Stem.color, preview(file, original).Stem.color);
  const resized = change(turned, { sizeFactor: [1.5, 1, 2] }, "resized");
  assert.deepEqual(resized.parts.find(p => p.name === "Stem").size, [30, 20, 240]);
  assert.deepEqual(preview(file, resized), before);
  const colored = run("recolor-part", ...pick(resized), "#00abcd", "colored");
  assert.deepEqual(colored.parts, resized.parts);
  assert.notDeepEqual(preview(file, colored).Stem.color, before.Stem.color);
  put("edit.json", { bevel: 1 });
  bad(["change-part", ...pick(colored), "edit.json", "bad"], /bevel/i);
  put("edit.json", { profile: shape.profile });
  bad(["change-part", ...pick(colored), "edit.json", "bad"], /profile/i);
  const tapered = change(colored, { shape: "turned", profile: [[0, 1], [1, .2]] }, "tapered");
  assert.deepEqual(tapered.parts, colored.parts);
  assert(preview(file, tapered).Stem.indices < before.Stem.indices);
  const box = change(tapered, { shape: "box", bevel: 1 }, "box");
  assert.deepEqual(preview(file, box).Base, before.Base);
  assert.deepEqual(preview(file, box).Stem.color, preview(file, colored).Stem.color);
  assert.equal(id(read(file(original.blend.path))), original.blend.blob);
});

test("turned profiles reject mismatched fields, collapsed rings, bad ranges and excess detail", (t) => {
  const { bad, file, put } = fixture(t);
  const stem = {
    name: "Leg", shape: "turned", size: [30, 40, 120], center: [0, 0, 60], color: "#995544",
  };
  for (const profile of [
    undefined, null, [[0, 1]], [[0, 1], [1]], [[0, 1], [1, true]],
    [[.1, 1], [1, .5]], [[0, 1], [.9, .5]], [[0, .8], [1, .5]],
    [[0, 1], [.6, .3], [.5, 1], [1, 1]], [[0, 1], [1 - 1e-12, .5], [1, 1]],
    [[0, 1], [1, 0]], [[0, 1], [1, 1e-15]], [[0, 1], [1, 1.01]],
    Array.from({ length: 17 }, (_, i) => [i / 16, 1]),
  ]) {
    put("bad.json", { parts: [{ ...stem, profile }] });
    bad(["build", "bad.json", "bad"], /profile/i);
  }
  for (const edit of [{ shape: "box" }, { shape: "cylinder" }, { bevel: .5 }]) {
    put("bad.json", { parts: [{ ...stem, profile: [[0, 1], [1, .5]], ...edit }] });
    bad(["build", "bad.json", "bad"], /profile|bevel/i);
  }
  for (const ext of ["blend", "glb", "scene.json"]) assert(!existsSync(file("bad." + ext)));
});
