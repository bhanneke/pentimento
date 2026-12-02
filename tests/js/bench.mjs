// Worst-case timings for the demo core (negative scans try every orientation and gain).
import {encode, inspect} from '../../demo/core/codec.js';
function photo(w, h) {
  const rgb = new Uint8Array(w * h * 3);
  let s = 7;
  for (let p = 0; p < w * h; p++) for (let ch = 0; ch < 3; ch++) { s = (s * 1103515245 + 12345) >>> 0; rgb[3 * p + ch] = (((p % w) * 97 + ((p / w) | 0) * 53 + ch * 40) % 200) + (s >>> 28); }
  return {width: w, height: h, rgb};
}
const time = async (label, fn) => { const t = performance.now(); const r = await fn(); console.log(label.padEnd(44), Math.round(performance.now() - t), 'ms'); return r; };
for (const [w, h] of [[1280, 1280], [2048, 2048], [4000, 3000]]) {
  const img = photo(w, h);
  await time(`negative check ${w}x${h}`, () => inspect(img));
}
const sq = photo(3000, 3000);
const made = await time('create texture from 3000x3000 (incl. verify)', () => encode(sq, 'benchmark ✓', 'texture-v1'));
await time('positive check of that 2048 output', () => inspect(made));
await time('create texture + password (scrypt x2)', () => encode(photo(1280, 1280), 'pw', 'texture-v1', 'secret'));
