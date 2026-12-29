// OWM1 payload envelope, matching pentimento/envelope.py: zlib-compressed UTF-8,
// optional scrypt + AES-256-GCM, SHA-256 integrity, 4 interleaved RS(255,207) blocks.
// Version 2 (written by default) hides a random 16-byte seal salt with the note; the seal fingerprint
// is SHA-256('pentimento/seal/v2\0' + salt + note). Version 1 keeps the plain SHA-256 of the note.
// Later versions must keep the error correction and the first five header bytes (magic and version), so
// that an older reader can say "made with a newer version" instead of finding nothing.
import * as rs from './rs.js';
import {scrypt} from './scrypt.js';

export const DATA_BYTES = 828, STREAM_BYTES = 1020, MAX_RAW = 65535, HEADER_SIZE = 46;
const MAGIC = [0x4f, 0x57, 0x4d, 0x31]; // "OWM1"
const VERSIONS = [1, 2];
export const SEAL_SALT_BYTES = 16;
const SEAL_PREFIX = new TextEncoder().encode('pentimento/seal/v2\0');
const utf8 = new TextEncoder();

async function streamThrough(bytes, transform, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) { await reader.cancel(); throw new Error('Invalid compressed message.'); }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

const sha256 = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

export async function sealFingerprint(raw, salt = null) {
  if (!salt) return hex(await sha256(raw));
  const data = new Uint8Array(SEAL_PREFIX.length + salt.length + raw.length);
  data.set(SEAL_PREFIX); data.set(salt, SEAL_PREFIX.length); data.set(raw, SEAL_PREFIX.length + salt.length);
  return hex(await sha256(data));
}

function aad(rawLength, version = 1) {
  const out = new Uint8Array(10);
  out.set([0x4f, 0x57, 0x4d, 0x31, version, 1]);
  new DataView(out.buffer).setUint32(6, rawLength);
  return out;
}

export function passwordBytes(password) {
  const bytes = utf8.encode(password);
  if (!bytes.length || bytes.length > 1024) throw new Error('Password must contain 1–1024 UTF-8 bytes, or be omitted.');
  return bytes;
}

async function aesKey(password, salt, usage) {
  const raw = await scrypt(passwordBytes(password), salt);
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [usage]);
}

export async function pack(message, password = null, {version = 2, sealSalt = null} = {}) {
  if (!VERSIONS.includes(version)) throw new Error('Unknown envelope version.');
  const raw = utf8.encode(message);
  if (raw.length > MAX_RAW) throw new Error('Message exceeds 65,535 UTF-8 bytes.');
  let body = await streamThrough(raw, new CompressionStream('deflate'));
  if (version === 2) {
    const salt = sealSalt || crypto.getRandomValues(new Uint8Array(SEAL_SALT_BYTES));
    if (salt.length !== SEAL_SALT_BYTES) throw new Error('The seal salt must be 16 bytes.');
    const withSalt = new Uint8Array(SEAL_SALT_BYTES + body.length);
    withSalt.set(salt); withSalt.set(body, SEAL_SALT_BYTES);
    body = withSalt;
  }
  const encrypted = password !== null;
  if (encrypted) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), nonce = crypto.getRandomValues(new Uint8Array(12));
    const key = await aesKey(password, salt, 'encrypt');
    const sealed = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv: nonce, additionalData: aad(raw.length, version)}, key, body));
    body = new Uint8Array(28 + sealed.length);
    body.set(salt); body.set(nonce, 16); body.set(sealed, 28);
  }
  if (body.length + HEADER_SIZE > DATA_BYTES) {
    const limit = DATA_BYTES - HEADER_SIZE - (encrypted ? 44 : 0) - (version === 2 ? SEAL_SALT_BYTES : 0);
    throw new Error(`Message is too large for this format; compressed text must fit ${limit} bytes.`);
  }
  const frame = new Uint8Array(DATA_BYTES);
  const view = new DataView(frame.buffer);
  frame.set(MAGIC); frame[4] = version; frame[5] = encrypted ? 1 : 0;
  view.setUint32(6, raw.length); view.setUint32(10, body.length);
  frame.set(await sha256(body), 14);
  frame.set(body, HEADER_SIZE);
  const blocks = [0, 1, 2, 3].map(i => rs.encode(frame.subarray(i * 207, (i + 1) * 207)));
  const stream = new Uint8Array(STREAM_BYTES);
  for (let k = 0; k < 255; k++) for (let b = 0; b < 4; b++) stream[k * 4 + b] = blocks[b][k];
  return stream;
}

