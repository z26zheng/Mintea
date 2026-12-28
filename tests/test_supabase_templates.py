"""App-facing content and deployment bindings for the Supabase Auth emails."""

import re
import unittest
from html.parser import HTMLParser
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = ROOT / 'supabase/templates'
ACTION_TEMPLATES = ('confirmation', 'recovery', 'email_change', 'invite')
NOTICE_TEMPLATES = (
    'password_changed_notification', 'email_changed_notification',
    'mfa_factor_enrolled_notification', 'mfa_factor_unenrolled_notification',
    'identity_linked_notification', 'identity_unlinked_notification',
)


class TemplateMarkup(HTMLParser):
    def __init__(self, text):
        super().__init__()
        self.elements = []
        self.feed(text)
        self.close()

    def handle_starttag(self, tag, attrs):
        self.elements.append((tag, dict(attrs)))

    def attributes(self, tag):
        return [attrs for name, attrs in self.elements if name == tag]


def inline_styles(attributes):
    return dict(declaration.split(':', 1) for declaration in attributes.get('style', '').split(';') if declaration)


def contrast(foreground, background):
    def luminance(color):
        rgb = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        linear = [value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4 for value in rgb]
        return sum(channel * weight for channel, weight in zip(linear, (0.2126, 0.7152, 0.0722)))

    dark, light = sorted((luminance(foreground), luminance(background)))
    return (light + 0.05) / (dark + 0.05)


class SupabaseTemplateTest(unittest.TestCase):
    def test_auth_template_paths_resolve_for_the_deployment_cli(self):
        config = (ROOT / 'supabase/config.toml').read_text()
        entries = re.findall(
            r'^\[auth\.email\.(template|notification)\.[^\]]+\]\n'
            r'(?:[^\[\n]*\n)*?content_path = "([^"]+)"', config, re.MULTILINE,
        )
        self.assertEqual(len(entries), len(ACTION_TEMPLATES) + len(NOTICE_TEMPLATES))
        for name in NOTICE_TEMPLATES:
            field = name.removesuffix('_notification')
            self.assertIn(f'[auth.email.notification.{field}]\nenabled = true', config)
        for kind, name in entries:
            with self.subTest(name=name):
                base = ROOT if kind == 'template' else ROOT / 'supabase'
                path = base / name
                self.assertEqual(path.parent.resolve(), TEMPLATES)
                self.assertTrue(path.is_file())

    def test_auth_templates_use_only_the_original_links_and_a_static_preview(self):
        for name in (*ACTION_TEMPLATES, *NOTICE_TEMPLATES):
            with self.subTest(name=name):
                html = (TEMPLATES / f'{name}.html').read_text()
                markup = TemplateMarkup(html)
                fields = re.findall(r'{{[^{}]+}}', html)
                if name == 'email_change':
                    # The account owner can reach Help without taking the action.
                    self.assertEqual(fields, ['{{ .ConfirmationURL }}', '{{ .SiteURL }}'])
                    links = ['{{ .ConfirmationURL }}', '{{ .SiteURL }}/help']
                elif name in ACTION_TEMPLATES:
                    self.assertEqual(fields, ['{{ .ConfirmationURL }}'])
                    links = ['{{ .ConfirmationURL }}']
                else:
                    self.assertEqual(fields, ['{{ .SiteURL }}', '{{ .SiteURL }}'])
                    links = ['{{ .SiteURL }}/help']
                self.assertEqual([attributes['href'] for attributes in markup.attributes('a')], links)
                preview = re.search(r'<div aria-hidden="true"[^>]*>([^<]+)</div>', html)
                self.assertIsNotNone(preview)
                self.assertNotIn('{{', preview.group(1))
                self.assertNotIn('@', preview.group(1))
                for tag, attributes in markup.elements:
                    self.assertNotIn(tag, {'form', 'img', 'iframe', 'link', 'script'})
                    self.assertNotIn('src', attributes)

    def test_auth_templates_are_fluid_and_keep_text_and_actions_readable(self):
        for name in (*ACTION_TEMPLATES, *NOTICE_TEMPLATES):
            with self.subTest(name=name):
                markup = TemplateMarkup((TEMPLATES / f'{name}.html').read_text())
                self.assertEqual(markup.attributes('html'), [{'lang': 'en'}])
                self.assertEqual(len(markup.attributes('h1')), 1)
                self.assertTrue(any(attributes.get('name') == 'viewport' for attributes in markup.attributes('meta')))
                tables = markup.attributes('table')
                self.assertTrue(all(attributes.get('role') == 'presentation' for attributes in tables))
                panels = [attributes for attributes in tables if attributes.get('bgcolor') == '#ffffff']
                self.assertEqual(len(panels), 1)
                panel_style = inline_styles(panels[0])
                self.assertEqual((panel_style['width'], panel_style['max-width']), ('100%', '560px'))
                for attributes in markup.attributes('h1') + markup.attributes('p'):
                    self.assertGreaterEqual(contrast(inline_styles(attributes)['color'], '#ffffff'), 4.5)

                links = markup.attributes('a')
                self.assertEqual(len(links), 2 if name == 'email_change' else 1)
                if name in ACTION_TEMPLATES:
                    style = inline_styles(links.pop(0))
                    self.assertGreaterEqual(contrast(style['color'], '#006342'), 4.5)
                    vertical_padding = int(style['padding'].split()[0].removesuffix('px'))
                    line_height = int(style['line-height'].removesuffix('px'))
                    self.assertGreaterEqual(line_height + 2 * vertical_padding, 48)
                for link in links:
                    self.assertEqual(link['href'], '{{ .SiteURL }}/help')
                    style = inline_styles(link)
                    self.assertGreaterEqual(contrast(style['color'], '#ffffff'), 4.5)
                    self.assertEqual(style['text-decoration'], 'underline')

    def test_secure_email_change_instructions_apply_to_both_inboxes(self):
        html = (TEMPLATES / 'email_change.html').read_text()
        self.assertIn('link in each inbox, in either order', html)
        self.assertIn('current sign-in email stays active until you confirm both', html)
        self.assertIn('If either link expires, request a new email change in Mintea.', html)
