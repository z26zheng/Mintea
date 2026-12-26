#!/usr/bin/env python3
"""Check that a packaged Mintea Android build contains the Android OCR engine."""

import argparse
import hashlib
from io import BytesIO
import re
import struct
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

MODEL_HASH = "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"
LIBRARIES = {"libjpeg.so", "libleptonica.so", "libtesseract.so"}
NOTICES = {"Apache-2.0.txt", "IJG-README.txt", "Leptonica.txt", "NOTICE.txt"}
UPSTREAM_ABIS = {"arm64-v8a", "armeabi-v7a", "x86", "x86_64"}
PNG_LIBRARY = re.compile(rb"libpng[a-z0-9_-]*\.so(?:\.[0-9]+)*\x00")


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


def check_libraries(archive, prefix, expected_abis):
    paths = {path.removeprefix(prefix) for path in archive.namelist()
             if path.startswith(prefix) and path.endswith(".so")}
    abis = {path.split("/")[0] for path in paths}
    require(expected_abis <= abis, "Missing expected receipt OCR architectures.")
    for abi in sorted(abis):
        require(f"{abi}/libpngx.so" not in paths, "Found the legacy receipt OCR PNG library.")
        for name in sorted(LIBRARIES):
            path = f"{abi}/{name}"
            require(path in paths, f"Missing receipt OCR library: {prefix}{path}")
            binary = archive.read(prefix + path)
            require(not PNG_LIBRARY.search(binary), f"Unexpected PNG dependency in {prefix}{path}.")
            if abi in {"arm64-v8a", "x86_64"}:
                check_16kb_elf(prefix + path, binary)
    return ", ".join(sorted(abis))


def check_aar(package):
    with ZipFile(package) as archive:
        manifest = ElementTree.fromstring(archive.read("AndroidManifest.xml"))
        require(not any(tag.tag.startswith("uses-permission") for tag in manifest),
                "The receipt OCR AAR declares Android permissions.")
        with ZipFile(BytesIO(archive.read("classes.jar"))) as classes:
            require(not any(b"pngx" in classes.read(path) for path in classes.namelist() if path.endswith(".class")),
                    "The receipt OCR wrapper still loads the legacy PNG library.")
        abis = check_libraries(archive, "jni/", UPSTREAM_ABIS)
    print(f"Verified the permission-free receipt OCR AAR without PNG dependencies for {abis}.")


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
        abis = check_libraries(archive, f"{base}lib/", {"arm64-v8a"})
    print(f"Verified Android receipt model, notices and native-code alignment without PNG dependencies for {abis}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    package = parser.parse_args().package
    if package.suffix == ".aar":
        check_aar(package)
    else:
        check_package(package)
