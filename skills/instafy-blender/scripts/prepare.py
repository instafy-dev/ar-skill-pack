"""Assemble the Linux tool privately from digest-pinned Debian files.

The project cache is untrusted. Only compressed packages persist there. Take a
private verified copy before reading a member and never execute package scripts.
"""
import concurrent.futures
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import threading
import time

PACK = Path("/opt/instafy/skill-packs/instafy-blender")
# Verify the exact bytes parsed from an imported pack before using any package
# locations, extraction paths or digests. Managed installs verify the whole tree.
IMPORT_LOCKS = {
    "linux-arm64": "d559f4788d497ffedaba1b0abc55a04561486a01542fb43780f8b9a0a80ea589",
    "linux-x64": "5b9a48f2bfef17004f7633a26aae528d1b61392410f3af26a7613c6fc8d43ef9",
}
MIB = 1024 ** 2
LOCAL = threading.local()


def check(ok, message="Invalid Blender package"):
    if not ok:
        raise ValueError(message)


def copy_verified(source, target, package):
    digest = hashlib.sha256()
    remaining = package["bytes"]
    with target.open("xb") as out:
        while remaining:
            chunk = source.read(min(remaining, MIB))
            check(chunk)
            out.write(chunk)
            digest.update(chunk)
            remaining -= len(chunk)
        check(not source.read(1) and digest.hexdigest() == package["sha256"],
              "Blender package failed verification")


def download(package, target):
    path = package["path"]
    check(re.fullmatch(r"pool/(?:updates/)?main/[a-zA-Z0-9._+~/-]+\.deb", path)
          and ".." not in path.split("/"))
    mirror = "/debian-security/" if path.startswith("pool/updates/") else "/debian/"
    sources = [("deb.debian.org", mirror + path)] * 2
    # Older pinned builds can disappear from the rolling mirror. The snapshot
    # identifier is only for lookup. Both endpoints require the same SHA-256.
    if re.fullmatch("[a-f0-9]{40}", package.get("sha1", "")):
        sources.append(("snapshot.debian.org", "/file/" + package["sha1"]))
    for host, url in sources:
        conn = getattr(LOCAL, "connection", None)
        if conn is None or conn.host != host:
            if conn:
                conn.close()
            LOCAL.connection = conn = http.client.HTTPSConnection(host, timeout=16)
        try:
            conn.request("GET", url)
            with conn.getresponse() as response:
                if response.status == 200:
                    copy_verified(response, target, package)
                    return
        except (OSError, http.client.HTTPException):
            target.unlink(missing_ok=True)
        conn.close()
        time.sleep(0.25)
    raise RuntimeError("Pinned Blender package unavailable from Debian. Check network access or prewarm the host.")


def acquire(package, cache, stage):
    digest = package["sha256"]
    check(re.fullmatch("[0-9a-f]{64}", digest) and 0 < package["bytes"] < 300 * MIB)
    name = digest + ".deb"
    local = stage / name
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=cache)
    except FileNotFoundError:
        pass
    else:
        with os.fdopen(fd, "rb") as source:
            info = os.fstat(fd)
            check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, "Unsafe Blender cache entry")
            try:
                copy_verified(source, local, package)
                return False
            except ValueError:
                local.unlink(missing_ok=True)
    download(package, local)
    tmp = "." + os.urandom(16).hex()
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=cache)
    try:
        with os.fdopen(fd, "wb") as out, local.open("rb") as src:
            shutil.copyfileobj(src, out, MIB)
        os.replace(tmp, name, src_dir_fd=cache, dst_dir_fd=cache)
    finally:
        try:
            os.unlink(tmp, dir_fd=cache)
        except FileNotFoundError:
            pass
    return True


def extract(package, archive, root):
    files = package["files"]
    trees = {k: v for k, v in files.items() if k.endswith("/")}
    remaining = set(files)
    # Stream only the explicitly selected regular files. No maintainer scripts,
    # links, devices, owner changes, archive permissions or package installation.
    with subprocess.Popen(["/usr/bin/dpkg-deb", "--fsys-tarfile", archive],
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        with proc.stdout, tarfile.open(fileobj=proc.stdout, mode="r|", bufsize=256 * 1024) as tar:
            for item in tar:
                if not item.isfile():
                    continue
                path = item.name.removeprefix("./")
                key = path if path in files else next((k for k in trees if path.startswith(k)), None)
                if key is None:
                    continue
                dest = files[key] + path[len(key):]
                check(all(s not in ("", ".", "..") for s in dest.split("/")))
                output = root / dest
                output.parent.mkdir(exist_ok=True, parents=True)
                with output.open("xb") as out, tar.extractfile(item) as src:
                    shutil.copyfileobj(src, out, MIB)
                remaining.discard(key)
            # dpkg may still be writing the tar block padding.
            while proc.stdout.read(MIB):
                pass
        check(proc.wait() == 0 and not remaining, "Incomplete Blender package")


def prepare(pack, platform, root, cache):
    lock = (pack / "scripts" / (platform + ".json")).read_bytes()
    if pack != PACK:
        check(hashlib.sha256(lock).hexdigest() == IMPORT_LOCKS[platform],
              "Blender package list changed. Reimport the trusted skill.")
    spec = json.loads(lock)
    packages = spec["packages"]
    check(spec["platform"] == platform and 0 < len(packages) < 400)
    check(sum(p["bytes"] for p in packages) < 512 * MIB)
    check(shutil.disk_usage(root).free >= 1024 * MIB, "Blender needs at least 1 GiB of temporary space.")
    with tempfile.TemporaryDirectory(dir=root) as work:
        stage = Path(work)
        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            fcntl.flock(cache, fcntl.LOCK_EX)
            try:
                downloaded = list(pool.map(lambda p: acquire(p, cache, stage), packages))
            finally:
                fcntl.flock(cache, fcntl.LOCK_UN)
            list(pool.map(lambda p: extract(p, stage / (p["sha256"] + ".deb"), root), packages))
    (root / "bin/blender").chmod(0o500)
    return {"cache": "miss" if any(downloaded) else "hit", "scope": "project",
            "packagesFetched": sum(downloaded), "lockSha256": hashlib.sha256(lock).hexdigest()}


def open_cache():
    for path in ("/workspace/.cache", os.getenv("INSTAFY_CACHE_DIR")):
        if not path:
            continue
        base = Path(path)
        if not base.is_absolute() or base.resolve() != base or base.is_relative_to(Path.cwd()):
            continue
        try:
            target = base / "instafy-blender"
            target.mkdir(mode=0o700, exist_ok=True)
            return os.open(target, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
        except (FileNotFoundError, PermissionError):
            continue
    raise RuntimeError("No writable Instafy tool cache. Check the worker’s cache mount.")


if __name__ == "__main__":
    try:
        pack = Path(__file__).resolve().parents[1]
        if sys.argv[2:] == ["--project-cache"]:
            check(pack.parts[-3:] == (".agents", "skills", "instafy-blender"))
            check(not Path("/usr/local/share/instafy-tools").exists())
        else:
            check(pack == PACK and len(sys.argv) == 2)
        check(sys.argv[1] in IMPORT_LOCKS)
        os.umask(0o077)
        fd = open_cache()
        try:
            print(json.dumps(prepare(pack, sys.argv[1], Path.cwd(), fd)))
        finally:
            os.close(fd)
    except (ValueError, RuntimeError) as error:
        sys.exit(str(error))
    except (OSError, tarfile.TarError):
        sys.exit("Blender preparation failed. Check free space, package tools and cache permissions.")
