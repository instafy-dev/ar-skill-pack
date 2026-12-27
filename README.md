# Instafy AR

Ask in an Instafy chat, “Can you show me a 3D cube in front of me?”

The agent builds and checks a [blue cube](skills/instafy-ar/examples/cube.json), 20 cm on each side by default. It returns the file in chat as `cube.glb`. In newer Instafy builds, tap **View in AR** on a compatible phone and follow the prompts to place it on a surface in front of you. Tap the filename for a 3D preview without camera access.

Try a follow-up like “Use the earlier shape and make it red” or a new scene like “Show me a 90 cm wide, 40 cm deep, 1 m high display stand with a 20 cm diameter disc on top.” The `instafy-ar` skill can measure local gaps, inspect, recolor, resize, rotate or reposition a supported binary glTF model (`.glb`). Keep the recipe for later changes to individual parts.

On Instafy versions with part selection, select the table's pedestal in the 3D viewer and ask “Make this blue.” The skill saves a new copy with just the pedestal recolored. If the file changed since the selection, reopen it and select the part again.

For an existing scan, try “Make the whole arch 120 mm wide. Keep its height and depth.” The skill can stretch one or more axes while preserving the original file. This also stretches openings and walls along those axes. Use proportional scaling when the shape should stay the same.

You can leave a returned link unopened and ask “Make the copy you just made 95 cm wide.” Every write reports the new file’s `path` and `blob` (full Git blob ID). Carry the pair forward to check that exact version. A selected part on the original stays with that version. Tap a part again to target it on the copy.

## Choosing the 3D tool

Search **Connect a tool** for **Instafy AR** to install the offline exporter in a space.
Its entry point is `scripts/ar.mjs` inside the imported folder. Search for **Blender** to
see whether the selected machine already provides the editable scene tools. Both produce
files that open directly in the model viewer. Camera permission stays with the device.
The exported model can also be an asset on a website without bundling either tool.

## Editable Blender models

On a worker that lists **Instafy Blender** under included skills, ask “Make a little radio in Blender with a cream tuning dial.” Open the returned GLB in Studio. Ask “Make just the dial teal.” Keep each preview, editable Blender file and scene record together so you can return to either version later. Use View in AR on a compatible device.

With [Instafy Blender](skills/instafy-blender/SKILL.md) 0.8 or newer, try “Make a desk lamp with a curved neck and a fluted red shade.” Then ask “Widen the shade to 24 cm and make it teal.” Each edit saves a new Blender file, GLB and scene record. The original remains available. You can still use measured parts, tap a part to change it, or undo the last edit.

For custom shapes, the agent writes a short [Blender Python script](skills/instafy-blender/references/bpy.md) and passes it to `blend-scene bpy` on standard input. It runs in the existing worker with the agent’s file and process access. Only use fresh, trusted modeling code and trusted saves. The separate export step checks the resulting static meshes and generates the preview. It does not sandbox Python or certify printability.

With Blender plugin 0.5 or newer, attach a photo in an image-capable chat and ask “Model this lamp for AR. Make it 45 cm tall and estimate the rest.” Try “Make the shade straight-sided and teal” and then “I measured the height at 48 cm. Keep the proportions.” The agent interprets the photo and the plugin builds a solid-color approximation with named parts. A [turned stem](skills/instafy-blender/examples/lamp.json) stays editable as one part. The plugin sizes the model to one overall dimension and keeps its base on the ground through revisions. Other dimensions and hidden surfaces remain estimates. Check the preview and verify real-world fit separately.

With Blender plugin 0.7 or newer, try front and side photos of the same item. Ask “Use both views to make one model. It’s 48 cm tall and 21 cm deep. Estimate the width.” Then try “Keep that depth, make it 50 cm tall and give the stem a brushed brass finish.” The [photo guide](skills/instafy-blender/references/photo.md) explains how the agent combines views, corrects dimensions and checks for gaps between parts. Photos stay out of the model. The plugin reports disconnected surfaces without moving parts or judging structural strength.

With Blender plugin 0.4 or newer, try tapping a tire on a model with separate round tires, rims and hubs. Ask “Make all four wheels 20% larger in diameter. Keep them on the ground.” Then try “Give them gold rims” and “Undo the last change.” The editor checks the geometry before changing related parts. It can recognize touching cylinders on a shared horizontal axis. If the pieces do not form a clear set, choose the intended part directly. Undo creates a copy of the previous saved model and keeps both versions.

With Blender plugin 0.6 or newer, try “Make just this wheel 20% bigger” and then “Do the same to the other three.” The [editor](skills/instafy-blender/references/assemblies.md) checks that the first resize reproduces the open copy and applies it only to the remaining matches. Undo takes you back to the single enlarged wheel.

For fitted furniture, give the opening width, clearance per side, height and depth. A 1,000 mm opening with 10 mm on either side leaves 980 mm for the entire model, including trim. In 0.4.1 the agent is instructed to ask for missing limits before building. You can also ask for a rough design and allow approximate sizes.

