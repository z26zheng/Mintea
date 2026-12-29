from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import os
from pathlib import Path
import runpy
import stat
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
import urllib.error


class FixtureDelivery(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1]
        with patch.object(Path, 'exists', return_value=True), patch.object(Path, 'read_text', return_value='a' * 20):
            self.commands = runpy.run_path(str(root / 'scripts/e2e_household.py'))
        self.login = self.commands['cmd_login']
        self.user = {'id': 'fictional', 'email': self.commands['TEST_EMAIL']}
        self.link = self.commands['HOST'] + '/auth/v1/verify?token=fictional-value&type=magiclink'
        self.generate = Mock(return_value={**self.user, 'action_link': self.link, 'hashed_token': 'second-fixture-value'})
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.parent = Path(directory.name).resolve()
        self.path = self.parent / 'unopened'
        fake = patch.dict(self.login.__globals__, find_test_user=Mock(return_value=self.user), call=self.generate)
        fake.start()
        self.addCleanup(fake.stop)

    def deliver(self, path):
        target = {} if path is None else {'E2E_LOGIN_LINK_FILE': str(path)}
        self.output = StringIO()
        with patch.dict(os.environ, target, clear=True), redirect_stdout(self.output), redirect_stderr(self.output):
            self.login('fictional-key')

    def test_private_destination_gets_one_link_and_no_extra_credentials(self):
        self.deliver(self.path)
        self.generate.assert_called_once_with('fictional-key', '/auth/v1/admin/generate_link', 'POST',
                                             {'type': 'magiclink', 'email': self.commands['TEST_EMAIL']})
        self.assertEqual(self.path.read_text(), self.link + '\n')
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        self.assertNotIn('fictional-value', self.output.getvalue())
        self.assertNotIn('second-fixture-value', self.output.getvalue())
        self.assertNotIn(str(self.parent), self.output.getvalue())
        with self.assertRaises(SystemExit):
            self.deliver(self.path)
        self.generate.assert_called_once()

    def test_missing_unsafe_and_existing_destinations_never_request_a_link(self):
        existing = self.parent / 'used'
        existing.write_text('preserve')
        link = self.parent / 'redirect'
        link.symlink_to(existing)
        redirected = self.parent / 'alias'
        redirected.symlink_to(self.parent, target_is_directory=True)
        public = self.parent / 'public'
        public.mkdir()
        public.chmod(0o755)
        repo = self.parent / 'repo'
        repo.mkdir(mode=0o700)
        (repo / '.git').touch()
        for path in (None, '', 'relative', self.parent / 'missing' / 'new', existing, link,
                     redirected / 'new', public / 'new', repo / 'new'):
            with self.subTest(path=path), self.assertRaises(SystemExit):
                self.deliver(path)
        self.assertEqual(existing.read_text(), 'preserve')
        self.generate.assert_not_called()

    def test_invalid_response_and_interrupted_requests_leave_no_link_or_content_in_output(self):
        valid = self.generate.return_value
        for response in (None, {}, {**valid, 'id': 'another'}, {**valid, 'email': 'unrelated@example.test'},
                         {**valid, 'action_link': self.link.replace('supabase.co', 'example.test')},
                         {**valid, 'action_link': self.link + '&token=another'},
                         {**valid, 'action_link': self.link + '\nsecond-fixture-value'}):
            self.generate.return_value = response
            with self.assertRaises(SystemExit):
                self.deliver(self.path)
            self.assertFalse(self.path.exists())
            self.assertEqual(self.output.getvalue(), '')
        self.generate.side_effect = KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            self.deliver(self.path)
        self.assertFalse(self.path.exists())

    def test_transport_error_omits_provider_response(self):
        with patch('urllib.request.build_opener') as build:
            build.return_value.open.side_effect = urllib.error.HTTPError(
                'https://fixture.example.test', 400, 'private content', {}, None)
            with self.assertRaises(SystemExit) as failure:
                self.commands['call']('fictional-key', '/fixture')
        self.assertEqual(str(failure.exception), 'Fixture request failed with HTTP 400.')
