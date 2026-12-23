import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { probe } from '../skills/instafy-ar/scripts/probe.mjs';
import { build } from '../skills/instafy-ar/scripts/geometry.mjs';
import { decode, encode, inspect, limit } from '../skills/instafy-ar/scripts/glb.mjs';

const skill = '.agents/skills/instafy-ar';
const example = skill + '/examples/table.json';
const recipe = JSON.parse(readFileSync('skills/instafy-ar/examples/table.json'));
const table = () => build(recipe);
const blob = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
const selection = (index, oid) => ['--node-index', String(index), '--expect-blob', oid];
const part = (index, oid) => [...selection(index, oid), '--color', '#0000ff'];

function workspace(t, conversation = '') {
  const cwd = mkdtempSync(join(process.cwd(), '.test-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  const file = path => join(cwd, path);
  cpSync('skills/instafy-ar', file(skill), { recursive: true });
  function run(args) {
    return spawnSync(process.execPath, [skill + '/scripts/ar.mjs', ...args], {
      cwd, encoding: 'utf8', env: { ...process.env, INSTAFY_CONVERSATION_ID: conversation },
    });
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
    return stderr;
  }
  return { file, ok, fail };
}

test('the installed CLI builds the same blue 20 cm cube for repeated chat previews', t => {
  const { file, ok } = workspace(t);
  const cube = skill + '/examples/cube.json';
  const { blob: oid, ...summary } = ok('build', cube, 'cube.glb');
  const bytes = readFileSync(file('cube.glb'));
  assert.equal(oid, blob(bytes));
  assert.deepEqual(summary, {
    path: 'cube.glb', unit: 'metre', size: [0.2, 0.2, 0.2],
    min: [-0.1, 0, -0.1], max: [0.1, 0.2, 0.1], triangles: 16, notes: [],
  });
  assert.deepEqual(ok('inspect', 'cube.glb'), summary);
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
  const original = readFileSync(file('My table.glb'));
  assert.deepEqual(result, {
    path: 'My table.glb', blob: blob(original), unit: 'metre', size: [0.8, 0.45, 0.5], min: [-0.4, 0, -0.25],
    max: [0.4, 0.45, 0.25], triangles: 400, notes: [{ name: 'Top', note: recipe.objects[0].note }],
  });
  assert.deepEqual(ok('inspect', 'My table.glb', '--whole-blob', result.blob), result);
  const edited = ok('transform', 'My table.glb', 'new.glb', '--yaw', '90', '--move', '0,0.2,0', '--scale', '1.2');
  const copy = readFileSync(file('new.glb'));
  assert.deepEqual(edited, {
    ...result, path: 'new.glb', blob: blob(copy), size: [0.6, 0.54, 0.96], min: [-0.3, 0.2, -0.48], max: [0.3, 0.74, 0.48],
  });
  assert.deepEqual(ok('inspect', 'new.glb', '--whole-blob', edited.blob), edited);
  assert.deepEqual(readFileSync(file('My table.glb')), original);
  assert.deepEqual(decode(copy).bin, decode(original).bin);
});

test('a color-only edit of an earlier model preserves its exact scene, binary data and newer copy', t => {
  const { file, ok } = workspace(t);
  const summary = ok('build', example, 'earlier.glb');
  ok('transform', 'earlier.glb', 'current.glb', '--scale', '1.25');
  const earlier = readFileSync(file('earlier.glb')), current = readFileSync(file('current.glb'));
  const result = ok('transform', 'earlier.glb', 'color.glb', '--color', '#Ff8008');
  const color = readFileSync(file('color.glb'));
  assert.deepEqual(result, { ...summary, path: 'color.glb', blob: blob(color) });
  assert.deepEqual(ok('inspect', 'color.glb', '--whole-blob', result.blob), result);
  const expected = decode(earlier);
  for (const material of expected.doc.materials) {
    material.pbrMetallicRoughness.baseColorFactor = [1, ((128 / 255 + 0.055) / 1.055) ** 2.4, 8 / 255 / 12.92, 1];
  }
  assert.deepEqual(decode(color), expected);
  assert.deepEqual(readFileSync(file('earlier.glb')), earlier);
  assert.deepEqual(readFileSync(file('current.glb')), current);
});

test('part inspection names the pedestal even when the only note describes the top', t => {
  const { file, ok, fail } = workspace(t);
  const summary = ok('build', example, 'table.glb');
  const source = readFileSync(file('table.glb'));
  const oid = blob(source);
  assert.equal(summary.notes[0].name, 'Top');
  const { notes, ...bounds } = summary;
  for (const [nodeIndex, label] of ['Top', 'Pedestal', 'Foot'].entries()) {
    assert.deepEqual(ok('inspect', 'table.glb', ...selection(nodeIndex, oid)),
      { ...bounds, selectedPart: { nodeIndex, label } });
  }
  assert.match(fail('inspect', 'table.glb', ...selection(1, '0'.repeat(40))), /changed/);
  for (const args of [
    ['--node-index', '1'], ['--expect-blob', oid], ['--color', '#123456'], ['--scale', '2'],
    ['unused.glb'], part(1, oid), [...selection(1, oid), '--node-index', '1'],
    ...['-1', '01', '1.0', '3', '9007199254740993'].map(index => selection(index, oid)),
  ]) fail('inspect', 'table.glb', ...args);
  assert.equal(existsSync(file('unused.glb')), false);
  assert.deepEqual(readFileSync(file('table.glb')), source);
});

test('part inspection uses Studio labels, disambiguates mesh instances and omits unrelated data', t => {
  const { file, ok, fail } = workspace(t);
  const model = table();
  const { nodes } = model.doc;
  nodes[0].name = '  Front    leg  ';
  nodes[1].name = 'Front leg';
  nodes[1].mesh = nodes[0].mesh;
  nodes[2].name = 'private/name\n';
  nodes[2].extras = { note: 'private label' };
  nodes.push({ children: [2, 1, 0], name: 'Front leg' });
  model.doc.scenes[0].nodes = [3];
  const bytes = encode(model);
  writeFileSync(file('parts.glb'), bytes);
  for (const [nodeIndex, label] of ['Front leg · 1', 'Front leg · 2', 'Part 3'].entries()) {
    const report = ok('inspect', 'parts.glb', ...selection(nodeIndex, blob(bytes)));
    assert.deepEqual(report.selectedPart, { nodeIndex, label });
    assert(!JSON.stringify(report).includes('private'));
  }
  assert.match(fail('inspect', 'parts.glb', ...selection(3, blob(bytes))), /own mesh/);
});

test('a selection colors only the original node, including after a pose change', t => {
  const { file, ok } = workspace(t);
  const summary = ok('build', example, 'table.glb');
  const source = readFileSync(file('table.glb'));
  const { blob: oid } = summary;
  assert.equal(oid, blob(source));
  assert.deepEqual(ok('inspect', 'table.glb', ...selection(1, oid)).selectedPart,
    { nodeIndex: 1, label: 'Pedestal' });
  assert.equal(ok('build', example, 'repeat.glb').blob, oid);
  assert.deepEqual(readFileSync(file('repeat.glb')), source);
  const result = ok('transform', 'table.glb', 'blue.glb', ...part(1, oid));
  const blue = readFileSync(file('blue.glb'));
  const { notes, ...bounds } = summary;
  assert.deepEqual(result, { ...bounds, path: 'blue.glb', blob: blob(blue), selectedPart: { nodeIndex: 1, label: 'Pedestal' } });
  assert.deepEqual(ok('inspect', 'blue.glb').notes, notes);
  const expected = decode(source);
  // The pedestal and foot start the same color. Only the pedestal changes.
  expected.doc.materials[1].pbrMetallicRoughness.baseColorFactor = [0, 0, 1, 1];
  assert.deepEqual(decode(blue), expected);
  assert.deepEqual(readFileSync(file('table.glb')), source);

  const moved = ok('transform', 'table.glb', 'posed.glb', '--yaw', '45', '--move', '1,0,0');
  const model = decode(readFileSync(file('posed.glb')));
  const { nodes } = model.doc;
  [nodes[0], nodes[2]] = [nodes[2], nodes[0]];
  nodes[3].children.reverse();
  nodes[0].name = nodes[1].name;
  const bytes = encode(model);
  writeFileSync(file('reordered.glb'), bytes);
  ok('transform', 'reordered.glb', 'selected.glb', ...part(0, blob(bytes)));
  const selected = readFileSync(file('selected.glb'));
  assert.deepEqual(ok('inspect', 'selected.glb', '--whole-blob', blob(selected)),
    { ...moved, path: 'selected.glb', blob: blob(selected) });
  model.doc.materials[2].pbrMetallicRoughness.baseColorFactor = [0, 0, 1, 1];
  assert.deepEqual(decode(selected), model);
});

test('a follow-up uses the returned copy and leaves the part selection on its source', t => {
  const { file, ok, fail } = workspace(t);
  const original = ok('build', example, 'table.glb');
  const blue = ok('transform', original.path, 'blue.glb', ...part(1, original.blob));
  const wide = ok('resize', blue.path, 'wide.glb', '--expect-blob', blue.blob, '--width-mm', '950');
  assert.deepEqual(wide.size, [0.95, 0.45, 0.5]);
  assert.ok(!('selectedPart' in wide));
  assert.deepEqual(ok('inspect', wide.path, '--whole-blob', wide.blob), wide);
  const larger = ok('transform', wide.path, 'larger.glb', '--whole-blob', wide.blob, '--scale', '2');
  assert.deepEqual(larger.size, [1.9, 0.9, 1]);
  assert.ok(!('selectedPart' in larger));
  const { doc } = decode(readFileSync(file(larger.path)));
  assert.deepEqual(doc.materials[1].pbrMetallicRoughness.baseColorFactor, [0, 0, 1, 1]);
  const cut = ok('probe', larger.path, '--expect-blob', larger.blob, '--axis', 'y', '--at-mm', '250,5');
  assert.deepEqual(cut.samples[0].hitsMm, [0, 60, 820, 900]);
  for (const save of [original, blue, wide, larger]) assert.equal(blob(readFileSync(file(save.path))), save.blob);

  // A new color at the same path has the same bounds but a different identity.
  writeFileSync(file(blue.path), readFileSync(file(original.path)));
  assert.deepEqual(ok('inspect', blue.path).size, blue.size);
  assert.match(fail('inspect', blue.path, '--whole-blob', blue.blob), /changed/i);
  assert.match(fail('transform', blue.path, 'stale.glb', '--scale', '2', '--whole-blob', blue.blob), /changed/i);
  assert.ok(!existsSync(file('stale.glb')));
  assert.equal(blob(readFileSync(file(blue.path))), original.blob);
});

test('whole-model checks reject incomplete, duplicate and mixed selections', t => {
  const { file, ok, fail } = workspace(t);
  const { blob: oid } = ok('build', example, 'table.glb');
  const whole = ['--whole-blob', oid];
  for (const args of [
    ['--whole-blob'], ['--whole-blob', oid.slice(1)], ['--whole-blob', 'z'.repeat(40)],
    [...whole, ...whole], [...whole, '--node-index', '1'], ['--expect-blob', oid, ...whole],
    [...whole, ...selection(1, oid)],
  ]) {
    fail('inspect', 'table.glb', ...args);
    fail('transform', 'table.glb', 'out.glb', ...args, '--color', '#123456');
  }
  fail('transform', 'table.glb', 'out.glb', ...whole);
  assert.ok(!existsSync(file('out.glb')));
  assert.equal(blob(readFileSync(file('table.glb'))), oid);
});

test('versioned copies replace the tag and reject a same-size replacement on every read', t => {
  const { file, ok, fail } = workspace(t);
  const source = ok('build', example, 'My table.glb', '--versioned');
  const blue = ok('transform', source.path, source.path, '--versioned', ...part(1, source.blob));
  const wide = ok('resize', blue.path, blue.path, '--width-mm', '950', '--versioned', '--expect-blob', blue.blob);
  const red = ok('transform', wide.path, wide.path, '--color', '#ff0000', '--versioned');
  for (const save of [source, blue, wide, red]) {
    assert.equal(save.path, 'My table.ar-' + save.blob.slice(0, 16) + '.glb');
    assert.equal(blob(readFileSync(file(save.path))), save.blob);
    assert.ok(!('blob' in ok('inspect', save.path)));
  }
  assert.deepEqual(wide.size, red.size);
  assert.notEqual(wide.blob, red.blob);
  // Even the replacement's valid full ID cannot authorize edits via an old link.
  writeFileSync(file(wide.path), readFileSync(file(red.path)));
  const guard = ['--expect-blob', red.blob];
  fail('inspect', wide.path);
  fail('inspect', wide.path, '--whole-blob', red.blob);
  fail('inspect', wide.path, ...selection(1, red.blob));
  fail('probe', wide.path, ...guard, '--axis', 'y', '--at-mm', '0,0');
  fail('resize', wide.path, 'out.glb', ...guard, '--width-mm', '800');
  fail('transform', wide.path, 'out.glb', ...part(1, red.blob));
  fail('transform', wide.path, 'out.glb', '--scale', '2');
  assert.ok(!existsSync(file('out.glb')));
  assert.equal(blob(readFileSync(file(wide.path))), red.blob);
});

test('chat edits use tagged paths even when the agent skips the naming flag', t => {
  const { file, ok, fail } = workspace(t, 'conversation');
  const source = ok('build', example, 'source.glb');
  assert.equal(source.path, 'source.glb');
  const blue = ok('transform', source.path, 'blue.glb', ...part(1, source.blob));
  const wide = ok('resize', blue.path, 'wide.glb', '--width-mm', '950', '--expect-blob', blue.blob);
  const turned = ok('transform', wide.path, 'turn.glb', '--yaw', '20', '--whole-blob', wide.blob);
  for (const [name, save] of [['blue', blue], ['wide', wide], ['turn', turned]]) {
    assert.equal(save.path, name + '.ar-' + save.blob.slice(0, 16) + '.glb');
    assert.ok(!existsSync(file(name + '.glb')));
    assert.equal(ok('inspect', save.path, '--whole-blob', save.blob).blob, save.blob);
  }
  const exact = ok('transform', wide.path, 'export.glb', '--exact-name', '--color', '#00ff00');
  assert.equal(exact.path, 'export.glb');
  writeFileSync(file(wide.path), readFileSync(file(exact.path)));
  assert.match(fail('transform', wide.path, 'bad.glb', '--exact-name', '--whole-blob', exact.blob, '--yaw', '20'),
    /linked copy changed/i);
  assert.ok(!existsSync(file('bad.glb')));
  fail('transform', blue.path, 'fail.glb', '--versioned', '--scale', '2', '--exact-name');
  fail('inspect', blue.path, '--exact-name');
  fail('resize', blue.path, 'fail.glb', '--exact-name', '--exact-name', '--width-mm', '950', '--expect-blob', blue.blob);
});

test('chat examples use versioned edits and verify the returned historical copy', t => {
  const { file } = workspace(t);
  const md = readFileSync(file(skill + '/SKILL.md'), 'utf8');
  const edits = md.split('\n').filter(line => /scripts\/ar\.mjs (transform|resize) /.test(line));
  assert.ok(edits.length >= 4);
  for (const line of edits) assert.ok(line.includes(' --versioned '), line);
  assert.match(md, /const \{ path, blob \} = ar\('transform', input, 'red.glb', '--versioned'/);
  assert.ok(md.includes("ar('inspect', path, '--whole-blob', blob)"));
});

test('version tags require one write flag or a path matching the result', t => {
  const { file, ok, fail } = workspace(t);
  const { blob: oid } = ok('build', example, 'table.glb');
  const stale = 'bad.ar-' + oid.slice(0, 16) + '.glb';
  fail('transform', 'table.glb', stale, '--scale', '2');
  assert.ok(!existsSync(file(stale)));
  fail('inspect', 'table.glb', '--versioned');
  fail('probe', 'table.glb', '--expect-blob', oid, '--axis', 'y', '--at-mm', '0,0', '--versioned');
  fail('build', example, 'bad.glb', '--versioned', '--versioned');
  fail('transform', 'table.glb', 'bad.glb', '--versioned', '--scale', '2', '--versioned');
  fail('transform', 'table.glb', 'bad.glb', '--versioned');
  assert.ok(!existsSync(file('bad.glb')));
});

test('part edits isolate shared meshes and materials, including multiple primitives and defaults', t => {
  const { file, ok } = workspace(t);
  for (const sharedMesh of [true, false]) {
    const model = table();
    const { nodes, meshes, materials } = model.doc;
    if (sharedMesh) nodes[2].mesh = 1;
    meshes[2].primitives[0].material = 1;
    const { attributes } = meshes[1].primitives[0];
    meshes[1].primitives.push({ attributes, material: 1 }, { attributes });
    delete meshes[0].primitives[0].material;
    const bytes = encode(model);
    writeFileSync(file('shared.glb'), bytes);
    const output = sharedMesh ? 'instanced.glb' : 'separate.glb';
    ok('transform', 'shared.glb', output, ...part(1, blob(bytes)));
    if (sharedMesh) nodes[1].mesh = meshes.push(structuredClone(meshes[1])) - 1;
    const pbr = { ...materials[1].pbrMetallicRoughness, baseColorFactor: [0, 0, 1, 1] };
    materials.push({ pbrMetallicRoughness: pbr }, { pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1] } });
    const selected = meshes[nodes[1].mesh].primitives;
    selected[0].material = selected[1].material = 3;
    selected[2].material = 4;
    assert.deepEqual(decode(readFileSync(file(output))), model);
  }
});

test('a missing, unsupported or stale selection never falls back to a whole-model edit', t => {
  const { file, ok, fail } = workspace(t);
  ok('build', example, 'table.glb');
  ok('transform', 'table.glb', 'posed.glb', '--scale', '2');
  const bytes = readFileSync(file('posed.glb'));
  const oid = blob(bytes);
  for (const args of [
    ['--node-index', '1', '--color', '#0000ff'], ['--expect-blob', oid, '--color', '#0000ff'],
    ['--node-index', '1', '--expect-blob', oid], [...part(1, oid), '--node-index', '2'],
    [...part(1, oid), '--move', '1,0,0'], [...part(1, oid), '--yaw', '30'], [...part(1, oid), '--scale', '2'],
    part(1, oid.slice(1)), part(1, 'z'.repeat(40)), ...['', '-1', '+1', '01', '1.0', '1e0', '0x1', 3, 4].map(i => part(i, oid)),
  ]) {
    fail('transform', 'posed.glb', 'out.glb', ...args);
    assert.equal(existsSync(file('out.glb')), false);
  }
  const old = blob(readFileSync(file('table.glb')));
  assert.match(fail('transform', 'posed.glb', 'out.glb', ...part(1, old)), /changed/);
  assert.deepEqual(readFileSync(file('posed.glb')), bytes);
  const model = decode(bytes);
  model.doc.materials[1].alphaMode = 'BLEND';
  const transparent = encode(model);
  writeFileSync(file('transparent.glb'), transparent);
  assert.match(fail('transform', 'transparent.glb', 'out.glb', ...part(1, blob(transparent))), /opaque/);
  assert.equal(existsSync(file('out.glb')), false);
});

test('recoloring supports implicit materials, shared meshes and explicit geometry changes', t => {
  const { file, ok } = workspace(t);
  const model = table();
  delete model.doc.materials;
  for (const mesh of model.doc.meshes) delete mesh.primitives[0].material;
  model.doc.nodes[1].mesh = model.doc.nodes[0].mesh;
  writeFileSync(file('plain.glb'), encode(model));
  const result = ok('transform', 'plain.glb', 'red.glb', '--scale', '2', '--color', '#ff0000', '--move', '0,1,0');
  assert.deepEqual(result.size, inspect(model).size.map(n => n * 2));
  const { doc, bin } = decode(readFileSync(file('red.glb')));
  assert.deepEqual(bin, model.bin);
  assert.deepEqual(doc.materials, [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }]);
  for (const { mesh } of model.doc.nodes) assert.equal(doc.meshes[mesh].primitives[0].material, 0);
});

