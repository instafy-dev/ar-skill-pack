#!/usr/bin/env bash
# Two disposable Linux workers. Only saved files and the project cache survive.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  trixie|noble) distro=$1 ;;
  *) echo "Usage: tests/hosted.sh trixie|noble" >&2; exit 2 ;;
esac

image=$(docker build --quiet --build-arg DISTRO="$distro" --build-arg WORKER_UID="$(id -u)" - < tests/Dockerfile)
tmp=$(mktemp -d)
cache=
cleanup() {
  rm -rf "$tmp"
  if [[ -n "$cache" ]]; then docker volume rm "$cache" >/dev/null; fi
}
trap cleanup EXIT
cache=$(docker volume create)
pack=/opt/instafy/skill-packs/instafy-blender
worker() {
  local space=$1 network=$2
  shift 2
  docker run --rm --network "$network" --cap-drop=ALL --security-opt=no-new-privileges \
    --mount "type=bind,src=$PWD/skills/instafy-blender,dst=$pack,readonly" \
    --mount "type=bind,src=$tmp/$space,dst=/workspace/space" \
    --mount "type=volume,src=$cache,dst=/workspace/.cache" \
    "$image" node "$pack/scripts/blender.mjs" "$@" >"$tmp/$space.json"
}

mkdir "$tmp/first" "$tmp/second"
cp skills/instafy-blender/examples/radio.json "$tmp/first/"
worker first bridge build radio.json radio
cp "$tmp/first"/radio.{blend,glb,scene.json} "$tmp/second/"
cp skills/instafy-blender/examples/teal.json "$tmp/second/"
blob=$(git hash-object "$tmp/first/radio.blend")
worker second none revise radio.blend "$blob" teal.json revised

python3 - "$tmp" <<'PY'
import hashlib
import json
import os
import sys
from pathlib import Path

os.chdir(sys.argv[1])

def check(worker, stem, cache):
    result = json.loads(Path(worker + ".json").read_bytes())
    provision = result.pop("provisioning")
    print(worker, result["blender"], provision)
    assert provision["scope"] == "project" and provision["cache"] == cache
    assert result == json.loads(Path(worker, stem + ".scene.json").read_bytes())
    assert len(result["parts"]) == 50
    for ext in ("blend", "glb"):
        name = f"{stem}.{ext}"
        data = Path(worker, name).read_bytes()
        assert result[ext]["path"] == name and result[ext]["bytes"] == len(data) > 0
        assert result[ext]["blob"] == hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()
    return result

def colors(name):
    data = Path(name).read_bytes()
    assert data[:4] == b"glTF" and data[16:20] == b"JSON"
    doc = json.loads(data[20:20 + int.from_bytes(data[12:16], "little")])
    out = {}
    for node in doc["nodes"]:
        mesh = doc["meshes"][node["mesh"]]
        material = doc["materials"][mesh["primitives"][0]["material"]]
        out[node["name"]] = material["pbrMetallicRoughness"]["baseColorFactor"]
    return out

first = check("first", "radio", "miss")
second = check("second", "revised", "hit")
assert first["blend"]["blob"] == second["parentBlob"] != second["blend"]["blob"]
assert first["glb"]["blob"] != second["glb"]["blob"]
assert first["parts"] == second["parts"] and first["sizeMmXYZ"] == second["sizeMmXYZ"]
before, after = colors("first/radio.glb"), colors("second/revised.glb")
assert [name for name in before if before[name] != after[name]] == ["Tuning dial"]
for suffix in ("blend", "glb", "scene.json"):
    name = "radio." + suffix
    assert Path("first", name).read_bytes() == Path("second", name).read_bytes()
PY
