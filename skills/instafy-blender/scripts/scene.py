"""Blender background worker for Instafy's static, single-scene model format."""
import hashlib
import heapq
import json
import math
from pathlib import Path
import re
import struct

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import intersect_line_line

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


def factors(values):
    check(isinstance(values, list) and len(values) == 3
          and all(type(n) in (float, int) and .01 <= n <= 100 for n in values),
          "Use three XYZ scale factors between 0.01 and 100.")
    return values


def label(name):
    check(isinstance(name, str) and len(name) <= 48 and len(name.encode()) <= 63
          and name == name.strip() and any(c.isalpha() for c in name)
          and all(c.isalnum() or c in " _.,-'&()" for c in name)
          and not re.search(r"[a-zA-Z0-9_-]{20}", name)
          and name not in ("Whole model", "Select again", "Clear selection"),
          "Use short, readable part names.")
    return name


FINISH = {"color", "roughness", "metallic"}


def paint(obj, item):
    def linear(n):
        v = int(n, 16) / 255
        return v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4
    # A material can be shared after a manual save. Never repaint its other users.
    previous = obj.active_material
    check(previous is not None or "color" in item, "Set a color when creating a new material.")
    mat = previous.copy() if previous else bpy.data.materials.new(name=obj.name + " finish")
    if not previous:
        mat.use_nodes = True
    shader = None
    if mat.use_nodes:
        # A manual save may leave the original node disconnected, or renamed.
        outputs = [n for n in mat.node_tree.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output]
        check(len(outputs) == 1 and outputs[0].target == "ALL" and not outputs[0].mute,
              "Use one active Material Output for all renderers.")
        links = outputs[0].inputs["Surface"].links
        check(len(links) == 1 and not links[0].is_muted and links[0].from_node.type == "BSDF_PRINCIPLED"
              and not links[0].from_node.mute, "Connect a Principled BSDF directly to Surface.")
        shader = links[0].from_node
        for key in FINISH.intersection(item):
            socket = shader.inputs.get("Base Color" if key == "color" else key.title())
            check(socket is not None and not socket.is_linked, "Use unlinked solid material inputs.")
    if "color" in item:
        color = item["color"]
        check(isinstance(color, str) and re.fullmatch(r"#[a-fA-F0-9]{6}", color), "Use #RRGGBB colors.")
        rgba = tuple(linear(color[i:i+2]) for i in (1, 3, 5)) + (1.0,)
        mat.diffuse_color = rgba
        if shader:
            shader.inputs["Base Color"].default_value = rgba
    for key, default in (("roughness", .39), ("metallic", 0)):
        if key in item or not previous:
            value = item.get(key, default)
            check(type(value) in (float, int) and 0 <= value <= 1, "Use roughness and metallic in the range 0 to 1.")
            if shader:
                shader.inputs[key.title()].default_value = value
            else:
                setattr(mat, key, value)
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def update(obj, item):
    if "center" in item:
        obj.location = vector(item["center"], -10000, 10000)
    if "rotation" in item:
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = vector(item["rotation"], -360, 360, math.pi / 180)
    if FINISH.intersection(item):
        paint(obj, item)


