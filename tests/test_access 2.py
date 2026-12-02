import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
from pentimento import access, api
from pentimento.api import app

INSPECT = {'image_id': 'x' * 32}  # unknown handle: cheap 422, but still a counted POST


class AccessTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.file = Path(self.temp.name) / 'tokens.json'
        self.access = access.Access('owner-key', self.file)
        self.client = TestClient(app, base_url='http://localhost')
        self.patch = patch.object(api, 'ACCESS', self.access)
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        self.temp.cleanup()

    def post(self, token=None, headers=None):
        headers = dict(headers or {})
        if token:
            headers['Authorization'] = f'Bearer {token}'
        return self.client.post('/v1/inspect', json=INSPECT, headers=headers)

    def test_file_stores_only_hashes(self):
        token = access.add_token(self.file, 'anna', 5)
        text = self.file.read_text()
        self.assertTrue(token.startswith('owm_'))
        self.assertNotIn(token, text)
        self.assertIn(access.digest(token), text)
        self.assertEqual(oct(self.file.stat().st_mode & 0o777), '0o600')

    def test_owner_and_guest_tokens_and_revocation_without_restart(self):
        token = access.add_token(self.file, 'anna', 5)
        self.assertEqual(self.post().status_code, 401)
        self.assertEqual(self.post('wrong').status_code, 401)
        self.assertEqual(self.post('owm_wrong').status_code, 401)
        self.assertEqual(self.post('owner-key').status_code, 422)
        self.assertEqual(self.post(token).status_code, 422)
        access.revoke_token(self.file, 'anna')
        self.assertEqual(self.post(token).status_code, 401)

    def test_non_ascii_authorization_is_rejected_not_crashed(self):
        response = self.post(headers={'Authorization': b'Bearer caf\xe9'})  # raw latin-1 byte, as a crafted client sends
        self.assertEqual(response.status_code, 401)

    def test_guest_rate_limit_and_unlimited_owner(self):
        token = access.add_token(self.file, 'bob', 2)
        self.assertEqual([self.post(token).status_code for _ in range(2)], [422, 422])
        limited = self.post(token)
        self.assertEqual(limited.status_code, 429)
        self.assertGreaterEqual(int(limited.headers['retry-after']), 1)
        self.assertIn('Rate limit reached', limited.json()['detail'])
        self.assertEqual({self.post('owner-key').status_code for _ in range(5)}, {422})

    def test_one_request_at_a_time_per_guest(self):
        self.access.begin('carol')
        with self.assertRaises(access.RateLimited) as caught:
            self.access.begin('carol')
        self.assertEqual(caught.exception.retry_after, 5)
        self.access.end('carol')
        self.access.begin('carol')
        self.access.begin(access.OWNER)
        self.access.begin(access.OWNER)

    def test_tailnet_mode_needs_no_token_and_limits_guests_by_login(self):
        self.access.tailnet = True
        self.access.owner_logins = {'owner@example.com'}
        guest = {'Tailscale-User-Login': 'guest@example.com', 'X-Forwarded-For': '100.64.0.9'}
        owner = {'Tailscale-User-Login': 'Owner@Example.com'}
        self.assertEqual(self.access.identify(None, 'guest@example.com'), 'tailscale:guest@example.com')
        self.assertEqual(self.access.identify(None, 'Owner@Example.com'), access.OWNER)
        self.assertEqual(self.access.identify(None, None, '6.6.6.6, 100.64.0.7'), 'tailnet-device:100.64.0.7')
        self.assertEqual(self.access.identify('Bearer owner-key', 'guest@example.com'), access.OWNER)
        self.access.limits['tailscale:guest@example.com'] = 2
        self.assertEqual([self.post(headers=guest).status_code for _ in range(3)], [422, 422, 429])
        self.assertEqual({self.post(headers=owner).status_code for _ in range(4)}, {422})
        self.assertEqual(self.post(headers={'X-Forwarded-For': '100.64.0.8'}).status_code, 422)

    def test_tailnet_mode_refuses_non_tailscale_hostnames(self):
        env = {**os.environ, 'WATERMARK_TAILNET_ACCESS': '1', 'WATERMARK_HOSTS': 'example.org,localhost'}
        env.pop('WATERMARK_API_KEY', None)
        result = subprocess.run([sys.executable, '-c', 'import pentimento.api'], capture_output=True, text=True, env=env)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('requires every remote hostname to be a Tailscale .ts.net name', result.stderr)
        env['WATERMARK_HOSTS'] = 'box.tail1234.ts.net,localhost'
        self.assertEqual(subprocess.run([sys.executable, '-c', 'import pentimento.api'], env=env).returncode, 0)

    def test_cli_add_list_revoke(self):
        env = {**os.environ, 'WATERMARK_TOKENS_FILE': str(self.file)}
        run = lambda *args: subprocess.run([sys.executable, '-m', 'pentimento', 'token', *args],
                                           capture_output=True, text=True, env=env)
        added = run('add', 'dora', '--per-minute', '7')
        self.assertEqual(added.returncode, 0, added.stderr)
        token = added.stdout.strip().splitlines()[-1]
        self.assertEqual(self.access.identify(f'Bearer {token}'), 'dora')
        self.assertIn('dora\t7/min', run('list').stdout)
        self.assertNotEqual(run('add', 'dora').returncode, 0)
        self.assertEqual(run('revoke', 'dora').returncode, 0)
        self.assertIsNone(self.access.identify(f'Bearer {token}'))


if __name__ == '__main__':
    unittest.main()
