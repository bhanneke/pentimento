// Quick checks: RFC 7914 scrypt vectors and RS round trip with errors.
import {scrypt} from '../../demo/core/scrypt.js';
import * as rs from '../../demo/core/rs.js';
const hex = u => Buffer.from(u).toString('hex');
const enc = s => new TextEncoder().encode(s);
const t = Date.now();
const v2 = await scrypt(enc('password'), enc('NaCl'), {N: 1024, r: 8, p: 16, dkLen: 64});
console.log('rfc v2', hex(v2) === 'fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640');
const v1 = await scrypt(enc(''), enc(''), {N: 16, r: 1, p: 1, dkLen: 64});
console.log('rfc v1', hex(v1) === '77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906');
const t2 = Date.now(); const k = await scrypt(enc('test-only-2026'), new Uint8Array(16), {}); console.log('N=32768 r=8 ms', Date.now() - t2, hex(k));
const data = Uint8Array.from({length: 207}, (_, i) => (i * 37) & 255);
const cw = rs.encode(data); for (const p of [3, 50, 100, 150, 200, 210, 240, 254, 1, 9, 77, 88, 99, 123, 145, 166, 177, 188, 199, 222, 233, 244, 250, 2]) cw[p] ^= 0x5a;
const [out, n] = rs.decode(cw); console.log('rs 24 errors corrected', n, Buffer.compare(Buffer.from(out), Buffer.from(data)) === 0);
cw[5] ^= 1; try { rs.decode(cw); console.log('rs 25 errors: UNEXPECTED success'); } catch (e) { console.log('rs 25 errors rejected:', e.message); }
