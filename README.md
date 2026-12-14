# Instafy AR

Ask in an Instafy chat, “Can you show me a 3D cube in front of me?”

The agent builds and checks a [blue cube](skills/instafy-ar/examples/cube.json), 20 cm on each side by default. It returns the file in chat as `cube.glb`. In newer Instafy builds, tap **View in AR** on a compatible phone and follow the prompts to place it on a surface in front of you. Tap the filename for a 3D preview without camera access.

Try a follow-up like “Use the earlier shape and make it red” or a new scene like “Show me a 90 cm wide, 40 cm deep, 1 m high display stand with a 20 cm diameter disc on top.” The `instafy-ar` skill can inspect, recolor, resize, rotate or reposition a supported binary glTF model (`.glb`). Keep the recipe for later changes to individual parts.

## Install in Instafy

Paste this line in the space's chat.

```text
/skills import https://github.com/instafy-dev/ar-skill-pack/tree/main/skills/instafy-ar --start
```

Setup on its own exports a small table and verifies its dimensions. If you already asked for a model, the agent checks that model and skips the table. Repeat the setup check with `/skills start instafy-ar`. The [installed skill](skills/instafy-ar/SKILL.md) contains the recipe format, limits and commands. No API keys, package installation or external service are required.

If the chat button is unavailable, open the generated GLB in **Files** or use **Files → 3D & AR** in an Instafy build with the viewer. Use **Save copy** to keep an edited model. Local USDZ and supported scan workflows require the iOS app. The skill itself works with files only.

## Run locally

From the repository root with Node.js 22 or later, choose unused output filenames.

```sh
node skills/instafy-ar/scripts/ar.mjs build skills/instafy-ar/examples/cube.json cube.glb
node skills/instafy-ar/scripts/ar.mjs inspect cube.glb
node skills/instafy-ar/scripts/ar.mjs transform cube.glb red.glb --color '#ff0000'
node skills/instafy-ar/scripts/ar.mjs build skills/instafy-ar/examples/table.json demo.glb
node skills/instafy-ar/scripts/ar.mjs inspect demo.glb
node skills/instafy-ar/scripts/ar.mjs transform demo.glb turn.glb --scale 1.2 --yaw 90 --move 0,0.2,0
npm test
```

The red copy keeps the cube's original vertices, dimensions and placement. Use `--color '#RRGGBB'` for one solid sRGB color across all parts. Textures, vertex colors, transparency and emissive materials are unsupported for recoloring.

The [sample table](skills/instafy-ar/examples/table.json) measures 0.8 × 0.45 × 0.5 metres in X, Y, Z order. The transformed copy measures 0.6 × 0.54 × 0.96 metres with its bottom 0.2 metres above the origin.

Use local, self-contained, static triangle GLBs up to 12 MiB. The CLI reports axis-aligned bounds from vertex data and preserves part notes as metadata. It checks the supported geometry subset. Rendering, device placement, camera access and real-world scale need separate verification in the app on supported hardware.

## Development

The portable unit is [skills/instafy-ar](skills/instafy-ar). The test suite copies it into an isolated workspace and exercises the installed CLI, geometry, transforms, annotations, invalid models and filesystem restrictions. CI runs the same tests without installing dependencies.

Released under the [MIT license](LICENSE).
