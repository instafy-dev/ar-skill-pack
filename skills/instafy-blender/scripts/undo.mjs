// Only paths supplied by the caller determine which files we read. A saved
// record binds a specific editable scene, preview and original node mapping.
const recordLimit = 64 * 1024;
const previewLimit = 12 * 1024 ** 2;
const sceneLimit = 16 * 1024 ** 2;

// A manual .blend save may be newer than its record. Such a scene is still
// editable, but its previous GLB cannot be restored as a verified parent.
export function captureParent(source, sourceBlob, { input, hash, blend }) {
  const stem = source.slice(0, -6);
  try {
    const bytes = input(stem + ".scene.json", ".scene.json", recordLimit);
    const meta = JSON.parse(bytes);
    const glb = input(stem + ".glb", ".glb", previewLimit);
    if (savedTrio(stem, meta, glb, blend ?? input(source, ".blend", sceneLimit), hash) &&
        meta.blend.blob === sourceBlob) {
      return hash(bytes);
    }
  } catch {
    // Missing or unreadable optional history cannot authorize an undo.
  }
}

function savedTrio(base, meta, glb, blend, hash) {
  return meta.glb?.path === base + ".glb" && meta.glb.blob === hash(glb) && meta.glb.bytes === glb.length &&
    meta.blend?.path === base + ".blend" && meta.blend.blob === hash(blend) &&
    meta.blend.bytes === blend.length && typeof meta.blender === "string" &&
    Array.isArray(meta.sizeMmXYZ) && meta.sizeMmXYZ.length === 3 &&
    meta.sizeMmXYZ.every(n => Number.isFinite(n) && n > 0) && matchesParts(glb, meta.parts);
}

function matchesParts(preview, parts) {
  if (!Array.isArray(parts) || !parts.length || parts.length > 96 ||
      preview.length < 20 || preview.toString("latin1", 0, 4) !== "glTF" ||
      preview.readUInt32LE(4) !== 2 || preview.readUInt32LE(8) !== preview.length ||
      preview.toString("latin1", 16, 20) !== "JSON") return false;
  const length = preview.readUInt32LE(12);
  if (length > 2 * 1024 ** 2 || length + 20 > preview.length) return false;
  const { nodes, meshes } = JSON.parse(preview.subarray(20, 20 + length));
  return Array.isArray(nodes) && nodes.filter(n => n.mesh !== undefined).length === parts.length &&
    new Set(parts.map(p => p.name)).size === parts.length &&
    parts.every(({ name, nodeIndex }) => typeof name === "string" && Number.isInteger(nodeIndex) &&
      Number.isInteger(nodes[nodeIndex]?.mesh) && meshes?.[nodes[nodeIndex].mesh] &&
      nodes[nodeIndex].name === name);
}

// Both undo and repeat use the independently supplied record ID of the current
// save. No editable scene is opened until both complete trios are verified.
export function verifiedPair(current, expected, recordBlob, parent, { input, hash, required }) {
  const checks = [];
  function snapshot(path, extension, limit) {
    const data = input(path, extension, limit);
    checks.push(() => data.equals(input(path, extension, limit)));
    return data;
  }
  function revision(path, expectedRecord) {
    const glb = snapshot(path, ".glb", previewLimit);
    const base = path.slice(0, -4);
    const bytes = snapshot(base + ".scene.json", ".scene.json", recordLimit);
    required(hash(bytes) === expectedRecord, "Scene record changed. Check the saved revision.");
    const meta = JSON.parse(bytes);
    const blend = snapshot(base + ".blend", ".blend", sceneLimit);
    required(savedTrio(base, meta, glb, blend, hash),
      "Scene and preview must match their saved record.");
    return { meta, glb, blend };
  }

  const { meta: active } = revision(current, recordBlob);
  required(active.glb.blob === expected, "Preview changed. Reopen the current model.");
  required(current !== parent && active.parentRecordBlob && active.parentBlob,
    "No verified preceding revision. Check version history.");
  const { meta, glb, blend } = revision(parent, active.parentRecordBlob);
  required(active.parentBlob === meta.blend.blob &&
    (!active.selection || active.selection.blob === meta.glb.blob),
    "That scene is not the previous revision.");
  return { active, meta, glb, blend, recheck: () => required(checks.every(check => check()),
    "Scene changed during the operation. Reopen the latest version.") };
}

// No Blender process or installer is needed for undo.
export function undo(args, { input, hash, required, fileName, publish }) {
  const [, current, expected, recordBlob, parent, stem] = args;
  required(args.length === 6 && fileName.test(stem + ".scene.json"),
    "Use undo CURRENT.glb EXPECTED_PREVIEW_BLOB EXPECTED_RECORD_BLOB PARENT.glb OUTPUT.");
  const { active, meta, glb, blend, recheck } = verifiedPair(current, expected, recordBlob, parent,
    { input, hash, required });

  // Keep the restored version's own ancestry for a subsequent undo. Never
  // carry an edit's selection across revisions or overwrite an original.
  const restored = {
    blender: meta.blender, sizeMmXYZ: meta.sizeMmXYZ, parts: meta.parts,
    ...(meta.placement ? { placement: meta.placement } : {}),
    ...(meta.connections ? { connections: meta.connections } : {}),
    blend: { path: stem + ".blend", blob: meta.blend.blob, bytes: blend.length },
    glb: { path: stem + ".glb", blob: meta.glb.blob, bytes: glb.length },
    parentBlob: meta.parentBlob, parentRecordBlob: meta.parentRecordBlob,
    undoOf: active.blend.blob, undoOfRecordBlob: recordBlob,
  };
  const record = Buffer.from(JSON.stringify(restored, null, 2) + "\n");
  required(record.length <= recordLimit, "The restored scene record is too large.");
  recheck();
  publish([[restored.blend.path, blend], [restored.glb.path, glb], [stem + ".scene.json", record]]);
  return restored;
}