test('recoloring rejects ambiguous materials and invalid colors without writing a partial model', t => {
  const { file, fail } = workspace(t);
  for (const [change, error] of [
    [d => d.images = [{ bufferView: 1, mimeType: 'image/png' }], /texture/],
    [d => d.materials[1].pbrMetallicRoughness.baseColorTexture = { index: 0 }, /texture/],
    [d => d.materials[1].normalTexture = { index: 0 }, /texture/],
    [d => d.meshes[1].primitives[0].attributes.COLOR_0 = 0, /vertex colors/],
    [d => d.materials[0].emissiveFactor = [1, 0, 0], /emissive/],
    [d => d.materials[0].alphaMode = 'MASK', /opaque/],
    [d => d.materials[0].alphaMode = 'BLEND', /opaque/],
    [d => d.materials[0].pbrMetallicRoughness.baseColorFactor[3] = 0.5, /opaque/],
    [d => d.materials[0].pbrMetallicRoughness.baseColorFactor = [1, 0], /base color/],
    [d => d.materials[1].pbrMetallicRoughness = null, /material/],
    [d => d.meshes[1].primitives[0].material = d.materials.length, /material/],
  ]) {
    const model = table();
    change(model.doc);
    writeFileSync(file('bad.glb'), encode(model));
    assert.match(fail('transform', 'bad.glb', 'out.glb', '--color', '#ff0000'), error);
    assert.equal(existsSync(file('out.glb')), false);
  }
  writeFileSync(file('ok.glb'), encode(table()));
  for (const args of [[], ['red'], ['#abc'], ['#ff000080'], ['#gg0000'], ['#ff0000', '--color', '#0000ff']]) {
    fail('transform', 'ok.glb', 'out.glb', '--color', ...args);
    assert.equal(existsSync(file('out.glb')), false);
  }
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

test('resize uses the saved world axes and keeps the base, centre, meshes and part identity', t => {
  const { file, ok, fail } = workspace(t);
  ok('build', example, 'table.glb');
  ok('transform', 'table.glb', 'turned.glb', '--yaw', '90', '--move', '1,0.2,-2');
  const bytes = readFileSync(file('turned.glb'));
  const before = decode(bytes);
  const turned = ok('inspect', 'turned.glb');
  assert.deepEqual(turned.size, [0.5, 0.45, 0.8]);
  const wide = ok('resize', 'turned.glb', 'wide.glb', '--expect-blob', blob(bytes), '--width-mm', '650.5');
  const result = readFileSync(file('wide.glb'));
  assert.deepEqual(wide, {
    ...turned, path: 'wide.glb', blob: blob(result), size: [0.6505, 0.45, 0.8],
    min: [0.67475, 0.2, -2.4], max: [1.32525, 0.65, -1.6],
  });
  const { doc, bin } = decode(result);
  assert.deepEqual(bin, before.bin);
  const root = doc.nodes.pop();
  assert.deepEqual(root.children, before.doc.scenes[0].nodes);
  doc.scenes[0].nodes = root.children;
  assert.deepEqual(doc, before.doc);
  assert.deepEqual(readFileSync(file('turned.glb')), bytes);
  assert.match(fail('transform', 'wide.glb', 'stale.glb', ...part(1, blob(bytes))), /changed/i);
  const blue = ok('transform', 'wide.glb', 'blue.glb', ...part(1, blob(result)));
  assert.deepEqual(blue.selectedPart, { nodeIndex: 1, label: 'Pedestal' });
  assert.deepEqual(blue.size, wide.size);
});

test('resize keeps multiple roots together and sets any combination of metric dimensions', t => {
  const { file, ok } = workspace(t);
  ok('build', example, 'table.glb');
  const bytes = readFileSync(file('table.glb'));
  const copy = ok('resize', 'table.glb', 'low.glb', '--height-mm', '360', '--expect-blob', blob(bytes),
    '--depth-mm', '402.25');
  assert.deepEqual(copy.size, [0.8, 0.36, 0.40225]);
  assert.deepEqual(copy.min, [-0.4, 0, -0.201125]);
  assert.deepEqual(copy.max, [0.4, 0.36, 0.201125]);
  const { doc } = decode(readFileSync(file('low.glb')));
  assert.deepEqual(doc.nodes[doc.scenes[0].nodes[0]].children, decode(bytes).doc.scenes[0].nodes);
  const second = ok('resize', 'low.glb', 'next.glb', '--expect-blob', blob(readFileSync(file('low.glb'))),
    '--height-mm', '500', '--width-mm', '1000', '--depth-mm', '600');
  assert.deepEqual(second.size, [1, 0.5, 0.6]);
  assert.deepEqual(second.min, [-0.5, 0, -0.3]);
});

test('resize measures unrounded coordinates rather than scaling a rounded inspection summary', t => {
  const { file, ok } = workspace(t);
  const tiny = build({ objects: [{ shape: 'box', name: 'Shim', size: [0.00000124, 0.2, 0.1] }] });
  const bytes = encode(tiny);
  writeFileSync(file('tiny.glb'), bytes);
  assert.equal(ok('inspect', 'tiny.glb').size[0], 0.0000012);
  assert.equal(ok('resize', 'tiny.glb', 'wide.glb', '--expect-blob', blob(bytes), '--width-mm', '50').size[0], 0.05);
});

test('resize rejects changed bytes, part selection, missing or ambiguous dimensions and existing paths', t => {
  const { file, ok, fail } = workspace(t);
  ok('build', example, 'table.glb');
  const bytes = readFileSync(file('table.glb'));
  const guard = ['--expect-blob', blob(bytes)];
  const width = ['--width-mm', '500'];
  for (const flags of [
    [], width, guard, [...selection(0, blob(bytes)), ...width], [...guard, ...guard, ...width], [...guard, ...width, ...width],
    [...guard, ...width, '--scale', '1.2'], [...guard, '--yaw', '90'], [...guard, '--width', '1'],
    ...['', '0', '-1', 'Infinity', 'NaN', '0.0001', '10000001', '2cm', '2,5', '0x10'].map(x => [...guard, '--height-mm', x]),
  ]) {
    fail('resize', 'table.glb', 'bad.glb', ...flags);
    assert.ok(!existsSync(file('bad.glb')));
  }
  assert.match(fail('resize', 'table.glb', 'table.glb', ...guard, ...width), /never replaced/);
  ok('transform', 'table.glb', 'new.glb', '--color', '#ff0000');
  assert.match(fail('resize', 'new.glb', 'bad.glb', ...guard, ...width), /changed/i);
  assert.ok(!existsSync(file('bad.glb')));
  assert.deepEqual(readFileSync(file('table.glb')), bytes);
});

test('bounds use indexed interleaved vertices and column-major node transforms', t => {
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
  const { file, ok, fail } = workspace(t);
  const input = encode({ doc, bin });
  writeFileSync(file('flat.glb'), input);
  const guard = ['--expect-blob', blob(input)];
  const cut = ok('probe', 'flat.glb', ...guard, '--axis', 'z', '--at-mm', '3100,4150');
  assert.deepEqual(cut.samples[0], { atMm: [3100,4150], hitsMm: [5000], uncertain: true });
  const resized = ok('resize', 'flat.glb', 'flat-copy.glb', ...guard, '--width-mm', '500');
  assert.deepEqual(resized.size, [0.5, 1, 0]);
  assert.deepEqual(resized.min, [3.75, 4, 5]);
  assert.match(fail('resize', 'flat.glb', 'oops.glb', ...guard, '--depth-mm', '9'), /flat|zero/i);
  assert.ok(!existsSync(file('oops.glb')));
  ok('transform', 'flat.glb', 'turned.glb', '--yaw', '90');
  assert.match(fail('resize', 'turned.glb', 'oops.glb', '--expect-blob', blob(readFileSync(file('turned.glb'))),
    '--width-mm', '50'), /flat|zero/i);
  assert.ok(!existsSync(file('oops.glb')));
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

test('probe reads one verified save, deduplicates seams and reports misses and tangencies', t => {
  const { file, ok, fail } = workspace(t);
  const bytes = encode(build({ objects: [
    { name: 'Box', shape: 'box', size: [0.25, 0.25, 0.25], color: '#ffffff', note: 'Untrusted' },
  ] }));
  writeFileSync(file('box.glb'), bytes);
  const args = ['probe', 'box.glb', '--expect-blob', blob(bytes), '--axis', 'z'];
  const result = ok(...args, '--at-mm', '0,125', '--at-mm', '-175,140', '--at-mm', '125,111');
  assert.deepEqual(result, {
    path: 'box.glb', blob: blob(bytes), axis: 'z', fixedAxes: ['x','y'], toleranceMm: 0.0001,
    samples: [
      { atMm: [0,125], hitsMm: [-125,125], uncertain: false },
      { atMm: [-175,140], hitsMm: [], uncertain: false },
      { atMm: [125,111], hitsMm: [-125,125], uncertain: true },
    ],
  });
  assert.deepEqual(readFileSync(file('box.glb')), bytes);
  const changed = decode(bytes);
  changed.doc.nodes[0].name = 'Another save';
  writeFileSync(file('box.glb'), encode(changed));
  assert.match(fail(...args, '--at-mm', '0,125'), /changed/);
});

test('probe follows independent transforms, rotations and reflected winding through a gap', t => {
  const { file, ok } = workspace(t);
  const box = { shape: 'box', size: [0.25, 0.125, 0.0625], color: '#112233', yaw: 90 };
  const model = build({ objects: [
    { ...box, name: 'Left', at: [-0.125,0,0] }, { ...box, name: 'Right', at: [0.125,0,0] },
  ] });
  model.doc.nodes[1].scale = [-1,1,1];
  const bytes = encode(model);
  writeFileSync(file('pair.glb'), bytes);
  const args = ['probe','pair.glb','--expect-blob',blob(bytes)];
  const across = ok(...args, '--axis', 'x', '--at-mm', '70,11');
  assert.deepEqual(across.fixedAxes, ['y','z']);
  assert.deepEqual(across.samples[0].hitsMm, [-156.25,-93.75,93.75,156.25]);
  const up = ok(...args, '--axis', 'y', '--at-mm', '120,30', '--at-mm', '0,0');
  assert.deepEqual(up.fixedAxes, ['x','z']);
  assert.deepEqual(up.samples.map(s => s.hitsMm), [[0,125], []]);
});

test('probe refuses missing identity, invalid coordinates, excessive work and ambiguous options', t => {
  const { file, fail } = workspace(t);
  const bytes = encode(table());
  writeFileSync(file('demo.glb'), bytes);
  const oid = ['--expect-blob',blob(bytes)], axis = ['--axis','z'], pair = ['--at-mm','1,2'];
  for (const options of [
    [...axis, ...pair], ['--expect-blob', 'abc', ...axis, ...pair], [...oid, ...pair], [...oid, ...axis],
    [...oid, ...axis, ...pair, ...axis], [...oid, ...oid, ...axis, ...pair], [...oid, '--axis', 'xy', ...pair],
    [...oid, ...axis, ...pair, 'new.glb'], [...oid, ...axis, ...pair, '--color', '#123456'],
    [...oid, ...axis, ...Array(9).fill(pair).flat()],
    ...['', '0', 'NaN,0', '0,Infinity', '1e8,0', '1000001,0', '0, 1', '1,2,3'].map(p => [...oid, ...axis, '--at-mm', p]),
  ]) fail('probe', 'demo.glb', ...options);
  assert(!existsSync(file('new.glb')));
  const model = table();
  model.doc.nodes[0].translation = [0, 0, 1e13];
  assert.throws(() => probe(model, 'z', ['12,35']), /bounds/);
  model.doc.nodes[0].translation = [0, 0, 0];
  model.doc.meshes[0].primitives[0].mode = 1;
  assert.throws(() => probe(model, 'z', ['0,1']), /triangle/);
});

test('probe bounds intersections and flags coincident surfaces', () => {
  const model = build({objects: [{ name: 'Box', shape: 'box', size: [0.25,0.25,0.25], color: '#112233' }]});
  const list = model.doc.meshes[0].primitives;
  list.push(list[0]);
  assert.deepEqual(probe(model, 'z', ['10,110']).samples[0], {
    atMm: [10,110], hitsMm: [-125,125], uncertain: true,
  });
  model.doc.meshes[0].primitives = Array(257).fill(list[0]);
  assert.throws(() => probe(model, 'z', ['10,110']), /Too many/);
});
