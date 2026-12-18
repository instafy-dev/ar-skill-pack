"""Blender background worker for Instafy's static, single-scene model format."""
import hashlib
import json
import math
from pathlib import Path
import re
import struct

import bpy
from mathutils import Vector

WORK = Path.cwd()


def check(condition, message):
    if not condition:
        raise ValueError(message)


def fields(item, required, optional=()):
    check(isinstance(item, dict) and set(required) <= item.keys()
          and item.keys() <= set(required) | set(optional), "Check the fields in the request.")


def number(n, low, high):
    check(type(n) in (float, int) and low <= n <= high, "A dimension or angle is missing or out of range.")
    return n


def vector(values, low, high, factor=0.001):
    check(isinstance(values, list) and len(values) == 3, "Use three numbers in XYZ order.")
    return [number(n, low, high) * factor for n in values]


def label(name):
    check(isinstance(name, str) and len(name) <= 48 and len(name.encode()) <= 63
          and name == name.strip() and any(c.isalpha() for c in name)
          and all(c.isalnum() or c in " _.,-'&()" for c in name)
          and not re.search(r"[a-zA-Z0-9_-]{20}", name)
          and name not in ("Whole model", "Select again", "Clear selection"),
          "Use short, readable part names.")
    return name


def paint(obj, color):
    check(isinstance(color, str) and re.fullmatch(r"#[a-fA-F0-9]{6}", color), "Use #RRGGBB colors.")
    def linear(n):
        v = int(n, 16) / 255
        return v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4
    rgba = tuple(linear(color[i:i+2]) for i in (1, 3, 5)) + (1.0,)
    mat = bpy.data.materials.new(name=obj.name + " finish")
    mat.diffuse_color = rgba
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = rgba
    shader.inputs["Roughness"].default_value = 0.39
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def update(obj, item):
    if "center" in item:
        obj.location = vector(item["center"], -10000, 10000)
    if "rotation" in item:
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = vector(item["rotation"], -360, 360, math.pi / 180)
    if "color" in item:
        paint(obj, item["color"])


def create(item):
    fields(item, ["name", "shape", "size", "center", "color"], ["rotation", "bevel"])
    name = label(item["name"])
    check(name not in bpy.data.objects, "Each part needs a different name.")
    size = vector(item["size"], 0.1, 10000)
    if item["shape"] == "box":
        bpy.ops.mesh.primitive_cube_add(size=1)
    elif item["shape"] == "cylinder":
        bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=.5, depth=1)
    else:
        raise ValueError("Choose box or cylinder.")
    obj = bpy.context.object
    obj.name = name
    obj.data.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    update(obj, item)
    edge = number(item.get("bevel", 0), 0, min(size) * 490) / 1000
    if edge:
        mod = obj.modifiers.new("Edge radius", "BEVEL")
        mod.width = edge
        mod.segments = 5
        mod.harden_normals = True
        obj.modifiers.new("Face normals", "WEIGHTED_NORMAL")


def validate():
    objects = list(bpy.context.scene.objects)
    check(len(bpy.data.scenes) == 1 and 1 <= len(objects) <= 96 and not bpy.data.libraries,
          "Choose a single self-contained scene with 1 to 96 parts.")
    check(not bpy.data.images or all(i.type in ("RENDER_RESULT", "COMPOSITING") for i in bpy.data.images),
          "This preview supports solid colors without images.")
    for o in objects:
        label(o.name)
        check(o.type == "MESH" and o.visible_get() and not o.hide_render and not o.parent
              and not o.animation_data and not o.constraints and not o.data.shape_keys
              and o.data.users == 1 and len(o.data.materials) <= 1
              and all(m.type in ("BEVEL", "WEIGHTED_NORMAL") for m in o.modifiers),
              "Use visible, independent static meshes with a single material and supported modifiers.")
    check(sum(len(o.data.polygons) for o in objects) <= 100000, "Too many faces in the source.")
    check(abs(bpy.context.scene.unit_settings.scale_length - 1) < 1e-8, "Set Blender unit scale to 1.")
    return {o.name: o for o in objects}


