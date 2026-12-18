"""Offline checks for package custody. No Blender or network needed."""
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import tempfile
import sys
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/instafy-blender/scripts"
sys.path.insert(0, str(SCRIPTS))
import prepare


class Packages(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.stage = Path(tmp.name, "stage")
        self.stage.mkdir()
        self.fd = os.open(tmp.name, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.fd)
        self.pkg = {"bytes": 4, "sha256": hashlib.sha256(b"data").hexdigest()}
        name = self.pkg["sha256"] + ".deb"
        self.cached = Path(tmp.name, name)
        self.private = self.stage / name

    def test_digest_and_size(self):
        for data in (b"da", b"data!", b"evil"):
            with self.assertRaises(ValueError):
                prepare.copy_verified(BytesIO(data), self.private, self.pkg)
            self.private.unlink()

    def test_untrusted_cache(self):
        self.cached.write_bytes(b"evil")
        with patch.object(prepare, "download", lambda p, path: path.write_bytes(b"data")):
            self.assertTrue(prepare.acquire(self.pkg, self.fd, self.stage))
        self.assertEqual(self.cached.read_bytes(), b"data")
        self.private.unlink()
        with patch.object(prepare, "download", side_effect=AssertionError):
            self.assertFalse(prepare.acquire(self.pkg, self.fd, self.stage))
        self.cached.write_bytes(b"evil")
        self.assertEqual(self.private.read_bytes(), b"data")

    def test_links_are_never_used(self):
        other = self.stage / "other"
        other.write_bytes(b"data")
        self.cached.symlink_to(other)
        with self.assertRaises(OSError):
            prepare.acquire(self.pkg, self.fd, self.stage)
        self.cached.unlink()
        os.link(other, self.cached)
        with self.assertRaises(ValueError):
            prepare.acquire(self.pkg, self.fd, self.stage)
        self.assertEqual(other.read_bytes(), b"data")
        self.assertFalse(self.private.exists())

    def test_bad_origin(self):
        for path in ["https://example.org/a.deb", "pool/main/../../a.deb", "pool/main/a.deb?q=1"]:
            with self.assertRaises(ValueError):
                prepare.download({"path": path}, self.private)

    def test_import_rejects_edited_lock_before_any_download(self):
        pack = self.stage / "instafy-blender"
        (pack / "scripts").mkdir(parents=True)
        for platform in prepare.IMPORT_LOCKS:
            name = platform + ".json"
            (pack / "scripts" / name).write_bytes((SCRIPTS / name).read_bytes() + b" ")
            with patch.object(prepare, "download", side_effect=AssertionError):
                with self.assertRaisesRegex(ValueError, "package list changed"):
                    prepare.prepare(pack, platform, self.stage, self.fd)

    def test_platform_locks(self):
        for platform, arch in [("linux-arm64", "arm64"), ("linux-x64", "amd64")]:
            data = (SCRIPTS / (platform + ".json")).read_bytes()
            self.assertEqual(hashlib.sha256(data).hexdigest(), prepare.IMPORT_LOCKS[platform])
            lock = json.loads(data)
            self.assertEqual(platform, lock["platform"])
            packages = lock["packages"]
            self.assertEqual(len(packages), len({p["sha256"] for p in packages}))
            self.assertLess(sum(p["bytes"] for p in packages), 512 * prepare.MIB)
            self.assertEqual(1, sum("bin/blender" in p["files"].values() for p in packages))
            for pkg in packages:
                self.assertRegex(pkg["path"], rf"^pool/(updates/)?main/[\w.+~/-]+_({arch}|all)\.deb$")
                self.assertRegex(pkg["sha256"], "^[a-f0-9]{64}$")
                self.assertRegex(pkg["sha1"], "^[a-f0-9]{40}$")
                self.assertTrue(pkg["files"])
                for dst in pkg["files"].values():
                    self.assertTrue(dst.startswith(("lib/", "bin/")))
                    self.assertNotIn("..", dst.split("/"))


if __name__ == "__main__":
    unittest.main()
