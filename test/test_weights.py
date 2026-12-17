"""Exercise the standard-library downloader without contacting any file host."""

import contextlib
import tempfile
import unittest
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from scripts import weights


class Reply(BytesIO):
    def __init__(self, data, code, content_range=None):
        super().__init__(data)
        self.status = code
        self.headers = {"Content-Range": content_range}


class DownloadTests(unittest.TestCase):
    def setUp(self):
        self.folder_ctx = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder_ctx.cleanup)
        self.root = Path(self.folder_ctx.name)
        self.data = b"test checkpoint"
        self.spec = {
            "name": "weights",
            "url": "https://example.invalid/weights",
            "size": len(self.data),
            "hash": sha256(self.data).hexdigest(),
        }
        self.start = self.root / "weights.cast.part"
        self.end = self.root / "weights"
        self.start.write_bytes(self.data[:4])

    def fetch(self, reply, check=False):
        with (
            patch.object(weights, "urlopen", return_value=reply) as get,
            contextlib.redirect_stdout(None),
            contextlib.redirect_stderr(None),
        ):
            weights.fetch(self.root, self.spec, check)
        return get

    def test_resume(self):
        reply = Reply(self.data[4:], 206, "bytes 4-14/15")
        get = self.fetch(reply)
        self.assertEqual(get.call_args.args[0].get_header("Range"), "bytes=4-")
        self.assertEqual(self.end.read_bytes(), self.data)
        self.assertFalse(self.start.exists())
        self.fetch(None, True).assert_not_called()
        self.fetch(None).assert_not_called()

    def test_ignored_range(self):
        self.fetch(Reply(self.data, 200))
        self.assertEqual(self.end.read_bytes(), self.data)

    def test_invalid_response(self):
        with self.assertRaisesRegex(ValueError, "range"):
            self.fetch(Reply(self.data, 206, "bytes 0-14/15"))
        self.assertEqual(self.start.read_bytes(), self.data[:4])
        with self.assertRaisesRegex(ValueError, "length"):
            self.fetch(Reply(self.data + b"x", 200))
        self.assertFalse(self.end.exists())

    def test_corruption_preserves_existing_file(self):
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.fetch(Reply(b"X" * len(self.data), 200))
        self.assertFalse(self.end.exists())
        self.end.write_bytes(b"my local model")
        with self.assertRaisesRegex(ValueError, "size"):
            self.fetch(None)
        self.assertEqual(self.end.read_bytes(), b"my local model")

    def test_model_manifest(self):
        for entry in [
            *weights.MODELS["shared"],
            *weights.MODELS["models"].values(),
            weights.MODELS["encoder"],
        ]:
            self.assertRegex(entry["hash"], r"^[a-f0-9]{64}$")
            self.assertRegex(
                entry["url"],
                r"^https://huggingface\.co/[^/]+/[^/]+/resolve/[0-9a-f]{40}/",
            )
            self.assertEqual(Path(entry["url"]).name, entry["name"])
        encoder = weights.MODELS["encoder"]
        self.assertEqual(
            encoder["size"], encoder["tail"]["size"] + encoder["tail"]["skip"]
        )