def turned(bm, profile, size):
    # Leave several float32 steps between rings, including after centering.
    minimum = 2**-20
    check(isinstance(profile, list) and 2 <= len(profile) <= 16 and
          all(isinstance(p, list) and len(p) == 2 and
              type(p[0]) in (int, float) and 0 <= p[0] <= 1 and
              type(p[1]) in (int, float) and minimum <= p[1] <= 1 for p in profile),
          "Use a turned profile of 2 to 16 [height, diameter] pairs with positive diameters up to 1.")
    check(profile[0][0] == 0 and profile[-1][0] == 1 and
          all(b[0] - a[0] >= minimum for a, b in zip(profile, profile[1:])) and
          max(d for _, d in profile) == 1,
          "Profile heights must increase from 0 to 1 with distinct rings. The widest diameter must be 1.")

    x, y, z = size
    angles = [i * math.tau / 64 for i in range(64)]
    ellipse = [(x * math.cos(a) / 2, y * math.sin(a) / 2) for a in angles]
    previous = None
    for height, diameter in profile:
        ring = [bm.verts.new((u * diameter, v * diameter, z * (height - .5))) for u, v in ellipse]
        if previous is None:
            bm.faces.new(ring[::-1])
        else:
            # Share the seam and cap vertices. Wind the sides outwards and
            # smooth the curved surface while keeping both end faces flat.
            for i in range(len(ring)):
                bm.faces.new((previous[i-1], previous[i], ring[i], ring[i-1])).smooth = True
        previous = ring
    bm.faces.new(previous)
    bm.normal_update()


def primitive(mesh, item, size):
    # Replace only the explicitly requested geometry. Keep the same object,
    # its material slots, transform and live modifiers.
    shape = item.get("shape")
    check(("profile" in item) == (shape == "turned"), "Supply shape turned and profile together.")
    check(shape in ("box", "cylinder", "turned"), "Choose box, cylinder or turned.")
    matrix = Matrix.Diagonal(Vector(size)).to_4x4()
    bm = bmesh.new()
    try:
        if shape == "box":
            bmesh.ops.create_cube(bm, size=1, matrix=matrix)
        elif shape == "cylinder":
            bmesh.ops.create_cone(bm, segments=64, radius1=.5, radius2=.5,
                                  depth=1, cap_ends=True, cap_tris=False, matrix=matrix)
        else:
            turned(bm, item["profile"], size)
        bm.to_mesh(mesh)
        if shape == "turned":
            mesh["_instafy_turned"] = True
        elif "_instafy_turned" in mesh:
            del mesh["_instafy_turned"]
    finally:
        bm.free()


def mesh_size(obj):
    # Object.dimensions includes the evaluated bevel. Size edits refer to
    # the actual saved mesh in its own axes, before modifiers or rotation.
    return [max(axis) - min(axis) for axis in zip(*(v.co for v in obj.data.vertices))]


def check_size(size):
    check(len(size) == 3 and all(.1 <= round(d * 1000, 4) <= 10000 for d in size),
          "Use local dimensions from 0.1 to 10000 mm.")


def set_bevel(obj, item, limit):
    bevels = [m for m in obj.modifiers if m.type == "BEVEL"]
    check(len(bevels) <= 1 and all(m.offset_type == "OFFSET" for m in bevels),
          "Use one offset bevel per part before changing its geometry.")
    if "bevel" not in item:
        check(not bevels or bevels[0].width <= .49 * limit + 1e-8,
              "That size is too small for the existing bevel. Specify a smaller bevel or 0.")
        return
    width = item["bevel"]
    check(type(width) in (float, int) and 0 <= width <= limit * 490 + 1e-6,
          "Use a bevel from 0 to 49% of the smallest local dimension in mm.")
    if bevels:
        bevels[0].width = width / 1000
    elif width:
        mod = obj.modifiers.new("Edge radius", "BEVEL")
        mod.width = width / 1000
        mod.segments = 5
        mod.harden_normals = True
        if not any(m.type == "WEIGHTED_NORMAL" for m in obj.modifiers):
            obj.modifiers.new("Face normals", "WEIGHTED_NORMAL")


def finish_geometry(obj, item, size):
    # A bevel can cut past a narrow neck or across closely spaced rings.
    # Require explicit removal when changing a rounded part to a turned one.
    if obj.data.get("_instafy_turned"):
        check(item.get("bevel", 0) == 0 and ("bevel" in item or not any(
            m.type == "BEVEL" and m.width for m in obj.modifiers)),
            "Use bevel 0 on turned parts. Shape the outline with profile rings.")
    set_bevel(obj, item, min(size))


