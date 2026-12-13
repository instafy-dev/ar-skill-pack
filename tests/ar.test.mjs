import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { build } from '../skills/instafy-ar/scripts/geometry.mjs';
import { decode, encode, inspect, limit } from '../skills/instafy-ar/scripts/glb.mjs';

const skill = '.agents/skills/instafy-ar';
const example = skill + '/examples/table.json';
const recipe = JSON.parse(readFileSync('skills/instafy-ar/examples/table.json'));
const table = () => build(recipe);

function workspace(t) {
  const cwd = mkdtempSync(join(process.cwd(), '.test-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  const file = path => join(cwd, path);
  cpSync('skills/instafy-ar', file(skill), { recursive: true });
  function run(args) {
    return spawnSync(process.execPath, [skill + '/scripts/ar.mjs', ...args], { cwd, encoding: 'utf8' });
  }
  function ok(...args) {
    const { status, stderr, stdout } = run(args);
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout);
  }
  function fail(...args) {
    const { status, stderr } = run(args);
    assert.equal(status, 1, JSON.stringify(args));
    assert.ok(stderr.length > 0);
  }
  return { file, ok, fail };
}

test('the installed CLI builds the same blue 20 cm cube for repeated chat previews', t => {
  const { file, ok } = workspace(t);
  const cube = skill + '/examples/cube.json';
  const summary = ok('build', cube, 'cube.glb');
  assert.deepEqual(summary, {
    path: 'cube.glb', unit: 'metre', size: [0.2, 0.2, 0.2],
    min: [-0.1, 0, -0.1], max: [0.1, 0.2, 0.1], triangles: 16, notes: [],
  });
  assert.deepEqual(ok('inspect', 'cube.glb'), summary);
  const bytes = readFileSync(file('cube.glb'));
  const { doc } = decode(bytes);
  assert.equal(doc.nodes[0].name, 'Blue cube');
  const [red, green, blue] = doc.materials[0].pbrMetallicRoughness.baseColorFactor;
  assert.ok(blue > green && blue > red);
  ok('build', cube, 'cube-2.glb');
  assert.deepEqual(readFileSync(file('cube-2.glb')), bytes);
});

test('standalone installed folder builds, saves, inspects and transforms a metric model', t => {
  const { file, ok } = workspace(t);
  const md = readFileSync(file(skill + '/SKILL.md'), 'utf8');
  assert.match(md, /^---\nname: instafy-ar\ndescription: .+\nrouting_keywords: .+\n---/);
  assert.match(md, /^## Getting started$/m);
  const result = ok('build', example, 'My table.glb');
  assert.deepEqual(result, {
    path: 'My table.glb', unit: 'metre', size: [0.8, 0.45, 0.5], min: [-0.4, 0, -0.25],
    max: [0.4, 0.45, 0.25], triangles: 400, notes: [{ name: 'Top', note: recipe.objects[0].note }],
  });
  const original = readFileSync(file('My table.glb'));
  assert.deepEqual(ok('inspect', 'My table.glb'), result);
  const edited = ok('transform', 'My table.glb', 'new.glb', '--yaw', '90', '--move', '0,0.2,0', '--scale', '1.2');
  assert.deepEqual(edited, {
    ...result, path: 'new.glb', size: [0.6, 0.54, 0.96], min: [-0.3, 0.2, -0.48], max: [0.3, 0.74, 0.48],
  });
  assert.deepEqual(ok('inspect', 'new.glb'), edited);
  assert.deepEqual(readFileSync(file('My table.glb')), original);
  assert.deepEqual(decode(readFileSync(file('new.glb'))).bin, decode(original).bin);
});

test('faces are outward, normals are unit length and colors use linear RGB', () => {
  const { doc, bin } = table();
  const color = doc.materials[0].pbrMetallicRoughness.baseColorFactor;
  assert.ok(Math.abs(color[0] - 0.5520114) < 1e-6);
  for (const { primitives } of doc.meshes) {
    const { POSITION, NORMAL } = primitives[0].attributes;
    function vector(id, index) {
      const start = doc.bufferViews[doc.accessors[id].bufferView].byteOffset + index * 12;
      return [0, 4, 8].map(i => bin.readFloatLE(start + i));
    }
    const height = doc.accessors[POSITION].max[1];
    for (let i = 0; i < doc.accessors[POSITION].count; i += 3) {
      const a = vector(POSITION, i);
      const b = vector(POSITION, i + 1).map((v, j) => v - a[j]);
      const c = vector(POSITION, i + 2).map((v, j) => v - a[j]);
      const normal = vector(NORMAL, i);
      const cross = [b[1]*c[2]-b[2]*c[1], b[2]*c[0]-b[0]*c[2], b[0]*c[1]-b[1]*c[0]];
      assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-6);
      assert.ok(cross.reduce((d, v, j) => d + v*normal[j], 0) > 0);
      a[1] -= height / 2;
      assert.ok(a.reduce((d, v, j) => d + v*normal[j], 0) > 0);
    }
  }
});

test('bounds use indexed interleaved vertices and column-major node transforms', () => {
  const bin = Buffer.alloc(68);
  [0,0,0,4, 1,0,0,4, 0,1,0,4, 100,100,100,4].forEach((n, i) => bin.writeFloatLE(n, 4*i));
  bin.set([0,1,2], 64);
  const doc = {
    asset: { version: '2.0' }, scenes: [{ nodes: [0] }],
    nodes: [{ matrix: [2,0,0,0, 0,1,0,0, 0,0,1,0, 3,4,5,1], mesh: 0 }],
    buffers: [{ byteLength: 67 }],
    bufferViews: [{ buffer: 0, byteLength: 64, byteStride: 16 }, { buffer: 0, byteOffset: 64, byteLength: 3 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0,0,0], max: [100,100,100] },
      { bufferView: 1, componentType: 5121, count: 3, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  };
  const report = () => inspect(decode(encode({ doc, bin })));
  assert.deepEqual(report().min, [3,4,5]);
  assert.deepEqual(report().max, [5,5,5]);
  bin[64] = 4;
  assert.throws(report, /index outside/);
});

test('reject malformed, external, animated, cyclic and out-of-range models', () => {
  const file = encode(table());
  assert.throws(() => decode(file.subarray(0, -1)));
  file.writeUInt32LE(0xffffffff, 12);
  assert.throws(() => decode(file));
  for (const change of [
    d => d.buffers[0].uri = 'data:,',
    d => d.images = [{ uri: '../file.png' }],
    d => d.extensionsRequired = ['KHR_draco_mesh_compression'],
    d => d.animations = [{}],
    d => d.scenes.push(d.scenes[0]),
    d => d.nodes[0].children = [0],
    d => d.nodes[0].children = [1],
    d => d.nodes[0].rotation = [1,1,0,0],
    d => d.meshes[0].primitives[0].mode = 5,
    d => d.bufferViews[0].byteLength = 100000000,
    d => d.accessors[0].count = 1e9,
    (d, bin) => bin.writeFloatLE(NaN, 0),
  ]) {
    const model = table();
    change(model.doc, model.bin);
    assert.throws(() => inspect(decode(encode(model))), String(change));
  }
});

test('strict recipes protect units, annotations, size and transforms', () => {
  for (const bad of [{ size: [1, 0, 2] }, { size: '3cm' }, { at: [1, 2] }, { yaw: '90' },
    { color: 'red' }, { note: 'x'.repeat(401) }, { name: '' }, { shape: 'sphere' }, { width: 1 }]) {
    assert.throws(() => build({ objects: [{ ...recipe.objects[0], ...bad }] }));
  }
  assert.throws(() => build({ objects: [] }));
  assert.throws(() => build({ objects: Array(129).fill(recipe.objects[0]) }));
  assert.throws(() => build({ objects: [recipe.objects[0], recipe.objects[0]] }));
});

test('refuse unsafe filenames, overwrite, links, oversized input and invalid transforms', t => {
  const { file, ok, fail } = workspace(t);
  ok('build', example, 'original.glb');
  const original = readFileSync(file('original.glb'));
  symlinkSync('original.glb', file('alias.glb'));
  symlinkSync('.agents', file('alias'));
  for (const name of ['original.glb', 'alias.glb', 'alias/out.glb', '.agents/../out.glb',
    file('absolute.glb'), 'wrong.txt', 'x\\y.glb']) {
    fail('build', example, name);
  }
  assert.ok(!existsSync(file('out.glb')) && !existsSync(file('.agents/out.glb')));
  fail('inspect', 'alias.glb');
  fail('build', 'alias/skills/instafy-ar/examples/table.json', 'out.glb');
  for (const flags of [[], ['--scale','0'], ['--yaw','Infinity'], ['--move','2,,3'], ['--yaw','1','--yaw','2']]) {
    fail('transform', 'original.glb', 'out.glb', ...flags);
  }
  linkSync(file('original.glb'), file('linked.glb'));
  fail('inspect', 'linked.glb');
  writeFileSync(file('large.json'), ' '.repeat(256 * 1024) + JSON.stringify(recipe));
  fail('build', 'large.json', 'out.glb');
  writeFileSync(file('large.glb'), Buffer.alloc(limit + 1));
  fail('inspect', 'large.glb');
  assert.deepEqual(readFileSync(file('original.glb')), original);
  assert.equal(existsSync(file('out.glb')), false);
});
