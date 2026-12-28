#!/usr/bin/env bash
# Disposable Linux workers. Only saved files and the project cache survive.
set -euo pipefail
cd "$(dirname "$0")/.."
pack=/opt/instafy/skill-packs/instafy-blender
mode=${1:-}
case "$mode" in
  trixie|noble)
    image=$(docker build --quiet --build-arg DISTRO="$mode" - < tests/Dockerfile)
    ;;
  candidate|installed)
    image=${2:-}
    if [[ ! "$image" =~ ^ghcr\.io/instafy-dev/instafy-runtime-agent@sha256:[0-9a-f]{64}$ ]]; then
      echo "Provide the immutable Instafy runtime image reference from the release manifest." >&2
      exit 2
    fi
    echo "Testing $mode on $image"
    docker pull --quiet "$image"
    docker image inspect --format 'Worker {{.Os}}/{{.Architecture}} {{.Id}}' "$image"
    ;;
  *) echo "Usage: tests/hosted.sh trixie|noble or tests/hosted.sh candidate|installed IMAGE" >&2; exit 2 ;;
esac

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/cache" "$tmp/first" "$tmp/second"
runner=(docker run --rm --pull=never --cap-drop=ALL --security-opt=no-new-privileges
  --user "$(id -u):$(id -g)" --workdir /workspace/space --memory 2g --cpus=2)
