#!/usr/bin/env python3
"""
One-command PersonalServer restore / rebuild script.
Verifies SHA-256 checksum, optionally decrypts with external key file, and
extracts into a target PersonalServer directory (never deletes outside target).
"""

import argparse
import hashlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser(description="Restore PersonalServer backup archive")
    ap.add_argument("archive", help="Path to .tar.gz or .tar.gz.enc backup")
    ap.add_argument("--target", required=True, help="Target directory to restore into")
    ap.add_argument("--key-file", default="", help="External encryption key file for .enc archives")
    args = ap.parse_args()

    archive = Path(args.archive).expanduser().resolve()
    target = Path(args.target).expanduser().resolve()
    if not archive.exists():
        print(f"Archive not found: {archive}", file=sys.stderr)
        return 1

    sha_file = Path(str(archive) + ".sha256")
    if sha_file.exists():
        expected = sha_file.read_text(encoding="utf-8").split()[0].strip()
        actual = sha256_file(archive)
        if actual != expected:
            print(f"CHECKSUM MISMATCH: expected {expected}, got {actual}", file=sys.stderr)
            return 2

    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ps_restore_") as td:
        tar_path = archive
        if archive.name.endswith(".enc"):
            if not args.key_file:
                print("Encrypted archive requires --key-file", file=sys.stderr)
                return 3
            tar_path = Path(td) / "decrypted.tar.gz"
            subprocess.run(
                ["openssl", "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-in", str(archive), "-out", str(tar_path), "-pass", f"file:{args.key_file}"],
                check=True,
            )
        with tarfile.open(tar_path, "r:gz") as tf:
            tf.extractall(target)

    print(f"Restore complete into {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
