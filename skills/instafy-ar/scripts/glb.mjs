export const limit = 12 * 1024 * 1024;
export function check(value, message) {
  if (!value) throw new Error(message);
}

export function encode({ doc, bin }) {
  const json = Buffer.from(JSON.stringify(doc));
  const size = Math.ceil(json.length / 4) * 4;
  const length = 28 + size + bin.length;
  check(length <= limit, 'Output exceeds 12 MiB.');
  const file = Buffer.alloc(length, 32);
  file.write('glTF');
  file.writeUInt32LE(2, 4);
  file.writeUInt32LE(length, 8);
  file.writeUInt32LE(size, 12);
  file.write('JSON', 16);
  json.copy(file, 20);
  file.writeUInt32LE(bin.length, 20 + size);
  file.write('BIN\0', 24 + size);
  bin.copy(file, 28 + size);
  return file;
}

export function decode(file) {
  check(file.length >= 28 && file.toString('latin1', 0, 4) === 'glTF'
    && file.readUInt32LE(4) === 2 && file.readUInt32LE(8) === file.length,
    'Expected a binary glTF 2.0 file.');
  const size = file.readUInt32LE(12);
  check(size % 4 === 0 && size <= file.length - 28 && file.length % 4 === 0
    && file.toString('latin1', 16, 20) === 'JSON' && file.toString('latin1', 24 + size, 28 + size) === 'BIN\0'
    && file.readUInt32LE(20 + size) === file.length - 28 - size, 'Invalid GLB chunks.');
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.subarray(20, 20 + size)), (key, value) => {
    check(key !== 'uri', 'The model must be self-contained. URI references are unsupported.');
    check(!['extensions', 'extensionsUsed', 'extensionsRequired', 'sparse'].includes(key), 'GLB extensions and sparse accessors are unsupported.');
    check(typeof value !== 'number' || Number.isFinite(value), 'Invalid numeric value.');
    return value;
  });
  const bin = file.subarray(28 + size);
  check(doc?.asset?.version === '2.0' && Array.isArray(doc.buffers) && doc.buffers.length === 1
    && Number.isInteger(doc.buffers[0].byteLength) && bin.length - doc.buffers[0].byteLength >= 0
    && bin.length - doc.buffers[0].byteLength <= 3, 'Expected one embedded glTF 2.0 buffer.');
  return { doc, bin };
}

function vector(v, length) {
  check(Array.isArray(v) && v.length === length && v.every(Number.isFinite), 'Invalid transform vector.');
  return v;
}

// glTF matrices are stored in column-major order. Apply scale, rotation, then translation.
function matrix({ matrix, translation, scale, rotation }) {
  if (matrix !== undefined) {
    check(translation === undefined && scale === undefined && rotation === undefined, 'Mixed transform types.');
    vector(matrix, 16);
    check(matrix[3] === 0 && matrix[7] === 0 && matrix[11] === 0 && matrix[15] === 1, 'Expected an affine transform.');
    return matrix;
  }
  const [x,y,z,w] = rotation === undefined ? [0,0,0,1] : vector(rotation, 4);
  check(Math.abs(Math.hypot(x,y,z,w) - 1) < 0.0001, 'Expected a unit quaternion.');
  const [a,b,c] = scale === undefined ? [1,1,1] : vector(scale, 3);
  const t = translation === undefined ? [0,0,0] : vector(translation, 3);
  return [
    a*(1-2*(y*y+z*z)), a*2*(x*y+w*z), a*2*(x*z-w*y), 0,
    b*2*(x*y-w*z), b*(1-2*(x*x+z*z)), b*2*(y*z+w*x), 0,
    c*2*(x*z+w*y), c*2*(y*z-w*x), c*(1-2*(x*x+y*y)), 0,
    ...t, 1,
  ];
}

function multiply(a, b) {
  const product = Array(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < 4; k++) product[col*4+row] += a[k*4+row] * b[col*4+k];
    }
  }
  return vector(product, 16);
}

function lookup(list, id) {
  check(Array.isArray(list) && Number.isInteger(id) && id >= 0 && id < list.length,
    'Invalid scene reference.');
  return list[id];
}