def create(item):
    fields(item, ["name", "shape", "size", "center", "color"], ["rotation", "bevel", "profile", "roughness", "metallic"])
    name = label(item["name"])
    check(name not in bpy.data.objects, "Each part needs a different name.")
    size = vector(item["size"], 0.1, 10000)
    obj = bpy.data.objects.new(name, bpy.data.meshes.new(name))
    bpy.context.scene.collection.objects.link(obj)
    primitive(obj.data, item, size)
    update(obj, item)
    finish_geometry(obj, item, size)


def reshape(obj, item):
    check("size" not in item or "sizeFactor" not in item,
          "Choose either size or sizeFactor for a part.")
    check(min(obj.scale) > 0 and all(s == 1 for s in obj.delta_scale),
          "Apply negative or delta scale in Blender before reshaping this part.")
    raw = mesh_size(obj)
    check(len(raw) == 3 and min(raw) > 0, "Choose a three-dimensional part to reshape.")
    size = [d * s for d, s in zip(raw, obj.scale)]
    if "size" in item:
        size = vector(item["size"], .1, 10000)
    elif "sizeFactor" in item:
        size = [d * s for d, s in zip(size, factors(item["sizeFactor"]))]
    check_size(size)
    # Keep any existing stretch on the modifiers, unless the user gives an
    # absolute bevel in mm. In that case bake the stretch into the mesh first.
    if "bevel" in item:
        obj.scale = (1, 1, 1)
    target = [d / s for d, s in zip(size, obj.scale)]
    if "shape" in item or "profile" in item:
        primitive(obj.data, item, target)
    else:
        ratio = Vector([d / old for d, old in zip(target, raw)])
        obj.data.transform(Matrix.Diagonal(ratio).to_4x4())
    finish_geometry(obj, item, target)


def scale_scene(objects, values, anchored=False):
    world = Matrix.Diagonal(Vector(factors(values)))
    center = Vector((0, 0, 0)) if anchored else Vector([(a + b) / 2 for a, b in bounds(objects)])
    for obj in objects.values():
        # A world-axis stretch can be a different local-axis stretch on
        # each part (for example a dial turned 90 degrees).
        basis = obj.matrix_world.to_3x3()
        check(basis.determinant() != 0, "Apply zero scales before resizing.")
        axes = basis.normalized()
        local = axes.transposed() @ world @ axes
        if any(abs(local[i][j]) > 1e-6 * max(values) for i in range(3) for j in range(3) if i != j):
            check(not any(m.type == "BEVEL" and m.width for m in obj.modifiers),
                  "That stretch would shear a rotated bevel. Scale uniformly or resize parts by name.")
            obj.data.transform((basis.inverted() @ world @ basis).to_4x4())
        else:
            obj.scale = [s * local[i][i] for i, s in enumerate(obj.scale)]
        offset = obj.matrix_world.translation - center
        obj.location += world @ offset - offset
    bpy.context.view_layer.update()
    for obj in objects.values():
        check_size([d * s for d, s in zip(mesh_size(obj), obj.matrix_world.to_scale())])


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
    return {n["name"]: i for i, n in enumerate(doc["nodes"]) if "mesh" in n}


def round_part(obj, index):
    """Recognize the two circular end rings of an unmodified cylinder mesh."""
    verts = obj.data.vertices
    if not 24 <= len(verts) <= 1024 or len(verts) % 2:
        return None
    matrix = obj.matrix_world
    axis = matrix.to_3x3().col[2].normalized()
    # A horizontal spindle has a meaningful floor clearance. Leave tilted
    # or deformed parts to the ordinary single-mesh editor.
    if abs(axis.z) > 1e-6 or not matrix.to_3x3().normalized().is_orthogonal:
        return None
    half = len(verts) // 2
    scale = matrix.to_scale()
    first = verts[0].co
    radius = math.hypot(first.x * scale.x, first.y * scale.y)
    depth = abs(first.z * scale.z) * 2
    if min(radius, depth) < .00004:
        return None
    rings = [[], []]
    for v in verts:
        x, y, z = (a*b for a, b in zip(v.co, scale))
        if abs(math.hypot(x, y) - radius) > 1e-7 or abs(abs(z) * 2 - depth) > 1e-7:
            return None
        rings[int(z > 0)].append(math.atan2(y, x))
    for angles in rings:
        angles.sort()
        if len(angles) != half or any(abs(b-a-math.tau/half) > 1e-4 for a, b in zip(angles, angles[1:])):
            return None
    return (index, obj, axis, radius, depth)