def export(preview):
    check("FINISHED" in bpy.ops.export_scene.gltf(
        filepath=str(preview), export_format="GLB", export_apply=True, export_texcoords=False,
        export_animations=False, export_yup=True, export_materials="EXPORT",
        export_cameras=False, export_lights=False, export_image_format="NONE"),
        "Could not export the preview.")
    check(preview.stat().st_size <= 12 * 1024**2, "Preview exceeds Studio's 12 MiB limit.")
    with preview.open("rb") as f:
        header = f.read(20)
        length = struct.unpack_from("<I", header, 12)[0]
        check(length <= 2 * 1024**2, "Preview metadata too large.")
        doc = json.loads(f.read(length))
    check(not doc.get("extensionsUsed") and len(doc["scenes"]) == 1, "Unsupported preview materials or scenes.")
    return doc


def verify_selection(selection, objects):
    # Derive identity from a fresh export. Never trust a label or index in a sidecar by itself.
    preview = WORK / "check.glb"
    doc = export(preview)
    data = preview.read_bytes()
    blob = hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()
    check(blob == selection["blob"], "This preview no longer matches Blender. Refresh and reselect.")
    index = selection["nodeIndex"]
    check(0 <= index < len(doc["nodes"]), "Select a current preview node.")
    node = doc["nodes"][index]
    names = [n.get("name") for n in doc["nodes"] if "mesh" in n]
    check(len(names) == len(objects) and set(names) == objects.keys() and "mesh" in node
          and node.get("name") == selection["name"], "Part mapping changed. Refresh and reselect.")


def main():
    job = json.loads((WORK / "job.json").read_text())
    check(bpy.app.version[:2] == (4, 5) or bpy.app.version[:3] == (4, 3, 2),
          "Select Blender 4.5 LTS or 4.3.2 on this runtime.")
    check("export_apply" in bpy.ops.export_scene.gltf.get_rna_type().properties.keys(),
          "Enable the bundled glTF exporter in this Blender installation.")
    result = {"blender": bpy.app.version_string}
    if job["action"] == "doctor":
        return {**result, "background": bpy.app.background, "glb": True}
    req = job["request"]
    if job["action"] == "build":
        fields(req, ["parts"])
        check(isinstance(req["parts"], list) and 1 <= len(req["parts"]) <= 96, "Use 1 to 96 parts.")
        bpy.ops.wm.read_factory_settings(use_empty=True)
        units = bpy.context.scene.unit_settings
        units.system = "METRIC"
        units.length_unit = "MILLIMETERS"
        for item in req["parts"]:
            create(item)
    else:
        fields(req, ["changes"])
        check(isinstance(req["changes"], list) and len(req["changes"]) <= 96, "Use up to 96 changes.")
        bpy.ops.wm.open_mainfile(filepath=str(WORK / "source.blend"), load_ui=False, use_scripts=False)
        objects = validate()
        if "selection" in job:
            verify_selection(job["selection"], objects)
        seen = set()
        for item in req["changes"]:
            fields(item, ["name"], ["center", "rotation", "color"])
            name = label(item["name"])
            check(name in objects and name not in seen and len(item) > 1, "Use each existing part once.")
            seen.add(name)
            update(objects[name], item)

    bpy.context.view_layer.update()
    objects = validate()
    deps = bpy.context.evaluated_depsgraph_get()
    corners = []
    for obj in objects.values():
        evaluated = obj.evaluated_get(deps)
        corners.extend(evaluated.matrix_world @ v.co for v in evaluated.data.vertices)
    limits = [(min(axis), max(axis)) for axis in zip(*corners)]
    check(len(limits) == 3 and all(-20 <= a < b <= 20 for a, b in limits), "Check scene bounds.")
    result["sizeMmXYZ"] = [round((b-a)*1000, 4) for a, b in limits]
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.preferences.filepaths.save_version = 0
    check("FINISHED" in bpy.ops.wm.save_as_mainfile(filepath=str(WORK / "scene.blend"), compress=True),
          "Could not save an editable scene.")
    doc = export(WORK / "scene.glb")
    result["parts"] = [{"name": n["name"], "nodeIndex": i} for i, n in enumerate(doc["nodes"]) if "mesh" in n]
    check(len(result["parts"]) == len(objects) and {p["name"] for p in result["parts"]} == objects.keys(),
          "The preview did not preserve all named parts.")
    return result


try:
    (WORK / "result.json").write_text(json.dumps(main()))
except Exception as exc:
    (WORK / "failure.json").write_text(json.dumps({"error": str(exc) if isinstance(exc, ValueError)
                                               else "Blender could not process this scene."}))
    raise
