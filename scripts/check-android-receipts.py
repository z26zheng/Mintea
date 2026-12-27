#!/usr/bin/env python3
"""Check Android receipt OCR assets and packaged native library alignment."""

import argparse
import hashlib
from io import BytesIO
import re
import stat
import struct
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZIP_STORED, ZipFile

MODEL_HASH = "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"
LIBRARIES = {"libjpeg.so", "libleptonica.so", "libtesseract.so"}
NOTICES = {"Apache-2.0.txt", "IJG-README.txt", "Leptonica.txt", "NOTICE.txt"}
ELF64_MACHINES = {"arm64-v8a": 183, "x86_64": 62}
ELF32_MACHINES = {"armeabi-v7a": 40, "x86": 3}
UPSTREAM_ABIS = ELF64_MACHINES.keys() | ELF32_MACHINES.keys()
PNG_LIBRARY = re.compile(rb"libpng[a-z0-9_-]*\.so(?:\.[0-9]+)*\x00")
ELF64_HEADER = struct.Struct("<16sHHIQQQIHHHHHH")
ELF64_PROGRAM_HEADER = struct.Struct("<IIQQQQQQ")
ZIP_LOCAL_HEADER = struct.Struct("<4s22xHH")  # Signature, filename length and extra field length.
PAGE_SIZE = 16 * 1024
MAX_PROGRAM_TABLE_SIZE = 64 * 1024  # Android's ELF loader limit.


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def check_16kb_elf(path, binary, size=None):
    if size is None:
        size = len(binary)
        binary = BytesIO(binary)
    header = binary.read(ELF64_HEADER.size)
    require(len(header) == ELF64_HEADER.size, f"Truncated ELF64 header: {path}")
    ident, _, machine, version, _, offset, _, _, header_size, entry_size, count, *_ = ELF64_HEADER.unpack(header)
    abi = path.rpartition("/")[0].rpartition("/")[2]
    require(ident.startswith(b"\x7fELF\x02\x01\x01") and version == 1 and machine == ELF64_MACHINES.get(abi, machine),
            f"Invalid ELF64 library: {path}")
    table_size = entry_size * count
    require(header_size == ELF64_HEADER.size and entry_size == ELF64_PROGRAM_HEADER.size
            and 0 < table_size <= MAX_PROGRAM_TABLE_SIZE and header_size <= offset and offset + table_size <= size,
            f"Invalid ELF64 program headers: {path}")
    binary.seek(offset)
    table = binary.read(table_size)
    require(len(table) == table_size, f"Truncated ELF64 program headers: {path}")
    has_load_segment = False
    for kind, _, file_offset, address, _, file_size, memory_size, alignment in ELF64_PROGRAM_HEADER.iter_unpack(table):
        if kind == 1:  # PT_LOAD
            has_load_segment = True
            require(file_size <= memory_size and (not file_size or file_offset + file_size <= size),
                    f"Invalid ELF64 load segment bounds: {path}")
            require(alignment >= PAGE_SIZE and (alignment & (alignment - 1)) == 0
                    and (address - file_offset) % alignment == 0,
                    f"Unaligned ELF segment in {path}")
    require(has_load_segment, f"No loadable ELF64 segments in {path}")


def archive_entries(archive):
    entries = {}
    for entry in archive.infolist():
        name = entry.orig_filename.removesuffix("/")
        require(entry.orig_filename == entry.filename and "\\" not in name
                and all(part not in ("", ".", "..") for part in name.split("/")),
                f"Invalid Android archive path: {entry.orig_filename!r}")
        require(name not in entries, f"Duplicate Android archive path: {name!r}")
        entries[name] = entry
    return entries


def check_native_libraries(archive, entries, library_directory, module_prefix=False):
    directory_index = int(module_prefix)
    libraries = set()
    for path, entry in entries.items():
        if not path.endswith(".so"):
            continue
        parts = path.split("/")
        if module_prefix and len(parts) == 3 and parts[0] == library_directory and parts[1] in UPSTREAM_ABIS:
            raise SystemExit(f"Android App Bundle native library path is missing a module: {path!r}")
        if parts[directory_index:directory_index + 1] != [library_directory]:
            continue
        require(len(parts) == directory_index + 3 and len(parts[-1]) > len(".so")
                and not entry.is_dir() and not stat.S_ISLNK(entry.external_attr >> 16),
                f"Invalid Android native library path: {path!r}")
        abi = parts[-2]
        require(abi in UPSTREAM_ABIS, f"Unknown Android native library ABI: {path!r}")
        with archive.open(entry) as binary:
            if abi in ELF64_MACHINES:
                check_16kb_elf(path, binary, entry.file_size)
            else:
                # 32-bit builds do not need 16 KiB alignment. Verify the ABI so
                # a 64-bit library cannot evade the check under a 32-bit path.
                header = binary.read(52)
                require(len(header) == 52 and header.startswith(b"\x7fELF\x01\x01\x01")
                        and struct.unpack_from("<H", header, 18)[0] == ELF32_MACHINES[abi],
                        f"Invalid ELF32 library for {abi}: {path}")
        libraries.add(path)
    return libraries


