// Runs the codec off the main thread so the page stays responsive.
import {encode, inspect, METHODS} from './core/codec.js';

function toRGB({width, height, rgba}) {
  const px = new Uint8Array(rgba), rgb = new Uint8Array(width * height * 3);
  for (let p = 0, q = 0; p < px.length; p += 4, q += 3) { rgb[q] = px[p]; rgb[q + 1] = px[p + 1]; rgb[q + 2] = px[p + 2]; }
  return {width, height, rgb};
}

self.onmessage = async ({data}) => {
  const {id, op} = data;
  try {
    if (op === 'inspect') {
      const result = await inspect(toRGB(data.image), data.password ?? null, data.methods || METHODS);
      self.postMessage({id, ok: true, result});
    } else {
      const out = await encode(toRGB(data.image), data.message, data.method, data.password ?? null);
      const rgba = new Uint8ClampedArray(out.width * out.height * 4);
      for (let p = 0, q = 0; q < out.rgb.length; p += 4, q += 3) {
        rgba[p] = out.rgb[q]; rgba[p + 1] = out.rgb[q + 1]; rgba[p + 2] = out.rgb[q + 2]; rgba[p + 3] = 255;
      }
      self.postMessage({id, ok: true, result: {width: out.width, height: out.height, rgba: rgba.buffer}}, [rgba.buffer]);
    }
  } catch (error) {
    self.postMessage({id, ok: false, error: (error && error.message) || String(error)});
  }
};