def related_parts(objects, indices, selection):
    # Infer only touching, coaxial stacks. Names, colors, and editable
    # sidecar metadata are never evidence of a geometric relationship.
    parts = [p for obj in objects.values() if (p := round_part(obj, indices[obj.name]))]
    picked = next((p for p in parts if p[0] == selection["nodeIndex"]), None)
    check(picked, "Select a supported round part or edit the single part.")
    axis = picked[2]
    parts = [p for p in parts if axis.cross(p[2]).length < 1e-5]

    def joined(a, b):
        delta = a[1].matrix_world.translation - b[1].matrix_world.translation
        return delta.cross(axis).length < 1e-6 and abs(delta.dot(axis)) <= (a[4]+b[4])/2 + 1e-6

    assemblies = []
    while parts:
        group = [parts.pop()]
        for member in group:
            for other in parts[:]:
                if joined(member, other):
                    group.append(other)
                    parts.remove(other)
        assemblies.append(sorted(group, key=lambda p: -p[3]))
    target = next(g for g in assemblies if picked in g)
    check(len(target) > 1 and all(a[3]-b[3] > 1e-6 for a, b in zip(target, target[1:])),
          "No unambiguous assembly here. Edit the single part or ask for clarification.")

    def profile(group):
        # Compare diameters, thicknesses and relative positions up to a
        # reflection along the spindle, so opposite sides can match.
        center = group[0][1].matrix_world.translation
        offsets = [(p[1].matrix_world.translation-center).dot(axis) for p in group]
        sign = next((1 if x > 0 else -1 for x in offsets if abs(x) > 1e-6), 1)
        return [(p[3], p[4], x*sign) for p, x in zip(group, offsets)]

    expected = profile(target)
    matches = [g for g in assemblies if g is not target and len(g) == len(target) and
               all(abs(x-y) < 1e-6 for a, b in zip(expected, profile(g)) for x, y in zip(a, b))]
    return [target, *sorted(matches, key=lambda g: g[0][0])]


def assembly_changes(request, groups):
    fields(request, ["scope", "groups"], ["diameterFactor", "anchor", "memberIndex", "color"])
    scope = request["scope"]
    check(scope == "assembly" or (scope == "matching" and len(groups) > 1),
          "Choose the selected assembly or its verified matches. "
          "To resize the remaining assemblies, inspect and save with repeat-size. Omit scope.")
    targets = groups[:1] if scope == "assembly" else groups
    expected = [[part[0] for part in group] for group in targets]
    supplied = request["groups"]
    check(supplied == expected and all(type(i) is int for group in supplied for i in group),
          "Scope changed. Check part-scope again and confirm the intended parts.")
    if "color" in request:
        fields(request, ["scope", "groups", "memberIndex", "color"])
        index = request["memberIndex"]
        check(type(index) is int and index in expected[0], "Choose a member of the selected assembly.")
        k = expected[0].index(index)
        return [{"name": group[k][1].name, "color": request["color"]} for group in targets]
    fields(request, ["scope", "groups", "diameterFactor", "anchor"])
    factor = number(request["diameterFactor"], .01, 100)
    check(request["anchor"] in ("center", "bottom"), "Keep the center or bottom fixed.")
    changes = []
    for group in targets:
        shift = group[0][3]*(factor-1) if request["anchor"] == "bottom" else 0
        for _, obj, *_ in group:
            # Keep each part's thickness and position along the spindle.
            obj.location.z += shift
            changes.append({"name": obj.name, "sizeFactor": [factor, factor, 1]})
    return changes