if [[ "$mode" == installed ]]; then
  # The shipping check must use the pack and login-shell commands baked into the image.
  tree=$(python3 -c 'import json; print(json.load(open("skills/instafy-blender/.instafy-pack.json"))["tree_sha256"])')
  "${runner[@]}" --network none --entrypoint node "$image" -e '
    const { packs } = require("/opt/instafy/skill-packs/installed.json");
    if (!packs.some(p => p.name === "instafy-blender" && p.pinned === true &&
        p.tree_sha256 === process.argv[1])) throw Error("Expected pinned Blender skill missing");
  ' "$tree"
  command=(--entrypoint /bin/bash "$image" -lec '
    test "$(command -v blend-scene)" = /usr/local/bin/blend-scene
    test "$(command -v scene-edit)" = /usr/local/bin/scene-edit
    blend-scene --help >/dev/null
    scene-edit --help >/dev/null
    if [[ "$1" == change-part ]]; then exec scene-edit "$@"; fi
    exec blend-scene "$@"
  ' bash)
elif [[ "$mode" == trixie ]]; then
  # A space import lives in the saved workspace. Exercise it on both architectures
  # without a managed pack or command shims. Noble still covers the managed path.
  for space in first second; do
    mkdir -p "$tmp/$space/.agents/skills"
    cp -R skills/instafy-blender "$tmp/$space/.agents/skills/"
  done
  command=(--entrypoint node "$image" .agents/skills/instafy-blender/scripts/blender.mjs --project-cache)
else
  runner+=(--mount "type=bind,src=$PWD/skills/instafy-blender,dst=$pack,readonly")
  command=(--entrypoint node "$image" "$pack/scripts/blender.mjs")
fi
worker() {
  local space=$1 network=$2 stem=${!#}  # Every command ends with the output stem.
  shift 2
  local -a options=("${runner[@]}")
  if [[ "$1" == bpy ]]; then options+=(-i); fi
  "${options[@]}" --network "$network" \
    --mount "type=bind,src=$tmp/$space,dst=/workspace/space" \
    --mount "type=bind,src=$tmp/cache,dst=/workspace/.cache" \
    "${command[@]}" "$@" >"$tmp/$stem.json"
}

cp skills/instafy-blender/examples/radio.json "$tmp/first/"
worker first bridge build radio.json radio
cp "$tmp/first"/radio.{blend,glb,scene.json} "$tmp/second/"
cp skills/instafy-blender/examples/teal.json "$tmp/second/"
blob=$(git hash-object "$tmp/first/radio.blend")
worker second none revise radio.blend "$blob" teal.json revised

# Only the normal three saved files cross workers. No script or modeling state.
worker first none bpy pull <<'PY'
import bpy
bpy.ops.mesh.primitive_torus_add(major_radius=.04, minor_radius=.005,
    major_segments=64, minor_segments=16, location=(0, 0, .005))
pull = bpy.context.object
pull.name = "Pull"
material = bpy.data.materials.new("Brass")
material.use_nodes = True
pull.data.materials.append(material)
PY
cp "$tmp/first"/pull.{blend,glb,scene.json} "$tmp/second/"
worker second none bpy pull.blend "$(git hash-object "$tmp/first/pull.blend")" oval <<'PY'
import bpy
bpy.data.objects["Pull"].scale.x = 1.5
PY

# Widen the existing assembly, then add a stand in absolute millimeters.
cat >"$tmp/second/resize.json" <<'JSON'
{
  "scale": [1.2, 1, 1],
  "add": [{"name": "Stand", "shape": "box", "center": [0, 0, -3], "size": [180, 70, 6], "color": "#155454"}]
}
JSON
blob=$(git hash-object "$tmp/second/revised.blend")
worker second none revise revised.blend "$blob" resize.json wider

# Select the new part using its current GLB mapping, without a name in the edit.
node_index=$(python3 - "$tmp/wider.json" <<'PY'
import json, sys
with open(sys.argv[1]) as file:
    [part] = [p for p in json.load(file)["parts"] if p["name"] == "Stand"]
print(part["nodeIndex"])
PY
)
echo '{"shape":"cylinder","size":[186,76,8],"center":[0,0,-4],"bevel":1}' >"$tmp/second/round.json"
blob=$(git hash-object "$tmp/second/wider.glb")
worker second none change-part wider.glb "$blob" "$node_index" round.json rounded

# Another offline worker restores the exact earlier pair without invoking Blender.
worker second none undo rounded.glb "$(git hash-object "$tmp/second/rounded.glb")" \
  "$(git hash-object "$tmp/second/rounded.scene.json")" wider.glb restored
cmp "$tmp/second/restored.glb" "$tmp/second/wider.glb"
cmp "$tmp/second/restored.blend" "$tmp/second/wider.blend"

# Two measured dimensions, missed joints and a correction on a fresh worker.
python3 - "$tmp/first/design.json" <<'PY'
import json, sys
with open("skills/instafy-blender/examples/lamp.json") as f:
    lamp = json.load(f)
lamp["placement"]["fixedMm"] = {"depth": 192}
lamp["parts"][1]["size"][2] -= 4
with open(sys.argv[1], "w") as f:
    json.dump(lamp, f)
PY
worker first none build design.json lamp
cp "$tmp/first"/lamp.{blend,glb,scene.json} "$tmp/second/"
cat >"$tmp/second/close.json" <<'JSON'
{
  "changes": [{"name": "Stem", "size": [105,84,255], "color":"#008c87"}],
  "placement": {"axis":"height","mm":480,"basis":"measured"}
}
JSON
worker second none revise lamp.blend "$(git hash-object "$tmp/first/lamp.blend")" close.json lamp2

python3 - "$tmp" <<'PY'
import hashlib
import json
import os
import struct
import sys
from pathlib import Path

os.chdir(sys.argv[1])

def check(worker, stem, cache, count):
    result = json.loads(Path(stem + ".json").read_bytes())
    provision = result.pop("provisioning")
    if "selection" in result:
        [part] = [p for p in result["parts"] if p["name"] == result["selection"]["name"]]
        assert result["followUp"] == {"blob": result["glb"]["blob"], "nodeIndex": part["nodeIndex"]}
    print(worker, stem, result["blender"], provision)
    assert provision["scope"] == "project" and provision["cache"] == cache
    if cache == "miss":
        assert provision["packagesFetched"] > 0
    else:
        assert provision["packagesFetched"] == 0
    assert result == json.loads(Path(worker, stem + ".scene.json").read_bytes())
    assert len(result["parts"]) == count
    for ext in ("blend", "glb"):
        name = f"{stem}.{ext}"
        data = Path(worker, name).read_bytes()
        assert result[ext]["path"] == name and result[ext]["bytes"] == len(data) > 0
        assert result[ext]["blob"] == hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()
    return result

def meshes(name, bounds=None):
    data = Path(name).read_bytes()
    assert data[:4] == b"glTF" and data[16:20] == b"JSON"
    doc = json.loads(data[20:20 + int.from_bytes(data[12:16], "little")])
    out = {}
    for node in doc["nodes"]:
        mesh = doc["meshes"][node["mesh"]]
        primitive = mesh["primitives"][0]
        material = doc["materials"][primitive["material"]]
        pbr = material["pbrMetallicRoughness"]
        out[node["name"]] = (pbr["baseColorFactor"], doc["accessors"][primitive["indices"]]["count"],
                             round(pbr.get("metallicFactor", 1), 4), round(pbr.get("roughnessFactor", 1), 4))
        if bounds is not None:
            # Decode real vertex positions for this unrotated, flat scene. glTF uses Y up.
            assert "matrix" not in node and "rotation" not in node and "children" not in node
            acc = doc["accessors"][primitive["attributes"]["POSITION"]]
            view = doc["bufferViews"][acc["bufferView"]]
            start = 28 + int.from_bytes(data[12:16], "little") + view.get("byteOffset", 0) + acc.get("byteOffset", 0)
            vertices = [struct.unpack_from("<fff", data, start + i * view.get("byteStride", 12))
                        for i in range(acc["count"])]
            bounds[node["name"]] = [
                (min(axis)*s+t, max(axis)*s+t)
                for axis, s, t in zip(zip(*vertices), node.get("scale", [1]*3), node.get("translation", [0]*3))]
    return out

first = check("first", "radio", "miss", 50)
pull = check("first", "pull", "hit", 1)
oval = check("second", "oval", "hit", 1)
assert pull["sizeMmXYZ"] == [90, 90, 10] and oval["sizeMmXYZ"] == [135, 90, 10]
assert oval["parentBlob"] == pull["blend"]["blob"]
assert oval["parts"][0]["name"] == "Pull"
second = check("second", "revised", "hit", 50)
assert first["blend"]["blob"] == second["parentBlob"] != second["blend"]["blob"]
assert first["glb"]["blob"] != second["glb"]["blob"]
assert first["parts"] == second["parts"] and first["sizeMmXYZ"] == second["sizeMmXYZ"]
before, after = meshes("first/radio.glb"), meshes("second/revised.glb")
assert [name for name in before if before[name][0] != after[name][0]] == ["Tuning dial"]
wider = check("second", "wider", "hit", 51)
rounded = check("second", "rounded", "hit", 51)
assert wider["parentBlob"] == second["blend"]["blob"]
assert rounded["parentBlob"] == wider["blend"]["blob"]
assert wider["sizeMmXYZ"] == [252, 89.975, 179.5], wider["sizeMmXYZ"]
# The 76 mm stand projects 2 mm past the 72 mm enclosure at the back.
# The front dial still sets the other depth limit.
assert rounded["sizeMmXYZ"] == [252, 91.975, 181.5], rounded["sizeMmXYZ"]
parts = {p["name"]: p for p in wider["parts"]}
assert parts["Enclosure"]["size"] == [252, 72, 124]
assert parts["Stand"]["size"] == [180, 70, 6]
assert rounded["selection"] == {"name": "Stand", "nodeIndex": parts["Stand"]["nodeIndex"],
                               "blob": wider["glb"]["blob"]}
wide_meshes, round_meshes = meshes("second/wider.glb"), meshes("second/rounded.glb")
box, cylinder = wide_meshes.pop("Stand"), round_meshes.pop("Stand")
assert box[0] == cylinder[0] and box[1] == 36 < cylinder[1]
assert wide_meshes == round_meshes
assert all(after[name][0] == wide_meshes[name][0] for name in after)
lamp = check("first", "lamp", "hit", 3)
fixed = check("second", "lamp2", "hit", 3)
assert lamp["sizeMmXYZ"] == [240, 192, 450]
assert lamp["connections"]["components"] == 3
assert [round(g["mm"], 3) for g in lamp["connections"]["gaps"]] == [3, 3]
assert fixed["sizeMmXYZ"] == [256, 192, 480]
assert fixed["connections"]["expectedJoints"] == 2 and fixed["connections"]["gaps"] == []
assert fixed["connections"]["components"] == 1
stems = []
for name, dimensions, gap in [("first/lamp.glb", [240, 450, 192], 3), ("second/lamp2.glb", [256, 480, 192], 0)]:
    bounds = {}
    stems.append(meshes(name, bounds)["Stem"])
    assert [round((max(hi)-min(lo))*1000, 3) for lo, hi in map(zip, *bounds.values())] == dimensions
    foot, stem, shade = [bounds[key][1] for key in ("Foot", "Stem", "Shade")]
    assert round(foot[0]*1000, 3) == 0
    assert round((stem[0]-foot[1])*1000, 3) == round((shade[0]-stem[1])*1000, 3) == gap
assert stems[0][0] != stems[1][0] and stems[0][2:] == stems[1][2:] == (0.9, 0.32)
for suffix in ("blend", "glb", "scene.json"):
    name = "radio." + suffix
    assert Path("first", name).read_bytes() == Path("second", name).read_bytes()
PY
