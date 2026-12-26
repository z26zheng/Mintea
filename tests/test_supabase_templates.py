"""The pinned CLI uses two different bases for auth email paths."""

import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class SupabaseTemplateTest(unittest.TestCase):
    def test_auth_template_paths_resolve_for_the_deployment_cli(self):
        config = (ROOT / 'supabase/config.toml').read_text()
        entries = re.findall(
            r'^\[auth\.email\.(template|notification)\.[^\]]+\]\n'
            r'(?:[^\[\n]*\n)*?content_path = "([^"]+)"', config, re.MULTILINE,
        )
        self.assertEqual(len(entries), 6)
        for kind, name in entries:
            with self.subTest(name=name):
                base = ROOT if kind == 'template' else ROOT / 'supabase'
                path = base / name
                self.assertEqual(path.parent.resolve(), ROOT / 'supabase/templates')
                self.assertTrue(path.is_file())
