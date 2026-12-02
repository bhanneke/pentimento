// scrypt (RFC 7914) on top of WebCrypto PBKDF2-HMAC-SHA256. No third-party code.

async function pbkdf2(password, salt, length) {
  const key = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 1}, key, length * 8);
  return new Uint8Array(bits);
}

// Salsa20/8 core on 16 words, in place: b = Salsa(b ^ x) as BlockMix needs it.
function salsaXor(b, bi, x, xi) {
  const j = new Uint32Array(16);
  for (let i = 0; i < 16; i++) j[i] = b[bi + i] ^= x[xi + i];
  let x0 = j[0], x1 = j[1], x2 = j[2], x3 = j[3], x4 = j[4], x5 = j[5], x6 = j[6], x7 = j[7],
    x8 = j[8], x9 = j[9], x10 = j[10], x11 = j[11], x12 = j[12], x13 = j[13], x14 = j[14], x15 = j[15], u;
  for (let i = 0; i < 8; i += 2) {
    u = x0 + x12; x4 ^= u << 7 | u >>> 25; u = x4 + x0; x8 ^= u << 9 | u >>> 23;
    u = x8 + x4; x12 ^= u << 13 | u >>> 19; u = x12 + x8; x0 ^= u << 18 | u >>> 14;
    u = x5 + x1; x9 ^= u << 7 | u >>> 25; u = x9 + x5; x13 ^= u << 9 | u >>> 23;
    u = x13 + x9; x1 ^= u << 13 | u >>> 19; u = x1 + x13; x5 ^= u << 18 | u >>> 14;
    u = x10 + x6; x14 ^= u << 7 | u >>> 25; u = x14 + x10; x2 ^= u << 9 | u >>> 23;
    u = x2 + x14; x6 ^= u << 13 | u >>> 19; u = x6 + x2; x10 ^= u << 18 | u >>> 14;
    u = x15 + x11; x3 ^= u << 7 | u >>> 25; u = x3 + x15; x7 ^= u << 9 | u >>> 23;
    u = x7 + x3; x11 ^= u << 13 | u >>> 19; u = x11 + x7; x15 ^= u << 18 | u >>> 14;
    u = x0 + x3; x1 ^= u << 7 | u >>> 25; u = x1 + x0; x2 ^= u << 9 | u >>> 23;
    u = x2 + x1; x3 ^= u << 13 | u >>> 19; u = x3 + x2; x0 ^= u << 18 | u >>> 14;
    u = x5 + x4; x6 ^= u << 7 | u >>> 25; u = x6 + x5; x7 ^= u << 9 | u >>> 23;
    u = x7 + x6; x4 ^= u << 13 | u >>> 19; u = x4 + x7; x5 ^= u << 18 | u >>> 14;
    u = x10 + x9; x11 ^= u << 7 | u >>> 25; u = x11 + x10; x8 ^= u << 9 | u >>> 23;
    u = x8 + x11; x9 ^= u << 13 | u >>> 19; u = x9 + x8; x10 ^= u << 18 | u >>> 14;
    u = x15 + x14; x12 ^= u << 7 | u >>> 25; u = x12 + x15; x13 ^= u << 9 | u >>> 23;
    u = x13 + x12; x14 ^= u << 13 | u >>> 19; u = x14 + x13; x15 ^= u << 18 | u >>> 14;
  }
  const out = [x0, x1, x2, x3, x4, x5, x6, x7, x8, x9, x10, x11, x12, x13, x14, x15];
  for (let i = 0; i < 16; i++) b[bi + i] = (j[i] + out[i]) >>> 0;
}

function blockMix(b, y, r) {
  // X = B[2r-1]; for each i: X = Salsa(X ^ B[i]); Y[i] = X; then even blocks first.
  const x = b.slice((2 * r - 1) * 16, 2 * r * 16);
  for (let i = 0; i < 2 * r; i++) {
    salsaXor(x, 0, b, i * 16);
    y.set(x, (i % 2 ? r + (i >> 1) : i >> 1) * 16);
  }
  b.set(y);
}

export async function scrypt(password, salt, {N = 32768, r = 8, p = 1, dkLen = 32} = {}) {
  const blockWords = 32 * r;
  const b = await pbkdf2(password, salt, p * 128 * r);
  const words = new Uint32Array(b.buffer, b.byteOffset, b.length / 4);
  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const swap = w => ((w & 0xff) << 24 | (w & 0xff00) << 8 | (w >>> 8) & 0xff00 | w >>> 24) >>> 0;
  if (!littleEndian) for (let i = 0; i < words.length; i++) words[i] = swap(words[i]);
  const v = new Uint32Array(N * blockWords), y = new Uint32Array(blockWords);
  for (let k = 0; k < p; k++) {
    const x = words.subarray(k * blockWords, (k + 1) * blockWords);
    for (let i = 0; i < N; i++) {
      v.set(x, i * blockWords);
      blockMix(x, y, r);
    }
    for (let i = 0; i < N; i++) {
      const j = x[(2 * r - 1) * 16] & (N - 1);
      for (let t = 0; t < blockWords; t++) x[t] ^= v[j * blockWords + t];
      blockMix(x, y, r);
    }
  }
  if (!littleEndian) for (let i = 0; i < words.length; i++) words[i] = swap(words[i]);
  return pbkdf2(password, b, dkLen);
}
