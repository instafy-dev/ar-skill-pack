# Instafy AR

Create a real-size 3D mock-up in an Instafy space, then open it in **Files**. The `instafy-ar` skill turns dimensions into a small binary glTF model (`.glb`). It can also inspect a supported GLB or save a resized, rotated or repositioned copy.

Try asking the agent to “Make a 90 cm wide, 40 cm deep, 1 m high display stand. Put a 20 cm diameter disc on top and save the scene for AR.” Keep the recipe and the exported GLB together so you can change individual parts later.

## Install in Instafy

Paste this line in the space's chat.

```text
/skills import https://github.com/instafy-dev/ar-skill-pack/tree/main/skills/instafy-ar --start
```

Setup exports a small table and verifies its dimensions. Repeat the check with `/skills start instafy-ar`. The [installed skill](skills/instafy-ar/SKILL.md) contains the recipe format, limits and commands. No API keys, package installation or external service are required.

Open the generated GLB in **Files** or use **Files → 3D & AR** in an Instafy build with the viewer. On a compatible phone, tap **View in AR** and follow the placement prompts. Use **Save copy** to keep an edited model. Local USDZ and supported scan workflows require the iOS app. The skill itself works with files only.

## Run locally

From the repository root with Node.js 22 or later, choose unused output filenames.

```sh
node skills/instafy-ar/scripts/ar.mjs build skills/instafy-ar/examples/table.json demo.glb
node skills/instafy-ar/scripts/ar.mjs inspect demo.glb
node skills/instafy-ar/scripts/ar.mjs transform demo.glb turn.glb --scale 1.2 --yaw 90 --move 0,0.2,0
npm test
```

The [sample table](skills/instafy-ar/examples/table.json) measures 0.8 × 0.45 × 0.5 metres in X, Y, Z order. The transformed copy measures 0.6 × 0.54 × 0.96 metres with its bottom 0.2 metres above the origin.

Use local, self-contained, static triangle GLBs up to 12 MiB. The CLI reports axis-aligned bounds from vertex data and preserves part notes as metadata. It checks the supported geometry subset. Rendering, device placement, camera access and real-world scale need separate verification in the app on supported hardware.

## Development

The portable unit is [skills/instafy-ar](skills/instafy-ar). The test suite copies it into an isolated workspace and exercises the installed CLI, geometry, transforms, annotations, invalid models and filesystem restrictions. CI runs the same tests without installing dependencies.

Released under the [MIT license](LICENSE).