// Read actual positions instead of trusting arbitrary min/max metadata. Support interleaved vertices.
function stream(doc, id, index) {
  const a = lookup(doc.accessors, id);
  const v = lookup(doc.bufferViews, a.bufferView);
  const size = index ? new Map([[5121, 1], [5123, 2], [5125, 4]]).get(a.componentType) : 12;
  check((index ? size && a.type === 'SCALAR' : a.type === 'VEC3' && a.componentType === 5126) && !a.normalized,
    'Expected float positions and unsigned indices.');
  const start = v.byteOffset ?? 0, offset = a.byteOffset ?? 0, stride = v.byteStride ?? size;
  check(v.buffer === 0 && [start, offset, v.byteLength, a.count, stride].every(n => Number.isSafeInteger(n) && n >= 0)
    && a.count > 0 && stride >= size && stride <= 252 && (index ? stride === size : stride % 4 === 0)
    && start + v.byteLength <= doc.buffers[0].byteLength && offset + (a.count-1)*stride + size <= v.byteLength,
    'Invalid vertex or index range.');
  return { start: start + offset, stride, count: a.count };
}

// The optional visitor receives a reused XYZ buffer for one triangle at a time.
export function measure({ doc, bin }, visitTriangle) {
  const triangle = visitTriangle && new Float64Array(9);
  check(Array.isArray(doc.scenes) && doc.scenes.length === 1 && (doc.scene ?? 0) === 0 && !doc.animations && !doc.skins,
    'Only single-scene static models are supported.');
  check(Array.isArray(doc.nodes) && doc.nodes.length <= 2048, 'Expected up to 2048 nodes.');
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const seen = new Set(), notes = [];
  let triangles = 0;
  function include(p, m) {
    check((p.mode ?? 4) === 4 && !p.targets, 'Only static triangle geometry is supported.');
    const pos = stream(doc, p.attributes?.POSITION, false);
    const idx = p.indices === undefined ? null : stream(doc, p.indices, true);
    const count = idx?.count ?? pos.count;
    triangles += count / 3;
    check(count % 3 === 0 && triangles <= 1_000_000, 'Expected complete triangles, at most one million.');
    for (let i = 0; i < count; i++) {
      const index = idx ? bin.readUIntLE(idx.start + i*idx.stride, idx.stride) : i;
      check(index < pos.count, 'Triangle index outside positions.');
      const off = pos.start + index*pos.stride;
      const x = bin.readFloatLE(off), y = bin.readFloatLE(off + 4), z = bin.readFloatLE(off + 8);
      for (let j = 0; j < 3; j++) {
        const d = m[j]*x + m[j+4]*y + m[j+8]*z + m[j+12];
        check(Number.isFinite(Math.fround(d)), 'Invalid coordinate.');
        min[j] = Math.min(min[j], d);
        max[j] = Math.max(max[j], d);
        if (triangle) triangle[3*(i%3)+j] = d;
      }
      if (triangle && i%3 === 2) visitTriangle(triangle);
    }
  }
  function visit(ids, parent, depth) {
    check(Array.isArray(ids) && depth <= 64, 'Invalid or deeply nested nodes.');
    for (const id of ids) {
      check(!seen.has(id), 'Each node must have one parent. Shared nodes or cycles are unsupported.');
      seen.add(id);
      const n = lookup(doc.nodes, id);
      check(n.skin === undefined && n.weights === undefined, 'Only static nodes are supported.');
      const world = multiply(parent, matrix(n));
      if (typeof n.extras?.note === 'string') {
        notes.push({ name: typeof n.name === 'string' ? n.name.slice(0, 80) : id, note: n.extras.note.slice(0, 400) });
      }
      if (n.mesh !== undefined) {
        const { primitives } = lookup(doc.meshes, n.mesh);
        check(Array.isArray(primitives) && primitives.length > 0, 'Missing mesh primitives.');
        primitives.forEach(p => include(p, world));
      }
      if (n.children !== undefined) visit(n.children, world, depth + 1);
    }
  }
  visit(doc.scenes[0].nodes, matrix({}), 1);
  check(triangles && seen.size === doc.nodes.length, 'Empty geometry or unreachable nodes.');
  return { min, max, triangles, notes };
}

export function inspect(model, targets) {
  const { min, max, triangles, notes } = measure(model);
  const span = max.map((v, i) => v - min[i]);
  // Check requested dimensions before rounding for display. Large offsets
  // can otherwise hide loss of precision in a transformed mesh.
  if (targets) check(targets.every((v, i) => v === undefined || Math.abs(span[i] - v) <= v * 1e-8),
    'Could not verify the requested size in the saved coordinate system.');
  const round = values => values.map(v => Number(v.toFixed(7)));
  return { unit: 'metre', size: round(span), min: round(min), max: round(max), triangles, notes };
}
