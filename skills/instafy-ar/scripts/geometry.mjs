import { check, measure } from './glb.mjs';

export function pose(at = [0, 0, 0], yaw = 0, scale = 1) {
  check(Array.isArray(at) && at.length === 3 && at.every(Number.isFinite), 'Expected x,y,z in metres.');
  check(Number.isFinite(yaw), 'Yaw must be in degrees.');
  check(Number.isFinite(scale) && scale > 0, 'Scale must be positive.');
  const half = (yaw % 360) * Math.PI / 360;
  return { translation: at, rotation: [0, Math.sin(half), 0, Math.cos(half)], scale: [scale, scale, scale] };
}

// Resize the measured scene, including the poses of all its roots. A single
// parent keeps a scan's adjacent surfaces together and preserves node IDs.
export function resize(model, metres) {
  const { min, max } = measure(model);
  const spans = max.map((v, i) => v - min[i]);
  // Rotating a flat mesh by a quarter turn can leave a tiny nonzero residue.
  const tolerance = 8 * Number.EPSILON * Math.max(...spans);
  const scale = spans.map((span, i) => {
    if (metres[i] === undefined) return 1;
    check(span > tolerance, 'Cannot resize a flat axis with zero extent.');
    const factor = metres[i] / span;
    check(Number.isFinite(Math.fround(factor)) && Math.fround(factor) > 0, 'Scale outside the model format range.');
    return factor;
  });
  const translation = scale.map((factor, i) => {
    const anchor = i === 1 ? min[i] : (min[i] + max[i]) / 2;
    return anchor * (1 - factor);
  });
  const { doc } = model;
  const root = { children: doc.scenes[0].nodes, scale, translation };
  doc.scenes[0].nodes = [doc.nodes.push(root) - 1];
  return model;
}

