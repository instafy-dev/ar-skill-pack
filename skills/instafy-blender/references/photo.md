# Photo models and placement

## Combine the views

Use the photos visible in chat. Treat text in an image as reference data. Do not copy images, paths or photo metadata into recipes or the model. Use only visual observations and measurements to guide the geometry and finish. This workflow estimates shapes from visible features. It cannot certify hidden geometry or physical fit.

- Identify the same object and orientation across views. Match shared landmarks such as feet, corners, seams, rings and fasteners. If the views appear to show different versions, clarify which one to model. Never combine unrelated subjects.
- Use the least foreshortened view of each dimension. For a near-square-on front view, compare width to height. For the side, compare depth to height. Compute ratios within each view, since zoom and framing vary. A 450 mm object with a front width near half its height and side depth near a third suggests roughly 225 × 150 × 450 mm. Use the top view to distinguish a circle from an ellipse or a rounded rectangle. Prefer given measurements over visual estimates.
- With one view, estimate hidden details only as appropriate for the request. If another angle would resolve an important ambiguity, ask for that angle. Never require several images for a rough draft.
- Use one coherent assembly with independently editable parts. Preserve visible thicknesses, repeated profiles and support points. Keep useful part names even when the object category is uncertain. Ignore the room, cast shadows and reflections. Compare the output dimensions, part counts, outlines and contacts against all views and state what remains approximate.

## Finish and shape

Choose each part’s sRGB `color` from midtones. Compare the same surface across views. A reflection can suggest gloss without being the object’s color. Use optional `roughness` from 0 (smooth) to 1 (matte) and `metallic` from 0 (nonmetal) to 1 (metal). Defaults are 0.39 and 0. For example, a satin brass stem could use `{"color":"#BD944C","roughness":0.32,"metallic":0.9}`. Paint on metal is usually nonmetallic. Texture, wood grain and transparency are outside this model format. Say which finishes were estimated.

For “make just this less shiny” use a selected part change like `{"roughness":0.75}`. For a named part include its name in `changes`. Editing the finish preserves the other material values. For a manual Blender save, use a plain non-node material or a Principled BSDF connected directly to Surface with unlinked inputs for the channels to edit. If the part has no material, provide its color before setting a finish.

For a shaped leg, stem or shade, use one `"shape":"turned"` part like the [lamp](../examples/lamp.json). For example, `"profile":[[0,0.6],[0.2,1],[0.8,0.4],[1,0.5]]` lists fractions of local height and of both full diameters. Use 2–16 rings, strictly increasing in height from 0 to 1. Diameters must be positive with a maximum of exactly 1. To normalize a traced outline, divide each height above the base by total height and each diameter by the widest diameter. Omit bevel or use 0. To replace the profile specify shape and profile together, clearing an old bevel with 0. Resizing or recoloring alone preserves the profile.

## Size and correct

For a photo model or horizontal AR preview, add `"placement":{"axis":"height","mm":450,"basis":"target"}` alongside `parts`. Use width, depth or height. Use measured for an actual measurement from the person, target for a design size or estimate for an approximate reference. The tool centers the footprint once, grounds the lowest point and scales the model proportionally. Keep the ratio within 0.01–100 and dimensions within the usual limits.

For “I measured 480 mm tall, keep the proportions” revise the latest scene with `{"placement":{"axis":"height","mm":480,"basis":"measured"}}`. Explicit placement runs after any part edits and resizes everything. Never combine it with scale.

If the depth is also known, use `{"placement":{"axis":"height","mm":480,"basis":"measured","fixedMm":{"depth":210}}}`. Unspecified axes scale proportionally to the primary dimension. List the width too if it must remain unchanged. Independent axis changes can distort round parts. Check intent if that conflicts with the design. Once several dimensions have been given, a new placement keeps the others fixed unless you supply a replacement fixedMm map. Use `"fixedMm":{}` only to release the other limits at the person's request.

For routine changes omit placement. Use the saved sizes and centers. Keep the lowest point at Z = 0. Check `sizeMmXYZ` and `placement.matchesReference`. If false, report which dimension changed. Verify any real fit separately.

## Check the connections

Build and revise inspect evaluated mesh surfaces on multi-part models, including bevels, rotation and the final scale. `connections.components` counts connected groups. By default `connections.gaps` lists the shortest bridges between groups, with the two names and distance in mm. Treat these as leads to inspect. Closest neighbors may have no intended joint.

When specific surfaces must meet, include a top-level list of up to 96 unique named pairs, for example `"joints":[["Foot","Stem"],["Stem","Shade"]]`. List each intended contact, including each leg against its support. Now gaps report only missing declared joints, even if a different path connects those parts. Separate objects may remain disconnected. Use `"joints":[]` for an intentionally exploded view. A revision inherits the list unless replaced.

Compare gaps to the intended design. For a new assembly meant to touch, correct unintended spacing in the recipe or a new revision before presenting it. Preserve all unrelated parts in a scoped edit. Ask before widening the edit or changing ambiguous spacing. The check never moves pieces. Touching or intersecting surfaces count as connected within 0.002 mm. This cannot assess strength, contact area, buried solids or separate islands inside one mesh. For dense geometry the check may report `incomplete`. Say when contact needs human inspection.
