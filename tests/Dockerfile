# Match the worker OS and Node runtime without any preinstalled Blender libraries.
ARG DISTRO=trixie
FROM node:24-bookworm-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d AS node
FROM debian:trixie-slim@sha256:d7e12182ce18b85b93007c1dedf31f2d29e01ccf3182cc4017c709b6259bc132 AS trixie
FROM ubuntu:24.04@sha256:b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18 AS noble
FROM ${DISTRO}
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    python3 ca-certificates libstdc++6 && rm -rf /var/lib/apt/lists/* \
    && test -x /usr/bin/dpkg-deb && ! command -v blender

# The test runner supplies a private project cache and the workspace owner's UID.
USER 1000:1000
WORKDIR /workspace/space