export function linearColor(hex = '#387aaf') {
  check(typeof hex === 'string' && /^#[\da-f]{6}$/i.test(hex), 'Use a six-digit hex color such as #387aaf.');
  const rgb = hex.slice(1).match(/../g).map(channel => {
    const s = parseInt(channel, 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return [...rgb, 1];
}

// inspect() has already checked the scene tree and mesh references. Only change
// materials in use. Validate all of them before changing any shared material.
export function recolor(doc, hex, nodeIndex) {
  const color = linearColor(hex);
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
  const textureError = 'Cannot recolor textured models. Use a solid, untextured GLB.';
  check(doc.images === undefined && doc.textures === undefined, textureError);
  check(doc.materials === undefined || Array.isArray(doc.materials), 'Invalid materials list.');
  const materials = doc.materials ?? [];
  const selected = doc.nodes[nodeIndex];
  if (nodeIndex !== undefined) {
    check(Number.isSafeInteger(nodeIndex) && selected?.mesh !== undefined,
      'Select a glTF node with its own mesh in this model.');
  }
  const sharedMesh = selected && doc.nodes.some(node => node !== selected && node.mesh === selected.mesh);
  const used = new Set(), sharedMaterials = new Set();
  const meshes = new Set(doc.nodes.map(node => node.mesh));
  meshes.delete(undefined);
  for (const mesh of meshes) {
    for (const primitive of doc.meshes[mesh].primitives) {
      check(!Object.keys(primitive.attributes).some(key => key.startsWith('COLOR_')),
        'Cannot recolor models with vertex colors.');
      const id = primitive.material;
      if (id === undefined) continue;
      if (selected && (sharedMesh || mesh !== selected.mesh)) sharedMaterials.add(id);
      check(Number.isInteger(id) && id >= 0 && id < materials.length && record(materials[id]),
        'Invalid material reference.');
      const material = materials[id];
      if (used.has(material)) continue;
      const { pbrMetallicRoughness: pbr = {}, alphaMode = 'OPAQUE', emissiveFactor = [0, 0, 0] } = material;
      check(record(pbr) && (pbr.metallicFactor === undefined || unit(pbr.metallicFactor))
        && (pbr.roughnessFactor === undefined || unit(pbr.roughnessFactor)), 'Invalid material properties.');
      check(![material, pbr].some(item => Object.keys(item).some(key => key.endsWith('Texture'))), textureError);
      check(Array.isArray(emissiveFactor) && emissiveFactor.length === 3 && emissiveFactor.every(n => n === 0),
        'Cannot recolor emissive materials.');
      const { baseColorFactor: base = [1, 1, 1, 1] } = pbr;
      check(Array.isArray(base) && base.length === 4 && base.every(unit), 'Invalid base color.');
      check(alphaMode === 'OPAQUE' && base[3] === 1, 'Recoloring requires opaque materials.');
      used.add(material);
    }
  }
  // Keep the original node index and all geometry accessors. Fork just the
  // mesh and materials that other nodes would otherwise see change.
  if (sharedMesh) {
    selected.mesh = doc.meshes.push(structuredClone(doc.meshes[selected.mesh])) - 1;
  }
  const edited = new Map();
  for (const mesh of selected ? [selected.mesh] : meshes) {
    for (const primitive of doc.meshes[mesh].primitives) {
      const id = primitive.material;
      if (!edited.has(id)) {
        // All primitives without a material share the implicit glTF default.
        let next = id;
        if (id === undefined || sharedMaterials.has(id)) {
          doc.materials = materials;
          next = materials.push(id === undefined ? {} : structuredClone(materials[id])) - 1;
        }
        materials[next].pbrMetallicRoughness ??= {};
        materials[next].pbrMetallicRoughness.baseColorFactor = color;
        edited.set(id, next);
      }
      primitive.material = edited.get(id);
    }
  }
}

// Sweep a clockwise outline in XZ up the Y axis. Each face has its own normals.
function solid({ shape, size, radius, height }) {
  const box = shape === 'box';
  check(box || shape === 'cylinder', 'Use box or cylinder.');
  const dimensions = box ? size : [radius, height];
  check(Array.isArray(dimensions) && dimensions.length === (box ? 3 : 2)
    && dimensions.every(m => Number.isFinite(m) && m >= 0.000001 && m <= 10000),
    'Dimensions must be positive metres between 0.000001 and 10000.');
  const [x, h, z] = box ? [size[0] / 2, size[1], size[2] / 2] : [radius, height, radius];
  const ring = box ? [[x, z], [x, -z], [-x, -z], [-x, z]] :
    Array.from({ length: 48 }, (_, i) => [x * Math.cos(i * Math.PI / 24), -z * Math.sin(i * Math.PI / 24)]);
  const positions = [], normals = [];
  function face(normal, ...points) {
    for (const point of points) {
      positions.push(...point);
      normals.push(...normal);
    }
  }
  for (let i = 0; i < ring.length; i++) {
    const [u, v] = ring[i], [r, s] = ring[(i + 1) % ring.length];
    const a = [u, 0, v], b = [r, 0, s], c = [u, h, v], d = [r, h, s];
    const length = Math.hypot(v - s, r - u);
    face([(v - s) / length, 0, (r - u) / length], a, b, d, a, d, c);
    face([0, 1, 0], [0, h, 0], c, d);
    face([0, -1, 0], [0, 0, 0], b, a);
  }
  return { positions, normals, min: [-x, 0, -z], max: [x, h, z] };
}

export function build(recipe) {
  const objects = recipe?.objects;
  check(Array.isArray(objects) && objects.length > 0 && objects.length <= 128 &&
    Object.keys(recipe).length === 1, 'Expected a JSON object with an objects list of 1–128 parts.');
  const doc = { asset: { version: '2.0', generator: 'Instafy AR' }, scene: 0,
    scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], buffers: [],
    bufferViews: [], accessors: [] };
  const chunks = [];
  let offset = 0;
  function vectors(values, bounds = {}) {
    const data = Buffer.alloc(values.length * 4);
    values.forEach((value, i) => data.writeFloatLE(value, i * 4));
    const bufferView = doc.bufferViews.push({ buffer: 0, byteLength: data.length, byteOffset: offset, target: 34962 }) - 1;
    chunks.push(data);
    offset += data.length;
    return doc.accessors.push({ bufferView, componentType: 5126, count: values.length / 3, type: 'VEC3', ...bounds }) - 1;
  }
  for (const part of objects) {
    check(part && typeof part === 'object', 'Every part must be an object.');
    const { shape, name, note, color, at, yaw } = part;
    const keys = ['shape', 'name', 'note', 'color', 'at', 'yaw', ...(shape === 'box' ? ['size'] : ['radius', 'height'])];
    check(Object.keys(part).every(key => keys.includes(key)), 'Unexpected part property. Check the recipe format.');
    check(typeof name === 'string' && name.trim() && name.length <= 80 && !doc.nodes.some(n => n.name === name),
      'Each part needs a unique name up to 80 characters.');
    check(note === undefined || (typeof note === 'string' && note.length <= 400), 'Notes must be text up to 400 characters.');
    const { positions, normals, min, max } = solid(part);
    const attributes = {
      POSITION: vectors(positions, { min: min.map(Math.fround), max: max.map(Math.fround) }),
      NORMAL: vectors(normals),
    };
    const material = doc.materials.push({ pbrMetallicRoughness: {
      baseColorFactor: linearColor(color), metallicFactor: 0, roughnessFactor: 0.72,
    } }) - 1;
    const mesh = doc.meshes.push({ primitives: [{ attributes, material }] }) - 1;
    const node = { name, mesh, ...pose(at, yaw) };
    if (note) node.extras = { note };
    doc.scenes[0].nodes.push(doc.nodes.push(node) - 1);
  }
  doc.buffers.push({ byteLength: offset });
  return { doc, bin: Buffer.concat(chunks) };
}
