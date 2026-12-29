"""Check the UGC helpers without network access, model weights or media dependencies."""

import json
import runpy
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / ".agents/skills/ugc-shorts/scripts"
check = runpy.run_path(str(SCRIPTS / "check_short.py"))
compare = runpy.run_path(str(SCRIPTS / "compare_openings.py"))
collect = runpy.run_path(str(SCRIPTS / "collect_douyin.py"))
mandarin = runpy.run_path(str(SCRIPTS / "mandarin_pass.py"))


class UGCShortsTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_opening_comparison_includes_display_tags(self):
        def probe(**tags):
            streams = [{"codec_type": "video", **tags}, {"codec_type": "audio"}]
            with patch("subprocess.check_output", return_value=json.dumps({"streams": streams})):
                return compare["probe"]("clip.mp4")

        original = {
            "color_primaries": "bt709",
            "color_transfer": "bt709",
            "color_range": "tv",
            "sample_aspect_ratio": "1:1",
        }
        baseline = probe(**original)
        for tag, value in (
            ("color_primaries", "bt2020"),
            ("color_transfer", "smpte2084"),
            ("color_range", "pc"),
            ("sample_aspect_ratio", "2:1"),
            ("side_data_list", [{"side_data_type": "Display Matrix", "rotation": 90}]),
        ):
            with self.subTest(tag=tag):
                self.assertNotEqual(baseline, probe(**{**original, tag: value}))

    def test_display_shape_includes_pixel_aspect_and_rotation(self):
        portrait = {"width": 1080, "height": 1920, "sample_aspect_ratio": "1:1"}
        for changes, expected, valid in (
            ({}, "9:16", True),
            ({"sample_aspect_ratio": "2:1"}, "9:8", False),
            ({"sample_aspect_ratio": "1:0"}, None, False),
            ({"sample_aspect_ratio": "N/A", "display_aspect_ratio": "9:8"}, "9:8", False),
            ({"side_data_list": [{"rotation": -90}]}, "16:9", False),
            ({"width": 1920, "height": 1080, "tags": {"rotate": "90"}}, "9:16", True),
        ):
            with self.subTest(changes=changes):
                failures = []
                ratio = check["check_display_aspect"]({**portrait, **changes}, failures, [])
                self.assertEqual(ratio, expected)
                self.assertEqual(not failures, valid)

    def test_same_named_model_directories_do_not_share_cached_speech(self):
        first, second = self.root / "one/asr", self.root / "two/asr"
        for directory in (first, second):
            directory.mkdir(parents=True)
            (directory / "config.json").write_text("{}", encoding="utf-8")
        key = mandarin["model_key"]
        self.assertEqual(key(first), key(first / ".." / "asr"))
        self.assertNotEqual(key(first), key(second))
        self.assertNotIn(str(self.root), key(first))
        previous = key(first)
        (first / "config.json").write_text('{"version":2}', encoding="utf-8")
        self.assertNotEqual(previous, key(first))

    def test_collection_and_offline_inventory_accept_the_same_links(self):
        ids = ["7700000000000000001", "7700000000000000002", "7700000000000000003"]
        links = self.root / "expected-ids.txt"
        links.write_text(
            f"https://www.douyin.com/video/{ids[0]}?lang=zh\n"
            f"https://www.iesdouyin.com/share/video/{ids[1]}/\n{ids[2]}\n",
            encoding="utf-8-sig",
        )
        self.assertEqual(collect["read_ids"](links), ids)
        self.assertEqual(collect["read_inventory"](links), ids)

        links.write_text("take-02\n0000123\n", encoding="utf-8")
        self.assertEqual(collect["read_inventory"](links), ["take-02", "0000123"])
        with self.assertRaises(SystemExit):
            collect["read_ids"](links)
