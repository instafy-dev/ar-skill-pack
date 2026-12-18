#!/bin/sh
# Maintainer command. Refresh from Debian's current signed Trixie indexes.
# Only commit the two JSON files. --retain-debs is for disposable QA caches.
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ] || { [ "$#" -eq 2 ] && [ "$2" != "--retain-debs" ]; }; then
    echo "Usage: $0 OUTPUT_DIR [--retain-debs]" >&2
    exit 2
fi
scripts=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mkdir -p "$1"
out=$(CDPATH= cd -- "$1" && pwd)
shift
base=debian:trixie-slim@sha256:d7e12182ce18b85b93007c1dedf31f2d29e01ccf3182cc4017c709b6259bc132

for arch in arm64 amd64; do
    docker run --rm --platform="linux/$arch" \
        --mount "type=bind,src=$scripts/generate.py,dst=/generate.py,readonly" \
        --mount "type=bind,src=$out,dst=/out" \
        "$base" sh -ec '
            export LC_ALL=C DEBIAN_FRONTEND=noninteractive
            # Keep authenticated APT archives for verification until the container exits.
            rm /etc/apt/apt.conf.d/docker-clean
            apt-get update -o APT::Update::Error-Mode=any
            # Base libraries must also have retrievable metadata in the current signed index.
            apt-get upgrade -y --no-install-recommends
            apt-get install -y --no-install-recommends blender=4.3.2+dfsg-2 python3-numpy=1:2.2.4+ds-1
            python3 -I -B /generate.py /out "$@"
        ' sh "$@"
done
