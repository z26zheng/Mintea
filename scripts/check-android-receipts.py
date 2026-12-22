#!/usr/bin/env python3
"""Check that a packaged Mintea Android build contains the Android OCR engine."""

import argparse
import hashlib
import struct
from pathlib import Path
from zipfile import ZipFile

MODEL_HASH = "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"
LIBRARIES = {"libjpeg.so", "libleptonica.so", "libpngx.so", "libtesseract.so"}
NOTICES = {"Apache-2.0.txt", "IJG-README.txt", "Leptonica.txt", "NOTICE.txt", "libpng.txt"}


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def check_16kb_elf(path, binary):
    # ELF64 little-endian is used by both Android arm64 and x86-64.
    require(binary.startswith(b"\x7fELF\x02\x01"), f"Invalid ELF64 library: {path}")
    offset = struct.unpack_from("<Q", binary, 32)[0]
    entry_size, count = struct.unpack_from("<HH", binary, 54)
    require(entry_size >= 56 and offset + entry_size * count <= len(binary), f"Invalid ELF64 headers: {path}")
    load_segments = 0
    for index in range(count):
        kind, _, file_offset, address, _, _, _, alignment = struct.unpack_from(
            "<IIQQQQQQ", binary, offset + index * entry_size,
        )
        if kind == 1:  # PT_LOAD
            load_segments += 1
            require(alignment >= 16384 and (address - file_offset) % 16384 == 0,
                    f"Unaligned ELF segment in {path}")
    require(load_segments, f"No loadable ELF64 segments in {path}")


def check_package(package):
    require(package.suffix in (".apk", ".aab"), "Use a Mintea APK or AAB.")
    base = "base/" if package.suffix == ".aab" else ""
    with ZipFile(package) as archive:
        paths = set(archive.namelist())
        assets = f"{base}assets/mintea-receipt-ocr"
        model = f"{assets}/eng.traineddata"
        require(model in paths, "Android package is missing its bundled receipt model.")
        require(hashlib.sha256(archive.read(model)).hexdigest() == MODEL_HASH,
                "The bundled Android receipt model does not match the pinned model.")
        for name in NOTICES:
            notice = f"{assets}/licenses/{name}"
            require(notice in paths and archive.getinfo(notice).file_size > 0, f"Missing notice: {notice}")
        abis = {path.removeprefix(f"{base}lib/").split("/")[0] for path in paths
                if path.startswith(f"{base}lib/") and path.endswith(".so")}
        require("arm64-v8a" in abis, "Expected an ARM64 distribution artifact.")
        for abi in sorted(abis):
            for name in sorted(LIBRARIES):
                library = f"{base}lib/{abi}/{name}"
                require(library in paths, f"Missing receipt OCR library: {library}")
                if abi in {"arm64-v8a", "x86_64"}:
                    check_16kb_elf(library, archive.read(library))
    print(f"Verified Android receipt model, notices and native-code alignment for {', '.join(sorted(abis))}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    check_package(parser.parse_args().package)
