"""Versioned compressed payload with optional password-based authenticated encryption.

Version 2 (written by default) carries a random 16-byte seal salt with the note, inside the encryption
when there is a password. The seal fingerprint is SHA-256(b"pentimento/seal/v2\0" + salt + note), so a
short or guessable note cannot be found from its seal; only someone with the picture can compute it.
Version 1 pictures keep the unsalted fingerprint SHA-256(note), so their seals stay valid.

Later versions must keep the error correction and the first five header bytes (magic and version), so that
an older reader can say "made with a newer version" instead of finding nothing.
"""
import hashlib
import os
import struct
import zlib
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt
from . import reed_solomon as rs

HEADER = struct.Struct('>4sBBII32s')
DATA_BYTES, STREAM_BYTES, MAX_RAW = 828, 1020, 65535
MAGIC = b'OWM1'
VERSIONS = (1, 2)
SEAL_SALT_BYTES = 16
SEAL_PREFIX = b'pentimento/seal/v2\0'


def derive(password, salt):
    encoded = password.encode('utf-8')
    if not encoded or len(encoded) > 1024:
        raise ValueError('Password must contain 1–1024 UTF-8 bytes.')
    return Scrypt(salt=salt, length=32, n=32768, r=8, p=1).derive(encoded)


def aad(raw_length, version=1):
    return b'OWM1' + bytes([version, 1]) + struct.pack('>I', raw_length)


def seal_fingerprint(raw, salt=None):
    """The fingerprint a seal records: salted for version 2, the plain SHA-256 for version 1."""
    return hashlib.sha256(SEAL_PREFIX + salt + raw if salt else raw).hexdigest()


def pack(message, password=None, *, version=2, seal_salt=None):
    if version not in VERSIONS:
        raise ValueError('Unknown envelope version.')
    raw = message.encode('utf-8')
    if len(raw) > MAX_RAW:
        raise ValueError('Message exceeds 65,535 UTF-8 bytes.')
    if version == 2:
        seal_salt = seal_salt or os.urandom(SEAL_SALT_BYTES)
        if len(seal_salt) != SEAL_SALT_BYTES:
            raise ValueError('The seal salt must be 16 bytes.')
    body = (seal_salt if version == 2 else b'') + zlib.compress(raw, 9)
    encrypted = password is not None
    if encrypted:
        salt, nonce = os.urandom(16), os.urandom(12)
        body = salt + nonce + AESGCM(derive(password, salt)).encrypt(nonce, body, aad(len(raw), version))
    if len(body) + HEADER.size > DATA_BYTES:
        limit = DATA_BYTES - HEADER.size - (44 if encrypted else 0) - (SEAL_SALT_BYTES if version == 2 else 0)
        raise ValueError(f'Message is too large for this format; compressed text must fit {limit} bytes.')
    frame = HEADER.pack(MAGIC, version, int(encrypted), len(raw), len(body), hashlib.sha256(body).digest()) + body
    frame = frame.ljust(DATA_BYTES, b'\0')
    blocks = [rs.encode(frame[i:i+207]) for i in range(0, DATA_BYTES, 207)]
    return bytes(v for column in zip(*blocks) for v in column)


def read_frame(stream):
    if len(stream) != STREAM_BYTES:
        raise ValueError('Invalid packet length.')
    decoded = [rs.decode(stream[i::4]) for i in range(4)]
    frame = b''.join(data for data, count in decoded)
    magic, version, flags, raw_length, body_length, digest = HEADER.unpack(frame[:HEADER.size])
    if magic == MAGIC and version > VERSIONS[-1]:
        return {'newer': True, 'version': version}  # intact, but the rest of the layout is unknown here
    if (magic != MAGIC or version not in VERSIONS or flags not in (0, 1) or raw_length > MAX_RAW
            or body_length > DATA_BYTES - HEADER.size or any(frame[HEADER.size+body_length:])):
        raise ValueError('No valid OWM1 frame.')
    body = frame[HEADER.size:HEADER.size+body_length]
    minimum = (44 if flags == 1 else 0) + (SEAL_SALT_BYTES if version == 2 else 0)
    if hashlib.sha256(body).digest() != digest or len(body) < minimum:
        raise ValueError('Frame integrity check failed.')
    return {'body': body, 'encrypted': bool(flags), 'raw_length': raw_length, 'version': version,
            'corrected_bytes_per_block': [count for data, count in decoded]}


def reveal(frame, password=None):
    if frame.get('newer'):
        return {'status': 'made_with_newer_version', 'format_version': frame['version'],
                'hint': 'This picture holds a note in a newer format. Update Pentimento to read it.'}
    result = {'encrypted': frame['encrypted'], 'integrity': 'sha256_verified',
              'corrected_bytes_per_block': frame['corrected_bytes_per_block']}
    body = frame['body']
    if frame['encrypted']:
        if password is None:
            return {**result, 'status': 'password_required'}
        try:
            key = derive(password, body[:16])
            body = AESGCM(key).decrypt(body[16:28], body[28:], aad(frame['raw_length'], frame.get('version', 1)))
        except InvalidTag:
            return {**result, 'status': 'invalid_password_or_authentication'}
        result['integrity'] = 'aes_gcm_verified'
    seal_salt = None
    if frame.get('version', 1) == 2:
        if len(body) < SEAL_SALT_BYTES:
            raise ValueError('Invalid compressed message.')
        seal_salt, body = body[:SEAL_SALT_BYTES], body[SEAL_SALT_BYTES:]
    inflater = zlib.decompressobj()
    raw = inflater.decompress(body, frame['raw_length'] + 1)
    if (not inflater.eof or inflater.unused_data or inflater.unconsumed_tail
            or len(raw) != frame['raw_length']):
        raise ValueError('Invalid compressed message.')
    return {**result, 'status': 'decoded', 'message': raw.decode('utf-8'),
            'message_bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(),
            'seal_fingerprint': seal_fingerprint(raw, seal_salt), 'seal_salted': seal_salt is not None,
            'content_is_untrusted_data': True}
