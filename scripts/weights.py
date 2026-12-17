"""Get the pinned Caramel-2 checkpoints or check local files. Python 3.11+."""

from __future__ import annotations

import argparse
import json
import sys
from hashlib import file_digest
from http.client import IncompleteRead
from pathlib import Path
from time import monotonic, sleep
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
MODELS = json.loads((ROOT / "models.json").read_text(encoding="utf-8"))


def verify(path: Path, spec: dict):
    if path.stat().st_size != spec["size"]:
        raise ValueError(f"Unexpected size for {path}. Use the pinned file.")
    with path.open("rb") as stream:
        if file_digest(stream, "sha256").hexdigest() != spec["hash"]:
            raise ValueError(
                f"SHA-256 failed for {path}. Check the file before retrying."
            )


def receive(spec: dict, partial: Path):
    start = partial.stat().st_size if partial.exists() else 0
    total = spec["size"]
    if start >= total:
        return
    headers = {"Range": f"bytes={start}-"} if start else {}
    with urlopen(Request(spec["url"], headers=headers), timeout=90) as response:
        if response.status == 206:
            if (
                response.headers.get("Content-Range")
                != f"bytes {start}-{total - 1}/{total}"
            ):
                raise ValueError("Unexpected download range. Removed no files.")
        elif response.status == 200:
            start = 0
        else:
            raise OSError(f"Unexpected HTTP status {response.status}")
        last = 0
        with partial.open("ab" if start else "wb") as stream:
            while chunk := response.read(1024 * 1024):
                if stream.tell() + len(chunk) > total:
                    raise ValueError(f"Unexpected length for {spec['name']}.")
                stream.write(chunk)
                now = monotonic()
                if now - last > 2 or stream.tell() == total:
                    print(
                        f"\r{spec['name']}  {stream.tell() / total:.1%}",
                        end="",
                        file=sys.stderr,
                        flush=True,
                    )
                    last = now
            print(file=sys.stderr)
            if stream.tell() != total:
                raise OSError("Download interrupted")


def fetch(folder: Path, spec: dict, check=False):
    target = folder / spec["name"]
    if check or target.exists():
        verify(target, spec)
    else:
        folder.mkdir(exist_ok=True, parents=True)
        partial = target.with_name(target.name + ".cast.part")
        if partial.is_symlink() or target.is_symlink():
            raise ValueError("Choose a directory without symlinks for downloads.")
        for attempt in range(4):
            try:
                receive(spec, partial)
                break
            except (OSError, IncompleteRead) as exc:
                if attempt == 3:
                    raise
                print(f"\n{exc}. Retrying…", file=sys.stderr)
                sleep(2**attempt)
        verify(partial, spec)
        if target.exists():
            raise FileExistsError(target)
        partial.rename(target)
    print(f"Verified {target}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dir",
        type=Path,
        default=ROOT / "weights",
        help="Use separate directories for BF16 and Q8.",
    )
    parser.add_argument(
        "--format",
        choices=["bf16", "q8"],
        default="bf16",
        help="Q8 is for the browser only.",
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument(
        "--encoder",
        action="store_true",
        help="Also get the reference encoder for new voices.",
    )
    group.add_argument(
        "--encoder-only", action="store_true", help="Only get the reference encoder."
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify existing files without network access.",
    )
    args = parser.parse_args()
    specs = (
        [] if args.encoder_only else [*MODELS["shared"], MODELS["models"][args.format]]
    )
    if args.encoder or args.encoder_only:
        specs.append(MODELS["encoder"])
    try:
        for spec in specs:
            fetch(args.dir, spec, args.check)
    except (ValueError, OSError, IncompleteRead) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
