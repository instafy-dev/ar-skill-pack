---
name: instafy-blender
description: Create an editable Blender scene and matching 3D preview, or revise named parts in an existing trusted scene from this skill. Use for explicit Blender requests, editable .blend files or follow-ups on these previews.
---

# Instafy Blender

## First use

On import, simply offer a first model, such as “Make a little radio with a cream dial.” This skill needs no setup conversation. Do not run any commands, availability probes or downloads on import.

## Running Blender

Work from the workspace root on the attached runtime. On an included installation, use `blend-scene` for creation and revisions and `scene-edit` for a selected part. The first command prepares Blender automatically on supported hosted Linux workers. Allow a few minutes on first use. Never switch workers, run an installer or fetch packages yourself.

For a space import, use Node 22+ and substitute `node .agents/skills/instafy-blender/scripts/blender.mjs` for either command. On Instafy Cloud Linux x64 and ARM64, when the user requests Blender work with this trusted import, add `--project-cache` immediately before the action. For example, run `node .agents/skills/instafy-blender/scripts/blender.mjs --project-cache build shelf.json shelf`. This lets the plugin prepare verified Debian packages in the space’s cache if Blender is missing. Use the same flag for revisions. On other machines use a trusted installation of Blender 4.5 LTS or 4.3.2.

Run `doctor` only when the person explicitly asks to test Blender. On an imported Cloud worker use `node .agents/skills/instafy-blender/scripts/blender.mjs --project-cache doctor` for that test. Report the Blender version and cache status or relay the specific failure. Keep the workspace intact on failure.

## Make a model

Write a short recipe JSON file in the workspace, using an unused name. Use the user's dimensions or explain the chosen defaults. For a more involved assembly, see `examples/radio.json` inside the skill. On hosted workers, find the examples in `/opt/instafy/skill-packs/instafy-blender/examples/`.

```json
{"parts":[{"name":"Shelf","shape":"box","size":[240,110,12],"center":[0,0,6],"color":"#315966","bevel":2}]}
```

- Use 1–96 unique, readable part names up to 48 characters. Use one solid color per part. Choose `box` or `cylinder`.
- Measurements are millimetres in Blender XYZ order, with Z up and front at negative Y. Size is the local width, depth and height before rotation, from 0.1 to 10,000 mm each. A cylinder runs along Z. Its first two dimensions are diameters. Center is absolute. Optional `rotation` is XYZ degrees. Optional `bevel` is a radius up to 49% of the smallest dimension.
- Use only simple filenames at the workspace root. For a recipe named `shelf.json`, run `blend-scene build shelf.json shelf`. Choose an unused output stem. The command creates a new editable scene, a GLB and a small scene record.

## Continue an edit

Use a trusted saved scene from this workflow. The command reads the actual Blender file, so a saved manual edit can survive a follow-up. It cannot see unsaved changes in another application. Ask for a save when necessary. Avoid unfamiliar .blend files, linked data, scripts, rigs, images and complex scenes.

For a **verified part selection** on a preview made by this skill, use its exact path, Git blob and original node index from Studio. After checking the requested revision and current saved copy, run `scene-edit recolor-part INPUT.glb EXPECTED_GIT_BLOB NODE_INDEX '#0047ab' NEWSTEM` for a color edit on a managed installation. Replace the sample color with the requested hex value. The local equivalent is `node .agents/skills/instafy-blender/scripts/blender.mjs recolor-part` with the same arguments. It compares a fresh export to the preview and verifies the mapping before touching the selected object. If a target is stale, ambiguous or unsupported, stop and ask to refresh and reselect. Never substitute a whole-model edit or a label guess.

For explicit named edits and manual refreshes, follow these steps.

1. Find the matching `.scene.json`. Compare the selected preview's path and Git blob to `glb` in the record. Use its `parts` to map a selected GLB node index to the exact object name. Resolve ambiguity with the user. Never carry a node index across files.
2. Check the current source with `git hash-object shelf.blend`. If it differs from the recorded `blend.blob`, the preview is stale. Review the saved edit and refresh to a new name with an empty changes list before using any old selection. If the selection is unclear, have the user select again.
3. For a color change, save `{"changes":[{"name":"Shelf","color":"#df693b"}]}` as `change.json`. Other supported changes are absolute `center` and `rotation`. Each object can occur once. Use `{"changes":[]}` for a fresh preview of a verified manual save.
4. Run `blend-scene revise shelf.blend EXPECTED_BLOB change.json shelf-v2` with the full verified source Git blob in place of EXPECTED_BLOB. Stop on any mismatch. Keep original scenes.

Verify the returned dimensions and parts. Give the actual relative GLB path in single backticks for Studio and the matching .blend path for further work. Studio opens GLBs directly from these links. Web preview services and site cards are unrelated. Keep the scene record alongside them. A preview is not a printability check.