def previous_matches(job, resize):
    """Prove that resizing just the original pick produces the exact active preview."""
    fields(resize, ["diameterFactor", "anchor"] + ([] if job["action"] == "part-scope" else ["groups"]))
    previous = job["previousSelection"]
    check(previous["blob"] != job["selection"]["blob"], "The selected copy has not changed.")
    bpy.ops.wm.open_mainfile(filepath=str(WORK / "previous.blend"), load_ui=False, use_scripts=False)
    objects = validate()
    groups = related_parts(objects, verify_selection(previous, objects), previous)
    check(len(groups) > 1, "The previous selection has no matching assemblies.")
    change = {"scope": "assembly", "groups": [[p[0] for p in groups[0]]],
              "diameterFactor": resize["diameterFactor"], "anchor": resize["anchor"]}
    for edit in assembly_changes(change, groups):
        reshape(objects[edit["name"]], edit)
    bpy.context.view_layer.update()
    verify_selection(job["selection"], objects)
    # Blender invalidates object handles when opening the current save. Carry
    # only the identities established by the two verified exports.
    return [tuple(p[1].name for p in group) for group in groups]


def bounds(objects):
    deps = bpy.context.evaluated_depsgraph_get()
    corners = []
    for obj in objects.values():
        evaluated = obj.evaluated_get(deps)
        corners.extend(evaluated.matrix_world @ v.co for v in evaluated.data.vertices)
    limits = [(min(axis), max(axis)) for axis in zip(*corners)]
    check(len(limits) == 3 and all(-20 <= a < b <= 20 for a, b in limits), "Check scene bounds.")
    return limits


PLACEMENT = "_instafy_placement"


def place(objects, req):
    # Store only the reference in the editable scene. A later edit can change
    # the outer extent without changing what the person originally measured.
    scene = bpy.context.scene
    first = PLACEMENT not in scene
    explicit = "placement" in req
    limits = bounds(objects)
    if first and not explicit:
        return limits, {}
    ref = req["placement"] if explicit else json.loads(scene[PLACEMENT])
    fields(ref, ["axis", "mm", "basis"], ["fixedMm"])
    axes = ("width", "depth", "height")
    check(ref["axis"] in axes and ref["basis"] in ("measured", "target", "estimate"),
          "Use width, depth or height and a measured, target or estimate basis.")
    axis = axes.index(ref["axis"])
    mm = number(ref["mm"], .1, 10000)
    if explicit and not first and "fixedMm" not in ref:
        old = json.loads(scene[PLACEMENT])
        if old.get("fixedMm"):
            # A correction to one dimension should preserve the other confirmed
            # extents. Explicitly supply {} to return to proportional resizing.
            keep = {old["axis"]: old["mm"], **old["fixedMm"]}
            keep.pop(ref["axis"], None)
            ref = {**ref, "fixedMm": keep}
    fixed = ref.get("fixedMm", {})
    check(isinstance(fixed, dict) and fixed.keys() <= set(axes) - {ref["axis"]},
          "Use only other overall dimensions in fixedMm.")
    targets = {axis: mm, **{axes.index(k): number(v, .1, 10000) for k, v in fixed.items()}}
    if explicit:
        # Only the initial placement centers the footprint. A new handle on
        # one side must not cause the object to slide on subsequent edits.
        shift = Vector([(a+b)/2 if first else 0 for a, b in limits[:2]] + [limits[2][0]])
        for obj in objects.values():
            obj.location -= shift
        bpy.context.view_layer.update()
        # A second measured view can constrain the depth independently. Unspecified
        # axes retain their original proportion to the primary dimension.
        def ratio(i):
            low, high = limits[i]
            value = targets[i] / (1000 * (high-low))
            limit = min(100, max(.01, value))
            return limit if math.isclose(value, limit, rel_tol=1e-6) else value
        scale_scene(objects, [ratio(i if i in targets else axis) for i in range(3)], anchored=True)
        limits = bounds(objects)
        scene[PLACEMENT] = json.dumps(ref)
    # A part-only edit must never translate the other parts to compensate.
    check(abs(limits[2][0]) <= 1e-6,
          "Keep the lowest point on the ground. Adjust the edited center or explicitly place the whole model.")
    matches = all(abs((limits[i][1]-limits[i][0])*1000 - target) <= .001 for i, target in targets.items())
    check(not explicit or matches, "Could not match the requested outer dimension.")
    return limits, {"placement": {**ref, "matchesReference": matches}}