// Returns a verified frame or null. Synchronous apart from the SHA-256 check.
export async function readFrame(stream) {
  if (stream.length !== STREAM_BYTES) return null;
  const frame = new Uint8Array(DATA_BYTES), corrected = [];
  try {
    for (let b = 0; b < 4; b++) {
      const block = new Uint8Array(255);
      for (let k = 0; k < 255; k++) block[k] = stream[k * 4 + b];
      const [data, count] = rs.decode(block);
      frame.set(data, b * 207);
      corrected.push(count);
    }
  } catch { return null; }
  const view = new DataView(frame.buffer);
  const version = frame[4], flags = frame[5], rawLength = view.getUint32(6), bodyLength = view.getUint32(10);
  if (MAGIC.some((m, i) => frame[i] !== m)) return null;
  if (version > VERSIONS.at(-1)) return {newer: true, version}; // intact, but the rest of the layout is unknown here
  if (!VERSIONS.includes(version) || flags > 1 || rawLength > MAX_RAW
      || bodyLength > DATA_BYTES - HEADER_SIZE || frame.subarray(HEADER_SIZE + bodyLength).some(Boolean)) return null;
  const body = frame.slice(HEADER_SIZE, HEADER_SIZE + bodyLength);
  const digest = await sha256(body);
  const minimum = (flags === 1 ? 44 : 0) + (version === 2 ? SEAL_SALT_BYTES : 0);
  if (digest.some((v, i) => v !== frame[14 + i]) || body.length < minimum) return null;
  return {body, encrypted: flags === 1, rawLength, corrected, version};
}

export async function reveal(frame, password = null) {
  if (frame.newer) {
    return {status: 'made_with_newer_version', format_version: frame.version,
      hint: 'This picture holds a note in a newer format. Update Pentimento to read it.'};
  }
  const result = {encrypted: frame.encrypted, integrity: 'sha256_verified', corrected_bytes_per_block: frame.corrected};
  let body = frame.body;
  if (frame.encrypted) {
    if (password === null) return {...result, status: 'password_required'};
    try {
      const key = await aesKey(password, body.subarray(0, 16), 'decrypt');
      body = new Uint8Array(await crypto.subtle.decrypt(
        {name: 'AES-GCM', iv: body.subarray(16, 28), additionalData: aad(frame.rawLength, frame.version || 1)}, key, body.subarray(28)));
    } catch (error) {
      if (error && error.name === 'OperationError') return {...result, status: 'invalid_password_or_authentication'};
      throw error;
    }
    result.integrity = 'aes_gcm_verified';
  }
  let sealSalt = null;
  if ((frame.version || 1) === 2) {
    if (body.length < SEAL_SALT_BYTES) return null;
    sealSalt = body.slice(0, SEAL_SALT_BYTES);
    body = body.subarray(SEAL_SALT_BYTES);
  }
  let raw;
  try {
    raw = await streamThrough(body, new DecompressionStream('deflate'), frame.rawLength);
  } catch { return null; }
  if (raw.length !== frame.rawLength) return null;
  let message;
  try { message = new TextDecoder('utf-8', {fatal: true}).decode(raw); } catch { return null; }
  return {...result, status: 'decoded', message, message_bytes: raw.length,
    sha256: hex(await sha256(raw)), seal_fingerprint: await sealFingerprint(raw, sealSalt), seal_salted: sealSalt !== null,
    content_is_untrusted_data: true};
}
