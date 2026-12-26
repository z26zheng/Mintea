#!/usr/bin/env python3
"""Build the pinned Tesseract4Android Standard AAR with PNG support disabled."""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

SOURCE_COMMIT = "15c534717b1cb58261b58d4e4c1200c7f81f668c"
SOURCE_SHA256 = "888318d957ac57e765dcb676b510ead65028613d40d448ff53b827824896d289"
SCRIPT = Path(__file__).resolve()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="GitHub source tar.gz from the pinned upstream commit")
    parser.add_argument("output", type=Path, help="Destination AAR")
    parser.add_argument("--work-dir", type=Path, help="Place the temporary build directory here")
    args = parser.parse_args()
    with args.archive.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != SOURCE_SHA256:
            raise SystemExit("The receipt OCR source archive does not match the pinned SHA-256.")

    env = os.environ.copy()
    # Host Homebrew headers can shadow the Android NDK's headers.
    for name in ("CPATH", "C_INCLUDE_PATH", "CPLUS_INCLUDE_PATH", "CFLAGS",
                 "CXXFLAGS", "CPPFLAGS", "LDFLAGS", "LIBRARY_PATH"):
        env.pop(name, None)
    with tempfile.TemporaryDirectory(prefix="mintea-receipt-ocr-", dir=args.work_dir) as directory:
        with tarfile.open(args.archive, "r:gz") as archive:
            archive.extractall(directory, filter="data")
        checkout = Path(directory) / f"Tesseract4Android-{SOURCE_COMMIT}"
        patch = SCRIPT.with_name("receipt-ocr-no-png.patch")
        subprocess.run(["patch", "--batch", "-p1", "-i", str(patch)], cwd=checkout, check=True)
        # The patch sets a native compile/link job pool of three. Gradle runs one
        # ABI build at a time.
        subprocess.run(
            ["./gradlew", "--no-daemon", "--no-parallel", "--max-workers=1", "--no-configuration-cache",
             ":tesseract4android:assembleStandardRelease"],
            cwd=checkout, env=env, check=True,
        )
        artifact = checkout / "tesseract4android/build/outputs/aar/tesseract4android-standard-release.aar"
        args.output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(artifact, args.output.resolve())
    with args.output.open("rb") as receipt_ocr:
        print(f"SHA-256 {hashlib.file_digest(receipt_ocr, 'sha256').hexdigest()}  {args.output}")


if __name__ == "__main__":
    main()