JOINTS = "_instafy_joints"
TOLERANCE = .000002  # Blender metres, 0.002 mm


def expected_joints(req, objects):
    scene = bpy.context.scene
    if "joints" not in req and JOINTS not in scene:
        return None  # No declared intent. Report the nearest gaps between groups.
    pairs = req["joints"] if "joints" in req else json.loads(scene[JOINTS])
    check(isinstance(pairs, list) and len(pairs) <= 96, "Use up to 96 joint pairs.")
    expected = set()
    for pair in pairs:
        check(isinstance(pair, list) and len(pair) == 2 and pair[0] != pair[1] and
              all(isinstance(n, str) and n in objects for n in pair),
              "Each joint needs two different current part names.")
        expected.add(tuple(sorted(pair)))
    check(len(expected) == len(pairs), "List each joint once.")
    if "joints" in req:
        scene[JOINTS] = json.dumps(pairs)
    return expected


class Surface:
    BATCH = 4096

    def __init__(self, obj):
        mesh = obj.data
        mesh.calc_loop_triangles()
        # A closed mesh typically has about two triangles per vertex.
        if not (0 < len(mesh.loop_triangles) <= 2 * self.BATCH and 0 < len(mesh.vertices) <= self.BATCH):
            raise OverflowError
        self.points = [obj.matrix_world @ v.co for v in mesh.vertices]
        self.limits = [(min(axis), max(axis)) for axis in zip(*self.points)]
        self.edges = [tuple(e.vertices) for e in mesh.edges]
        self.faces = [tuple(f.vertices) for f in mesh.loop_triangles]
        self.tree = BVHTree.FromPolygons(self.points, self.faces, all_triangles=True)

    def batches(self):
        # overlap() materializes every hit. Bound each call as before.
        if len(self.faces) <= self.BATCH:
            yield self.tree
            return
        for start in range(0, len(self.faces), self.BATCH):
            yield BVHTree.FromPolygons(self.points, self.faces[start:start + self.BATCH], all_triangles=True)

    def lower_bound(self, other):
        return math.hypot(*(max(a-d, c-b, 0) for (a, b), (c, d) in zip(self.limits, other.limits)))


def separation(a, b, lower, spend):
    # Crossing triangles, then vertex/face and interior edge/edge distances.
    # In particular, two flat crossed beams can touch without a vertex on either face.
    spend(len(a.points) + len(b.points))
    if lower <= TOLERANCE and any(x.overlap(y) for x in a.batches() for y in b.batches()):
        return 0
    gap = min(target.tree.find_nearest(v)[3] for source, target in ((a, b), (b, a)) for v in source.points)
    if gap <= TOLERANCE or gap <= lower + 1e-8:
        return gap
    if len(a.edges) > len(b.edges):
        a, b = b, a
    for i, j in a.edges:
        p, q = a.points[i], a.points[j]
        # At an interior minimum the connecting vector is normal to both edges.
        radius = math.hypot((p-q).length/2, gap)
        candidates = b.tree.find_nearest_range((p+q)*.5, radius)
        spend(3 * len(candidates))
        for _, _, index, _ in candidates:
            x, y, z = (b.points[k] for k in b.faces[index])
            for u, v in ((x, y), (y, z), (z, x)):
                pair = intersect_line_line(p, q, u, v)
                if pair:
                    s, t = pair
                    if (p-s).dot(q-s) <= 0 and (u-t).dot(v-t) <= 0:
                        gap = min(gap, (s-t).length)
                        if gap <= TOLERANCE or gap <= lower + 1e-8:
                            return gap
    return gap


