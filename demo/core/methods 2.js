// The two current methods, matching pentimento/codecs.py: texture-v1 (DCT-pair texture at 2048 px)
// and png-lsb-v1 (RGB low bits). Images are {width, height, rgb: Uint8Array of width*height*3}.
import {readFrame, STREAM_BYTES} from './envelope.js';
import {resize} from './resample.js';

export const SIZE = 2048, GRID = 256, REPEATS = 5, STEP = 40, BITS = STREAM_BYTES * 8;
const GAINS = [1, .95, .9, .85, .8, 1.05, 1.1];

const KERNEL = new Float64Array(64);
for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
  KERNEL[r * 8 + c] = (Math.cos(Math.PI * (2 * c + 1) / 16) - Math.cos(Math.PI * (2 * r + 1) / 16)) / (4 * Math.SQRT2);
}

// Pseudo-random block order (xorshift, seed "AWT2"), identical to the Python shuffle.
const POSITIONS = (() => {
  const indices = [];
  for (let y = 2; y < GRID - 2; y++) for (let x = 2; x < GRID - 2; x++) indices.push(y * GRID + x);
  let state = 0x41575432;
  for (let i = indices.length - 1; i > 0; i--) {
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    const j = state % (i + 1);
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return Int32Array.from(indices.slice(0, BITS * REPEATS));
})();

// Source pixel for (r, c) of orientation o (0–3: rotations by 90° counter-clockwise,
// 4–7: the mirrored image rotated), for an image of h rows and w columns.
function source(o, r, c, h, w) {
  switch (o) {
    case 0: return [r, c];
    case 1: return [c, w - 1 - r];
    case 2: return [h - 1 - r, w - 1 - c];
    case 3: return [h - 1 - c, r];
    case 4: return [r, w - 1 - c];
    case 5: return [c, r];
    case 6: return [h - 1 - r, c];
    default: return [h - 1 - c, w - 1 - r];
  }
}

function bitsOf(stream) {
  const bits = new Uint8Array(stream.length * 8);
  for (let i = 0; i < bits.length; i++) bits[i] = (stream[i >> 3] >> (7 - (i & 7))) & 1;
  return bits;
}

function packBits(bits) {
  const out = new Uint8Array(bits.length >> 3);
  for (let i = 0; i < bits.length; i++) if (bits[i]) out[i >> 3] |= 128 >> (i & 7);
  return out;
}

export function grayPlane(image) {
  const {rgb, width, height} = image, gray = new Float32Array(width * height);
  for (let p = 0; p < gray.length; p++) gray[p] = rgb[3 * p] * .299 + rgb[3 * p + 1] * .587 + rgb[3 * p + 2] * .114;
  return gray;
}

// ---- texture-v1 ----

export async function textureFrame(image) {
  // Resizing commutes with the 8 square orientations, so resize once and remap.
  const g = resize(grayPlane(image), image.width, image.height, SIZE, SIZE);
  const d = new Float64Array(POSITIONS.length), soft = new Float64Array(BITS), bits = new Uint8Array(BITS);
  for (let o = 0; o < 8; o++) {
    for (let k = 0; k < POSITIONS.length; k++) {
      const by = (POSITIONS[k] / GRID) | 0, bx = POSITIONS[k] % GRID;
      let sum = 0;
      for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
        const [sr, sc] = source(o, by * 8 + r, bx * 8 + c, SIZE, SIZE);
        sum += g[sr * SIZE + sc] * KERNEL[r * 8 + c];
      }
      d[k] = sum;
    }
    for (const gain of GAINS) {
      soft.fill(0);
      const scale = Math.PI / (STEP * gain);
      for (let k = 0; k < d.length; k++) soft[k % BITS] += Math.cos(d[k] * scale);
      for (let i = 0; i < BITS; i++) bits[i] = soft[i] < 0 ? 1 : 0;
      const frame = await readFrame(packBits(bits));
      if (frame) return frame;
    }
  }
  return null;
}

export function textureEncode(image, stream) {
  if (image.width !== image.height) throw new Error('Subtle texture needs a square picture.');
  const planes = [0, 1, 2].map(ch => {
    const plane = new Float32Array(image.width * image.height);
    for (let p = 0; p < plane.length; p++) plane[p] = image.rgb[3 * p + ch];
    return resize(plane, image.width, image.height, SIZE, SIZE);
  });
  const bits = bitsOf(stream), delta = new Float32Array(SIZE * SIZE);
  for (let k = 0; k < POSITIONS.length; k++) {
    const by = (POSITIONS[k] / GRID) | 0, bx = POSITIONS[k] % GRID, bit = bits[k % BITS];
    let d = 0;
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      const p = (by * 8 + r) * SIZE + bx * 8 + c;
      d += (planes[0][p] * .299 + planes[1][p] * .587 + planes[2][p] * .114) * KERNEL[r * 8 + c];
    }
    const target = (2 * Math.floor((d / STEP - bit) / 2 + .5) + bit) * STEP, change = (target - d) / 2;
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) delta[(by * 8 + r) * SIZE + bx * 8 + c] = change * KERNEL[r * 8 + c];
  }
  const rgb = new Uint8Array(SIZE * SIZE * 3);
  for (let p = 0; p < SIZE * SIZE; p++) for (let ch = 0; ch < 3; ch++) {
    rgb[3 * p + ch] = Math.min(255, Math.max(0, Math.floor(planes[ch][p] + delta[p] + .5)));
  }
  return {width: SIZE, height: SIZE, rgb};
}

// ---- png-lsb-v1 ----

export async function lsbFrame(image) {
  const {width: w, height: h, rgb} = image;
  if (w * h * 3 < BITS) return null;
  const bits = new Uint8Array(BITS);
  for (let o = 0; o < 8; o++) {
    const ow = o % 2 ? h : w;  // odd orientations swap the axes
    for (let f = 0; f < BITS; f++) {
      const pixel = (f / 3) | 0, [sr, sc] = source(o, (pixel / ow) | 0, pixel % ow, h, w);
      bits[f] = rgb[(sr * w + sc) * 3 + (f % 3)] & 1;
    }
    const frame = await readFrame(packBits(bits));
    if (frame) return frame;
  }
  return null;
}

export function lsbEncode(image, stream) {
  const bits = bitsOf(stream);
  if (image.rgb.length < bits.length) throw new Error('Image needs at least 2,720 pixels for this packet.');
  const rgb = Uint8Array.from(image.rgb);
  for (let i = 0; i < bits.length; i++) rgb[i] = (rgb[i] & 254) | bits[i];
  return {width: image.width, height: image.height, rgb};
}
