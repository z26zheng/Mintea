from contextlib import redirect_stderr, redirect_stdout
from email.message import Message
from functools import partial
import http.client
from io import BytesIO, StringIO
import os
from pathlib import Path
import runpy
import stat
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
import urllib.error
import urllib.request
import urllib.response


class FixtureDelivery(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1]
        with patch.object(Path, 'read_text', return_value='a' * 20):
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


class FixtureTransport(unittest.TestCase):
    ref = 'a0' * 10
    route = '/fixture?account=fictional-route-data'

    def setUp(self):
        self.scripts = Path(__file__).resolve().parents[1] / 'scripts'
        with patch.object(Path, 'read_text', return_value=self.ref + '\n'):
            household = runpy.run_path(str(self.scripts / 'e2e_household.py'))
        self.sandbox = runpy.run_path(str(self.scripts / 'e2e_sandbox.py'))
        self.calls = (partial(household['call'], 'fictional-key'), self.sandbox['Api'](self.ref, 'fictional-key').call)

    def test_http_errors_close_without_reading_or_disclosing_a_provider_body(self):
        for transport in self.calls:
            for body in (None, BytesIO(b'fictional-provider-password')):
                error = urllib.error.HTTPError('https://fixture.example.test', 400, 'private content', {}, body)
                self.addCleanup(error.close)
                with self.subTest(transport=transport, has_body=body is not None), patch('urllib.request.build_opener') as build:
                    build.return_value.open.side_effect = error
                    with patch.object(error, 'read') as read, self.assertRaises(SystemExit) as failure:
                        transport(self.route)
                    read.assert_not_called()
                    self.assertTrue(error.closed)
                    self.assertTrue(failure.exception.__suppress_context__)
                    self.assertEqual(str(failure.exception), 'Fixture request failed with HTTP 400.')

    def test_non_http_failures_hide_protocol_and_connection_details(self):
        for transport in self.calls:
            for error in (urllib.error.URLError('fictional-link'), http.client.BadStatusLine('private status')):
                with self.subTest(transport=transport, error=type(error)), patch('urllib.request.build_opener') as build:
                    build.return_value.open.side_effect = error
                    with self.assertRaises(SystemExit) as failure:
                        transport(self.route)
                    self.assertTrue(failure.exception.__suppress_context__)
                    self.assertEqual(str(failure.exception), 'Fixture request failed. Check the project and connection.')

    def test_redirects_close_the_original_response_without_a_second_request(self):
        real_build_opener = urllib.request.build_opener
        for transport in self.calls:
            for status, target in ((301, '/relative'), (302, 'https://other.example.test'), (303, 'https://['),
                                   (307, 'https://other.example.test'), (308, '/relative')):
                requests = []
                body = BytesIO(b'fictional-provider-password')
                self.addCleanup(body.close)

                class FixtureHTTPS(urllib.request.HTTPSHandler):
                    def https_open(self, request):
                        requests.append(request.full_url)
                        headers = Message()
                        headers['Location'] = target
                        response = urllib.response.addinfourl(body, headers, request.full_url, status)
                        response.msg = 'private redirect reason'
                        return response

                with self.subTest(transport=transport, status=status), patch('urllib.request.build_opener') as build:
                    build.side_effect = lambda *handlers: real_build_opener(urllib.request.ProxyHandler({}), FixtureHTTPS(), *handlers)
                    with self.assertRaises(SystemExit) as failure:
                        transport(self.route)
                self.assertEqual(requests, [f'https://{self.ref}.supabase.co{self.route}'])
                self.assertTrue(body.closed)
                self.assertEqual(str(failure.exception), f'Fixture request failed with HTTP {status}.')

    def test_invalid_linked_project_references_never_reach_the_cli(self):
        for malformed in ('', 'a' * 19, 'a' * 21, 'A' * 20, 'é' * 20, 'a' * 19 + '/', 'a' * 19 + '@', 'a\n' + '0' * 18):
            with self.subTest(reference=malformed), patch.object(Path, 'read_text', return_value=malformed), \
                    patch('subprocess.run') as cli, patch('urllib.request.build_opener') as build:
                for load in (lambda: runpy.run_path(str(self.scripts / 'e2e_household.py')), self.sandbox['project_ref'],
                             lambda: self.sandbox['service_key'](malformed), lambda: self.sandbox['Api'](malformed, 'fictional-key')):
                    with self.assertRaisesRegex(SystemExit, '^invalid linked Supabase project reference$'):
                        load()
                cli.assert_not_called()
                build.assert_not_called()
        with patch.object(Path, 'read_text', return_value=self.ref + '\n'):
            self.assertEqual(self.sandbox['project_ref'](), self.ref)