def connections(objects, expected):
    # Bound diagnostics independently of export. A dense manual mesh should
    # produce an explicit incomplete check without preventing an ordinary edit.
    budget = 500000
    def spend(count):
        nonlocal budget
        budget -= count
        if budget < 0:
            raise OverflowError

    deps = bpy.context.evaluated_depsgraph_get()
    surfaces = {n: Surface(o.evaluated_get(deps)) for n, o in objects.items()}
    group = {n: n for n in objects}
    count = len(group)
    gaps = []
    # Evaluate cheap lower bounds first, then process exact distances in
    # ascending order. Without explicit joints, suggest only the shortest
    # bridges between disconnected groups, never every non-touching pair.
    queue = [(s.lower_bound(surfaces[m]), True, n, m) for n, s in surfaces.items() for m in surfaces if n < m]
    heapq.heapify(queue)
    while queue:
        gap, pending, n, m = heapq.heappop(queue)
        required = expected is not None and (n, m) in expected
        if not required and (group[n] == group[m] or (expected is not None and gap > TOLERANCE)):
            continue
        if pending:
            distance = separation(surfaces[n], surfaces[m], gap, spend)
            heapq.heappush(queue, (max(gap, distance), False, n, m))
            continue
        if gap > TOLERANCE:
            gaps.append({"between": [n, m], "mm": round(gap*1000, 4)})
            if required:
                continue
        elif group[n] != group[m]:
            count -= 1
        group = {key: group[n] if val == group[m] else val for key, val in group.items()}
    return {"components": count, "gaps": gaps, "toleranceMm": TOLERANCE*1000,
            **({"expectedJoints": len(expected)} if expected is not None else {})}


def revise(req, job):
    related = "selection" in job and isinstance(req, dict) and "related" in req
    if related:
        fields(req, ["related"])
    else:
        fields(req, [], ["changes", "add", "scale", "placement", "joints"])
        check("scale" not in req or "placement" not in req, "Choose either scale or placement.")
    changes = req.get("changes", [])
    additions = req.get("add", [])
    check(isinstance(changes, list) and len(changes) <= 96, "Use up to 96 changes.")
    check(isinstance(additions, list) and (additions or req.keys() - {"add"}),
          "Provide changes, scale, placement, joints or a list of parts to add.")
    previous = previous_matches(job, req["related"]) if "previousSelection" in job else None
    check("FINISHED" in bpy.ops.wm.open_mainfile(
        filepath=str(WORK / "source.blend"), load_ui=False, use_scripts=False),
        "Could not open the saved scene.")
    objects = validate()
    if job.get("authored"):
        check(not bpy.data.texts and not any(getattr(block, "animation_data", None)
                                             for block in bpy.data.user_map()),
              "Use static geometry without embedded scripts, drivers or animation.")
        for obj in objects.values():
            check(obj.data.polygons and not obj.data.color_attributes,
                  "Use mesh faces with solid materials instead of vertex colors.")
            check(len({loop.vertex_index for loop in obj.data.loops}) == len(obj.data.vertices),
                  "Remove loose vertices. Only faces contribute to the exported size.")
            check_size([d * abs(s) for d, s in zip(mesh_size(obj), obj.scale)])
    check(len(objects) + len(additions) <= 96, "Use at most 96 parts including additions.")
    if "selection" in job:
        selection = job["selection"]
        indices = verify_selection(selection, objects)
        if related:
            groups = related_parts(objects, indices, selection)
            operation = req["related"]
            if previous:
                # The resized assembly is no longer an exact match. Verify the
                # untouched set on this save without relaxing geometric equality.
                check(tuple(p[1].name for p in groups[0]) == previous[0], "Selected assembly changed.")
                groups = related_parts(objects, indices, {"nodeIndex": indices[previous[1][0]]})
                check({tuple(p[1].name for p in group) for group in groups} == set(previous[1:]),
                      "Remaining assemblies changed. Select the intended parts again.")
                operation = {**operation, "scope": "assembly" if len(groups) == 1 else "matching"}
            if job["action"] == "part-scope":
                return {"groups": [[p[0] for p in group] for group in groups],
                        "parts": [part_record(p[1], p[0]) for group in groups for p in group]}
            changes = assembly_changes(operation, groups)
        else:
            check(set(req) == {"changes"} and len(changes) == 1 and isinstance(changes[0], dict)
                  and changes[0].get("name") == selection["name"], "Edit only the selected part.")
    if "scale" in req:
        scale_scene(objects, req["scale"], anchored=PLACEMENT in bpy.context.scene)
    seen = set()
    geometry = {"size", "sizeFactor", "shape", "bevel", "profile"}
    for item in changes:
        fields(item, ["name"], ["center", "rotation", *FINISH, *geometry])
        name = label(item["name"])
        check(name in objects and name not in seen and len(item) > 1, "Use each existing part once.")
        seen.add(name)
        if geometry.intersection(item):
            reshape(objects[name], item)
        update(objects[name], item)
    for item in additions:
        create(item)
    return {"editedParts": [item["name"] for item in changes]} if related else {}


