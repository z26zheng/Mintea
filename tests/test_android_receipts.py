from contextlib import redirect_stdout
import hashlib
from io import BytesIO, StringIO
from pathlib import Path
import runpy
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import warnings
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


script = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "check-android-receipts.py"))
check_package = script["check_package"]
model = b"fictional receipt OCR model"
page_size = 16 * 1024


def elf64(machine=183, segments=None):
    if segments is None:
        segments = [(1, 5, 0, 0, 0, 64, 64, page_size)]
    header = struct.pack("<16sHHIQQQIHHHHHH", b"\x7fELF\x02\x01\x01", 3, machine, 1,
                         0, 64, 0, 0, 64, 56, len(segments), 0, 0, 0)
    return header + b"".join(struct.pack("<IIQQQQQQ", *segment) for segment in segments)


def elf32(machine=40):
    header = struct.pack("<16sHHIIIIIHHHHHH", b"\x7fELF\x01\x01\x01", 3, machine, 1,
                         0, 52, 0, 0, 52, 32, 1, 0, 0, 0)
    load = struct.pack("<IIIIIIII", 1, 0, 0, 0, len(header), len(header), 5, 4096)
    return header + load


class AndroidReceiptPackageTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        digest = patch.dict(check_package.__globals__, {"MODEL_HASH": hashlib.sha256(model).hexdigest()})
        digest.start()
        self.addCleanup(digest.stop)

    def package(self, suffix, additional=(), receipt_abis=("arm64-v8a",), *, zip_alignment=page_size):
        package = self.directory / f"fixture.{suffix}"
        base = "base/" if suffix == "aab" else ""
        assets = base + "assets/mintea-receipt-ocr/"
        binaries = {"arm64-v8a": elf64(), "x86_64": elf64(machine=62), "armeabi-v7a": elf32()}
        libraries = [(f"{base}lib/{abi}/{library}", binaries[abi])
                     for abi in receipt_abis for library in sorted(script["LIBRARIES"])]
        with ZipFile(package, "w") as archive:
            archive.writestr(assets + "eng.traineddata", model)
            for notice in sorted(script["NOTICES"]):
                archive.writestr(assets + "licenses/" + notice, b"notice")
            for path, content in (*libraries, *additional):
                if suffix != "apk" or not path.startswith("lib/") or not path.endswith(".so"):
                    archive.writestr(path, content)
                elif zip_alignment is None:
                    archive.writestr(path, content, compress_type=ZIP_DEFLATED)
                else:
                    entry = ZipInfo(path)
                    payload_without_padding = archive.fp.tell() + 30 + len(path.encode("utf-8"))
                    padding = (-payload_without_padding - 4) % zip_alignment
                    entry.extra = struct.pack("<HH", 0xD935, padding) + bytes(padding)
                    archive.writestr(entry, content)
                    entry.extra = b""  # Padding belongs only in the local header.
        return package

    def test_apk_allows_32_bit_libraries_and_png_used_outside_receipts(self):
        library = elf64(segments=[(1, 5, 0x1000, 0x5000, 0, 0, page_size, page_size),
                                  (1, 4, 0, 0, 0, 64, 64, 4 * page_size),
                                  (4, 4, 0, 0, 0, 0, 0, 4)])
        package = self.package("apk", [
            ("lib/arm64-v8a/libvendor.so", library + b"libpng.so\0"),
            ("lib/armeabi-v7a/libvendor.so", elf32()),
            ("lib/arm64-v8a/wrap.sh", b"#!/system/bin/sh"),
            ("assets/examples/lib/arm64-v8a/libexample.so", b"example resource"),
        ], receipt_abis=("arm64-v8a", "armeabi-v7a"))
        with redirect_stdout(StringIO()) as output:
            check_package(package)
        self.assertIn("all packaged 64-bit Android native libraries", output.getvalue())
        self.assertIn("16 KiB ZIP payload alignment", output.getvalue())

    def test_rejects_4k_apk_zip_payload_alignment_with_16k_elf_alignment(self):
        package = self.package("apk", zip_alignment=4096)
        with self.assertRaisesRegex(SystemExit, r"Unaligned APK ZIP payload for lib/arm64-v8a/libjpeg\.so"):
            check_package(package)

    def test_apk_allows_compressed_native_libraries_with_16k_elf_alignment(self):
        package = self.package("apk", zip_alignment=None)
        with redirect_stdout(StringIO()):
            check_package(package)

    def test_rejects_unaligned_third_party_apk_and_aab_libraries(self):
        for suffix, prefix in (("apk", ""), ("aab", "base/"), ("aab", "reporting/")):
            for abi, machine in (("arm64-v8a", 183), ("x86_64", 62)):
                path = f"{prefix}lib/{abi}/libvendor.so"
                unaligned = elf64(machine, [(1, 5, 0, 0, 0, 64, 64, 4096)])
                with self.subTest(suffix=suffix, path=path), self.assertRaisesRegex(SystemExit, f"Unaligned.*{path}"):
                    check_package(self.package(suffix, [(path, unaligned)]))

    def test_aab_feature_libraries_do_not_require_receipt_libraries_in_the_feature(self):
        package = self.package("aab", [
            ("reporting/lib/x86_64/libvendor.so", elf64(machine=62)),
            ("lib/lib/arm64-v8a/libvendor.so", elf64()),
        ])
        with redirect_stdout(StringIO()):
            check_package(package)

    def test_rejects_malformed_or_ambiguous_native_paths(self):
        for prefix, suffix, paths in (
            ("", "apk", ["lib//arm64-v8a/libvendor.so", "./lib/arm64-v8a/libvendor.so",
                         "lib\\arm64-v8a\\libvendor.so", "lib/arm64-v8a/x/libvendor.so"]),
            ("base/", "aab", ["base/lib/../lib/arm64-v8a/libvendor.so", "reporting/lib/mistyped/libvendor.so",
                              "base/lib/arm64-v8a/libvendor.so/", "lib/arm64-v8a/libvendor.so"]),
        ):
            for path in (*paths, f"{prefix}lib/arm64-v8a/libjpeg.so"):
                with self.subTest(path=path), warnings.catch_warnings(), self.assertRaisesRegex(SystemExit, "archive path|library path|library ABI"):
                    warnings.simplefilter("ignore", UserWarning)  # Intentional duplicate ZIP path.
                    check_package(self.package(suffix, [(path, elf64())]))

    def test_rejects_mislabeled_or_truncated_elf(self):
        for abi, content, error in (
            ("armeabi-v7a", elf64(), "Invalid ELF32"),
            ("x86_64", elf64(), "Invalid ELF64"),
            ("arm64-v8a", elf32(), "Invalid ELF64"),
            ("arm64-v8a", elf64()[:32], "Truncated ELF64 header"),
            ("arm64-v8a", elf64()[:-1], "Invalid ELF64 program headers"),
        ):
            path = f"lib/{abi}/libvendor.so"
            with self.subTest(abi=abi, error=error), self.assertRaisesRegex(SystemExit, error):
                check_package(self.package("apk", [(path, content)]))

    def test_rejects_invalid_load_segments_even_with_large_alignment(self):
        for segment, error in (
            ((4, 4, 0, 0, 0, 0, 0, 4), "No loadable ELF64 segments"),
            ((1, 5, 0, 0, 0, 2048, 2048, page_size), "Invalid ELF64 load segment bounds"),
            ((1, 5, 0, 0, 0, 64, 32, page_size), "Invalid ELF64 load segment bounds"),
            ((1, 5, 0, 0x1000, 0, 64, 64, page_size), "Unaligned ELF segment"),
            ((1, 5, 0, 0, 0, 64, 64, 3 * page_size), "Unaligned ELF segment"),
        ):
            path = "base/lib/arm64-v8a/libvendor.so"
            with self.subTest(segment=segment), self.assertRaisesRegex(SystemExit, error):
                check_package(self.package("aab", [(path, elf64(segments=[segment]))]))

    def test_native_alignment_reads_only_headers(self):
        path = "base/lib/arm64-v8a/libvendor.so"
        contents = elf64() + b"unused payload"
        read_sizes = []

        class HeaderStream(BytesIO):
            def read(self, size=-1):
                read_sizes.append(size)
                return super().read(size)

        script["check_16kb_elf"](path, HeaderStream(contents), len(contents))
        self.assertEqual(read_sizes, [64, 56])

    def test_legacy_receipt_png_library_is_still_rejected(self):
        with self.assertRaisesRegex(SystemExit, "legacy receipt OCR PNG library"):
            check_package(self.package("apk", [("lib/arm64-v8a/libpngx.so", elf64())]))