def check_receipt_libraries(archive, libraries, prefix, expected_abis):
    abis = {path.split("/")[-2] for path in libraries if path.startswith(prefix)}
    require(expected_abis <= abis, "Missing expected receipt OCR architectures.")
    for abi in sorted(abis):
        require(f"{prefix}{abi}/libpngx.so" not in libraries, "Found the legacy receipt OCR PNG library.")
        for name in sorted(LIBRARIES):
            path = f"{prefix}{abi}/{name}"
            require(path in libraries, f"Missing receipt OCR library: {path}")
            require(not PNG_LIBRARY.search(archive.read(path)), f"Unexpected PNG dependency in {path}.")
    return ", ".join(sorted(abis))


def check_apk_zip_alignment(package_file, entries, libraries):
    for path in sorted(libraries):
        entry = entries[path]
        if entry.compress_type != ZIP_STORED:
            continue  # These libraries are extracted before loading.
        package_file.seek(entry.header_offset)
        header = package_file.read(ZIP_LOCAL_HEADER.size)
        require(len(header) == ZIP_LOCAL_HEADER.size, f"Truncated APK native library header: {path}")
        signature, filename_length, extra_length = ZIP_LOCAL_HEADER.unpack(header)
        require(signature == b"PK\x03\x04", f"Invalid APK native library header: {path}")
        # zipalign pads the local extra field, which may differ from the central directory.
        payload_offset = entry.header_offset + ZIP_LOCAL_HEADER.size + filename_length + extra_length
        require(payload_offset % PAGE_SIZE == 0,
                f"Unaligned APK ZIP payload for {path}. Run zipalign -c -P 16 4 on the APK.")


def check_aar(package):
    with ZipFile(package) as archive:
        entries = archive_entries(archive)
        manifest = ElementTree.fromstring(archive.read("AndroidManifest.xml"))
        require(not any(tag.tag.startswith("uses-permission") for tag in manifest),
                "The receipt OCR AAR declares Android permissions.")
        with ZipFile(BytesIO(archive.read("classes.jar"))) as classes:
            require(not any(b"pngx" in classes.read(path) for path in classes.namelist() if path.endswith(".class")),
                    "The receipt OCR wrapper still loads the legacy PNG library.")
        libraries = check_native_libraries(archive, entries, "jni")
        abis = check_receipt_libraries(archive, libraries, "jni/", UPSTREAM_ABIS)
    print(f"Verified the permission-free receipt OCR AAR without PNG dependencies for {abis}.")


def check_package(package):
    require(package.suffix in (".apk", ".aab"), "Use a Mintea APK or AAB.")
    is_bundle = package.suffix == ".aab"
    base = "base/" if is_bundle else ""
    with package.open("rb") as package_file, ZipFile(package_file) as archive:
        entries = archive_entries(archive)
        assets = f"{base}assets/mintea-receipt-ocr"
        model = f"{assets}/eng.traineddata"
        require(model in entries and not entries[model].is_dir(), "Android package is missing its bundled receipt model.")
        with archive.open(entries[model]) as model_file:
            require(hashlib.file_digest(model_file, "sha256").hexdigest() == MODEL_HASH,
                    "The bundled Android receipt model does not match the pinned model.")
        for name in NOTICES:
            notice = f"{assets}/licenses/{name}"
            require(notice in entries and not entries[notice].is_dir() and entries[notice].file_size > 0,
                    f"Missing notice: {notice}")
        libraries = check_native_libraries(archive, entries, "lib", module_prefix=is_bundle)
        abis = check_receipt_libraries(archive, libraries, f"{base}lib/", {"arm64-v8a"})
        if not is_bundle:
            check_apk_zip_alignment(package_file, entries, libraries)
    print(f"Verified Android receipt model, notices and OCR libraries without PNG dependencies for {abis}.")
    print("Verified 16 KiB ELF load segment alignment for all packaged 64-bit Android native libraries.")
    if not is_bundle:
        print("Verified 16 KiB ZIP payload alignment for all uncompressed APK native libraries.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    package = parser.parse_args().package
    if package.suffix == ".aar":
        check_aar(package)
    else:
        check_package(package)