def part_record(obj, index):
    scale = obj.matrix_world.to_scale()
    return {"name": obj.name, "nodeIndex": index,
            "size": [round(d * abs(s) * 1000, 4) for d, s in zip(mesh_size(obj), scale)],
            "center": [round(d * 1000, 4) for d in obj.matrix_world.translation]}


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
        fields(req, ["parts"], ["placement", "joints"])
        check(isinstance(req["parts"], list) and 1 <= len(req["parts"]) <= 96, "Use 1 to 96 parts.")
        bpy.ops.wm.read_factory_settings(use_empty=True)
        units = bpy.context.scene.unit_settings
        units.system = "METRIC"
        units.length_unit = "MILLIMETERS"
        for item in req["parts"]:
            create(item)
    else:
        result.update(revise(req, job))
        if job["action"] == "part-scope":
            return result

    bpy.context.view_layer.update()
    objects = validate()
    limits, placement = place(objects, req)
    result.update(placement)
    try:
        expected = expected_joints(req, objects)
    except (ValueError, TypeError):
        if "joints" in req:
            raise
        # A manual save can rename or remove a part. Never repair by guessing its identity.
        result["connections"] = {"incomplete": "Review the saved joints and supply current part names."}
    else:
        try:
            if len(objects) > 1:
                result["connections"] = connections(objects, expected)
        except OverflowError:
            result["connections"] = {"incomplete": "Too much detail for a contact check."}
    result["sizeMmXYZ"] = [round((b-a)*1000, 4) for a, b in limits]
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.preferences.filepaths.save_version = 0
    check("FINISHED" in bpy.ops.wm.save_as_mainfile(filepath=str(WORK / "scene.blend"), compress=True),
          "Could not save an editable scene.")
    doc = export(WORK / "scene.glb")
    parts = [(i, n.get("name")) for i, n in enumerate(doc["nodes"]) if "mesh" in n]
    check(len(parts) == len(objects) and {name for _, name in parts} == objects.keys(),
          "The preview did not preserve all named parts.")
    result["parts"] = [part_record(objects[name], i) for i, name in parts]
    return result


try:
    (WORK / "result.json").write_text(json.dumps(main()))
except Exception as exc:
    (WORK / "failure.json").write_text(json.dumps({"error": str(exc) if isinstance(exc, ValueError)
                                               else "Blender could not process this scene."}))
    raise
