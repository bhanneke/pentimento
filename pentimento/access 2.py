"""Access tokens: one unlimited owner key plus revocable, rate-limited guest tokens.

Guest tokens live in a JSON file that stores only SHA-256 hashes. The file is reread
when it changes, so adding or revoking a token needs no server restart.
"""
from collections import deque
import hashlib
import json
import os
from pathlib import Path
import secrets
import tempfile
import threading
import time

PREFIX = 'owm_'
DEFAULT_PER_MINUTE = int(os.getenv('WATERMARK_GUEST_PER_MINUTE', '30'))
DEFAULT_CONCURRENCY = int(os.getenv('WATERMARK_GUEST_CONCURRENCY', '1'))
OWNER = 'owner'


def digest(token):
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def read_tokens(path):
    try:
        with open(path, encoding='utf-8') as handle:
            return json.load(handle).get('tokens', {})
    except FileNotFoundError:
        return {}


def write_tokens(path, tokens):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix='.tokens-')
    with os.fdopen(fd, 'w', encoding='utf-8') as handle:
        json.dump({'tokens': tokens}, handle, indent=1, sort_keys=True)
        handle.write('\n')
    os.chmod(temp, 0o600)
    os.replace(temp, path)


def add_token(path, name, per_minute=DEFAULT_PER_MINUTE):
    if not name or name == OWNER or not name.replace('-', '').replace('_', '').isalnum():
        raise ValueError('Use a short name of letters, digits, "-" or "_" (not "owner").')
    tokens = read_tokens(path)
    if name in tokens:
        raise ValueError(f'A token named {name!r} already exists; revoke it first.')
    token = PREFIX + secrets.token_urlsafe(32)
    tokens[name] = {'sha256': digest(token), 'per_minute': per_minute,
                    'created': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
    write_tokens(path, tokens)
    return token


def revoke_token(path, name):
    tokens = read_tokens(path)
    if tokens.pop(name, None) is None:
        raise ValueError(f'No token named {name!r}.')
    write_tokens(path, tokens)


class RateLimited(Exception):
    def __init__(self, retry_after):
        super().__init__(f'Rate limit reached for this access token. Retry in {retry_after} seconds.')
        self.retry_after = retry_after


class Access:
    """Who is calling. Tokens always work; in tailnet mode, Tailscale Serve's identity headers
    stand in for a token, because Serve replaces any client-sent copies of those headers."""

    def __init__(self, owner_key='', tokens_file=None, concurrency=DEFAULT_CONCURRENCY,
                 tailnet=False, owner_logins=()):
        self.owner_key, self.tokens_file, self.concurrency = owner_key, tokens_file, concurrency
        self.tailnet, self.owner_logins = tailnet, {login.lower() for login in owner_logins}
        self.lock = threading.Lock()
        self.signature, self.by_hash, self.limits = None, {}, {}
        self.recent, self.active = {}, {}

    @property
    def required(self):
        return bool(self.owner_key or self.tokens_file or self.tailnet)

    def _reload(self):
        try:
            stat = os.stat(self.tokens_file)
            signature = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
        except (FileNotFoundError, TypeError):
            signature = None
        if signature == self.signature:
            return
        tokens = read_tokens(self.tokens_file) if signature else {}
        self.by_hash = {entry['sha256']: name for name, entry in tokens.items()}
        self.limits = {name: int(entry.get('per_minute', DEFAULT_PER_MINUTE)) for name, entry in tokens.items()}
        self.signature = signature

    def identify(self, authorization, tailscale_login=None, forwarded_for=None):
        """Return the caller's name, or None when no valid token or tailnet identity is present."""
        scheme, _, token = (authorization or '').partition(' ')
        if scheme != 'Bearer' or not token:
            if not self.tailnet:
                return None
            if tailscale_login:
                login = tailscale_login.strip().lower()
                return OWNER if login in self.owner_logins else f'tailscale:{login}'
            # Shared-in users may arrive without a login header; limit them per tailnet device.
            # The proxy appends the real peer address last, so earlier entries could be client-sent.
            device = (forwarded_for or '').split(',')[-1].strip()
            return f'tailnet-device:{device or "unknown"}'
        # Bytes, because compare_digest rejects non-ASCII str (a crafted header would raise).
        if self.owner_key and secrets.compare_digest(token.encode('utf-8', 'surrogateescape'), self.owner_key.encode('utf-8')):
            return OWNER
        if self.tokens_file and token.startswith(PREFIX):
            with self.lock:
                self._reload()
                return self.by_hash.get(digest(token))
        return None

    def begin(self, name):
        """Admit one request for a guest, or raise RateLimited. The owner is never limited."""
        if name == OWNER:
            return
        now = time.monotonic()
        with self.lock:
            window = self.recent.setdefault(name, deque())
            while window and window[0] <= now - 60:
                window.popleft()
            if self.active.get(name, 0) >= self.concurrency:
                raise RateLimited(5)
            if len(window) >= self.limits.get(name, DEFAULT_PER_MINUTE):
                raise RateLimited(max(1, int(window[0] + 60 - now) + 1))
            window.append(now)
            self.active[name] = self.active.get(name, 0) + 1

    def end(self, name):
        if name == OWNER:
            return
        with self.lock:
            self.active[name] = max(0, self.active.get(name, 0) - 1)
