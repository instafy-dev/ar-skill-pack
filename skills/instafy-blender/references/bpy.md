# Native modeling with bpy

Use the existing Blender Python API. The only input code is the short script you write for this request. Supply UTF-8 on standard input (up to 64 KiB) with a quoted heredoc. Never interpolate workspace data into a shell or Python program. Use a fresh neutral output stem. For an imported skill use the command prefix from SKILL.md.

## Build

Start with an empty metric scene. Blender coordinates are **metres**, Z up. For a grounded object, put the bottom at Z = 0. For example, a ring-shaped pull with a 90 mm outer diameter needs a 40 mm major radius and a 5 mm tube radius.

```sh
blend-scene bpy pull <<'PY'
import bpy
bpy.ops.mesh.primitive_torus_add(major_radius=.040, minor_radius=.005,
    major_segments=64, minor_segments=16, location=(0, 0, .005))
ring = bpy.context.object
ring.name = "Pull"
for face in ring.data.polygons:
    face.use_smooth = True
mat = bpy.data.materials.new("Satin brass")
mat.use_nodes = True
p = mat.node_tree.nodes["Principled BSDF"].inputs
p["Base Color"].default_value = (.58, .34, .09, 1)
p["Metallic"].default_value = .85
p["Roughness"].default_value = .32
ring.data.materials.append(mat)
PY
```

Use ordinary Blender techniques such as mesh construction, curves with a bevel, boolean cuts or arrays. Convert curves to mesh and apply construction modifiers before finishing. Leave Blender in object mode. Use only modeling APIs. Do not save, export, install anything, access the network, launch processes or read other files. The launcher handles the draft and reopens it in a separate Blender process for validation and export.

## Keep the result editable

- Keep 1–96 visible, independent, unparented mesh objects in one scene. Give each part a unique short name (up to 48 characters) and its own mesh data. Remove loose vertices. Bake negative scales. Use at most 100,000 source faces total, dimensions from 0.1 to 10,000 mm per part and unit scale 1.
- Center each mesh around its local bounding box midpoint and place it with the object's location. The saved `center` is the world position of its origin. Later part resizes and shape replacements act about that point. Check floor contact after resizing an offset mesh.
- Keep only simple bevel and weighted normal modifiers live. Use one solid material per part with plain inputs. Python colors are linear. Avoid textures, linked assets, scripts, animation and vertex colors. Use functional names that stay accurate after a color or size change.
- Derive mating surfaces from shared dimensions. Check that supports reach their fittings and trim is visible outside its host. Favor smooth shading over dense tessellation. Contact checks support up to 4,096 vertices and 8,192 triangles per part within a shared work budget. Inspect `connections` as described in `references/photo.md`. Correct unintended gaps in a new design before presenting it. If a check is incomplete, inspect the intended joints yourself and flag any remaining uncertainty. Preserve unrelated parts in a scoped edit.
- To size a freeform model to a measured reference, verify the first result and use the normal `revise` placement step from `references/photo.md`. Preserve the measured footprint when making later changes.
- Check the returned dimensions, connections and node names. For an error, correct the indicated line or geometry and retry the requested change from the original verified source. A failed edit must never be treated as a saved version.

## Edit the saved geometry

Verify both files against the sibling record as described in SKILL.md. Pass the full Git blob ID of the **.blend** as a literal argument. For instance, to shape the named pull into a gentle wave, use a fresh script on the current save. Replace EXPECTED_GIT_BLOB with the verified source ID.

```sh
blend-scene bpy pull.blend EXPECTED_GIT_BLOB waved <<'PY'
import bpy, math
ring = bpy.data.objects["Pull"]
for v in ring.data.vertices:
    angle = math.atan2(v.co.y, v.co.x)
    v.co.z += .002 * (1 + math.cos(4 * angle))
ring.data.update()
PY
```

Only edit an explicitly named or whole design this way. For a Studio selection follow the verified part commands in `references/edits.md`. To resize or recolor an ordinary part, those commands also avoid rewriting its mesh by hand.
