// Separable Lanczos-3 resampling on float planes, following Pillow's coefficient rules
// (support widened by the scale factor when shrinking). Same results in Node and every browser.

function lanczos(x) {
  if (x === 0) return 1;
  if (x <= -3 || x >= 3) return 0;
  const px = Math.PI * x;
  return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
}

function coefficients(inSize, outSize) {
  const scale = inSize / outSize, filterScale = Math.max(scale, 1), support = 3 * filterScale;
  const starts = new Int32Array(outSize), counts = new Int32Array(outSize);
  const width = Math.ceil(support) * 2 + 1;
  const weights = new Float32Array(outSize * width);
  for (let x = 0; x < outSize; x++) {
    const center = (x + 0.5) * scale;
    const xmin = Math.max(Math.trunc(center - support + 0.5), 0);
    const xmax = Math.min(Math.trunc(center + support + 0.5), inSize);
    let total = 0;
    for (let i = xmin; i < xmax; i++) total += weights[x * width + i - xmin] = lanczos((i - center + 0.5) / filterScale);
    for (let i = 0; i < xmax - xmin; i++) weights[x * width + i] /= total || 1;
    starts[x] = xmin; counts[x] = xmax - xmin;
  }
  return {starts, counts, weights, width};
}

// plane: Float32Array of inH * inW values. Returns Float32Array of outH * outW values.
export function resize(plane, inW, inH, outW, outH) {
  if (inW === outW && inH === outH) return Float32Array.from(plane);
  const h = coefficients(inW, outW), v = coefficients(inH, outH);
  const mid = new Float32Array(inH * outW);
  for (let y = 0; y < inH; y++) {
    const row = y * inW, outRow = y * outW;
    for (let x = 0; x < outW; x++) {
      const start = h.starts[x], count = h.counts[x], base = x * h.width;
      let sum = 0;
      for (let i = 0; i < count; i++) sum += plane[row + start + i] * h.weights[base + i];
      mid[outRow + x] = sum;
    }
  }
  const out = new Float32Array(outH * outW);
  for (let y = 0; y < outH; y++) {
    const start = v.starts[y], count = v.counts[y], base = y * v.width, outRow = y * outW;
    for (let i = 0; i < count; i++) {
      const w = v.weights[base + i], src = (start + i) * outW;
      for (let x = 0; x < outW; x++) out[outRow + x] += mid[src + x] * w;
    }
  }
  return out;
}