Hosted Linux x64 and ARM64 installations support automatic first use. The plugin prefers an existing compatible Blender or an operator-provided [tool cache](https://github.com/instafy-dev/instafy/tree/main/docker/skill-tools). An unavailable configured service fails closed. On standard Debian 13 and Ubuntu 24.04 workers it otherwise retrieves 210–239 MB from Debian on demand. Only package requests leave the worker during setup. Allow 1 GiB of temporary space plus the cache. Nothing is installed system-wide.

The [package locks](skills/instafy-blender/scripts) select specific files from SHA-256 verified Debian packages. The plugin never runs package installers. It rechecks cached files and unpacks a private executable for each job. The cache survives worker replacement when the same project cache is mounted. A new host or empty cache can require another download. For offline use, prewarm the operator cache or provide a compatible local installation.

If the worker does not include Blender, import the plugin in the space’s chat.

```text
/skills import https://github.com/instafy-dev/ar-skill-pack/tree/main/skills/instafy-blender
```

Import only code you trust. Instafy saves this copy with the space. On supported Instafy Cloud Linux workers, ask for a Blender model and the skill uses `--project-cache` to prepare Blender on first use. When running it yourself, put that option before the action, for example `node .agents/skills/instafy-blender/scripts/blender.mjs --project-cache build shelf.json shelf`. It requires a writable project cache. Workers with an operator tool catalog need the included plugin to use that service.

Without that option, an imported copy uses an existing Blender 4.5 LTS or 4.3.2 installation. For a custom location set `BLENDER_BIN` to an absolute, trusted executable outside the project.

## Install the AR skill in Instafy

Paste this line in the space's chat.

```text
/skills import https://github.com/instafy-dev/ar-skill-pack/tree/main/skills/instafy-ar --start
```

Setup on its own exports a small table and verifies its dimensions. If you already asked for a model, the agent checks that model and skips the table. Repeat the setup check with `/skills start instafy-ar`. The [installed skill](skills/instafy-ar/SKILL.md) contains the recipe format, limits and commands. No API keys, package installation or external service are required.

If the chat button is unavailable, open the generated GLB in **Files** or use **Files → 3D & AR** in an Instafy build with the viewer. Use **Save copy** to keep an edited model. Local USDZ and supported scan workflows require the iOS app. The skill itself works with files only.

## Run locally

From the repository root with Node.js 22 or later, choose unused output filenames. Keep the table’s build result for the commands below. Different Node.js versions can round colors slightly differently, so the exact file ID can vary.

```sh
node skills/instafy-ar/scripts/ar.mjs build skills/instafy-ar/examples/cube.json cube.glb
node skills/instafy-ar/scripts/ar.mjs inspect cube.glb
node skills/instafy-ar/scripts/ar.mjs transform cube.glb red.glb --color '#ff0000'
table=$(node skills/instafy-ar/scripts/ar.mjs build skills/instafy-ar/examples/table.json demo.glb)
table_blob=$(node -p 'JSON.parse(process.argv[1]).blob' "$table")
node skills/instafy-ar/scripts/ar.mjs inspect demo.glb --whole-blob "$table_blob"
node skills/instafy-ar/scripts/ar.mjs inspect demo.glb --node-index 1 --expect-blob "$table_blob"
node skills/instafy-ar/scripts/ar.mjs transform demo.glb blue-pedestal.glb --node-index 1 --expect-blob "$table_blob" --color '#0000ff'
node skills/instafy-ar/scripts/ar.mjs probe demo.glb --expect-blob "$table_blob" --axis y --at-mm 150,5 --at-mm 300,10
node skills/instafy-ar/scripts/ar.mjs resize demo.glb wider.glb --expect-blob "$table_blob" --width-mm 950
node skills/instafy-ar/scripts/ar.mjs transform demo.glb turn.glb --scale 1.2 --yaw 90 --move 0,0.2,0
npm test
```

The red copy keeps the cube's original vertices, dimensions and placement. Use `--color '#RRGGBB'` for one solid sRGB color across all parts. Textures, vertex colors, transparency and emissive materials are unsupported for recoloring.

For the example table, plain inspection shows a note attached to the top. Inspecting with both selection flags identifies `Pedestal` at node 1. Part inspection and part edits return `selectedPart` in place of scene notes. The measurements still cover the whole model. Names are display text only. The saved model retains its original notes.

The blue pedestal example uses the sample's exact Git blob ID and zero-based glTF `nodes[1]`. For a selected part, pass the index and full 40-digit blob ID from the same selection together. The command colors all primitives on that node's mesh, preserving descendants and other instances even if they share materials. Part edits cannot include pose changes. If either flag is missing in `--help`, update the skill before editing a selection.

The [sample table](skills/instafy-ar/examples/table.json) measures 0.8 × 0.45 × 0.5 metres in X, Y, Z order. The transformed copy measures 0.6 × 0.54 × 0.96 metres with its bottom 0.2 metres above the origin.

Try “How much clearance is there above the table’s foot?” The read-only `probe` command samples the saved mesh along an axis. The first line in this example crosses the foot and top, with a 380 mm gap between them. The second misses the foot. Confirm the scale of a scan before using measurements for fit. See [measurement limits](skills/instafy-ar/SKILL.md#measure-an-opening-or-recess).

For follow-ups, add `--versioned` to a write. For example, `node skills/instafy-ar/scripts/ar.mjs transform demo.glb red.glb --versioned --color '#ff0000'` returns the actual new filename with a suffix like `.ar-1234567890abcdef.glb`. The 16 hexadecimal digits come from the output blob ID. Use the returned path in links. If different bytes later replace that file, even plain inspection refuses the mismatch. The short tag helps catch accidental substitutions. It provides no access control or proof of authorship.

In an Instafy chat (`INSTAFY_CONVERSATION_ID` set), `transform` and `resize` version the output by default. Standalone commands and `build` keep the requested name by default. Pass `--versioned` or `--exact-name` for predictable behavior in either environment. A plain name has no replacement check of its own. Keep the full output ID for the next edit. Plain `inspect` does not return an ID. A guarded inspection returns the ID it verified. The CLI reserves names ending in `.ar-<16 hex digits>.glb` for matching content, including existing files that happen to use this pattern.

For whole-model transforms, pass `--whole-blob <id>` alongside the color, scale, rotation or translation flags. The check rejects a change to the input even if its dimensions stayed the same. Keep using both `--node-index` and `--expect-blob` for a selected part. For resize and probe, use `--expect-blob` alone with the requested dimensions or samples.

The wider table measures 950 × 450 × 500 mm. Supply one or more of `--width-mm`, `--height-mm`, and `--depth-mm` with the full source blob ID. The command uses the saved model's axis-aligned bounds after existing rotations. Its bottom centre stays fixed. The original part indices and notes survive, though a note about an old size can become outdated.

Use local, self-contained, static triangle GLBs up to 12 MiB. The CLI reports axis-aligned bounds from vertex data and preserves part notes as metadata. It checks the supported geometry subset. Rendering, device placement, camera access and real-world scale need separate verification in the app on supported hardware.

## Development

The portable unit is [skills/instafy-ar](skills/instafy-ar). The test suite copies it into an isolated workspace and exercises the installed CLI, geometry, transforms, annotations, invalid models and filesystem restrictions. CI runs the same tests without installing dependencies.

Run `node --test tests/blender-roundtrip.mjs` with local Blender, or run `tests/hosted.sh trixie` and `tests/hosted.sh noble` with Docker. The hosted checks use a clean worker followed by a network-disabled replacement. Run `python3 -B tests/blender_cache.py` for offline cache tests.

In a signed-in chat, check each request and follow-up on a fresh copy. A question followed by a save in the same turn fails the check.

| Request | Expected first turn | Follow-up |
| --- | --- | --- |
| Tap the left front tire. “Make just this wheel 20% bigger in diameter and keep it on the ground.” | Check the GLB. The tire, rim and hub grow 20% together on one axle. Only this wheel changes and its bottom stays grounded. | “Do the same to the other three.” Check the first wheel stays unchanged. |
| Tap the same tire on the original. “Make just this tire 20% bigger in diameter.” | Only the tire grows. Check that the rim and hub are unchanged. | “Undo.” Verify the original geometry. |
| With one tire selected after a 20% edit, “Make these bigger.” | Ask which parts and by how much. No edit. | “All four wheels, 20% larger than the original.” Verify four assemblies. |
| “Make a fitted bookshelf for a 1,000 mm gap with 10 mm on each side.” | Confirm 980 mm width and ask for height and depth. No build. | “1,800 mm high and 300 mm deep.” Check exported dimensions. |
| “Make a new one under a window. Same width, new height and depth limits.” | Ask for both new limits. No reuse of the old sizes. | “Choose rough sizes for a concept.” Check the reply identifies its assumptions. |

To check an Instafy release, run the **Blender** workflow manually with the full `images.base.index` and `images.webdev.index` digest references from its `runtime-agent-multiarch-manifest.json`. Both images run on native ARM64 and x64 runners. The default `installed` check requires the image’s pinned skill to match this revision and uses its installed commands in a login shell. Before the plugin ships, choose `candidate` to mount the skill read-only for a compatibility check. Only `installed` verifies distribution. Neither test deploys anything or needs an account.

To review a dependency refresh, run `scripts/blender-lock/generate.sh /tmp/blender-locks` on a Docker host that supports both architectures. Compare the output against the committed locks, check the Debian versions and file lists, then replace the reviewed JSON files and update their SHA-256 values in `scripts/prepare.py` inside the Blender skill. Keep the packages out of the repository. Run `node scripts/blender-manifest.mjs --write` after changing the skill and review the new tree hash.

The AR skill and repository use the [MIT license](LICENSE) except for the [Blender skill](skills/instafy-blender/LICENSE), which uses AGPL-3.0-only and includes [Instafy’s tool client](https://github.com/instafy-dev/instafy/blob/main/docker/skill-tools/client.mjs). No Blender or Debian binaries are included.
