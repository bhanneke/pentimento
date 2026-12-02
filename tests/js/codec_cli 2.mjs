// Test helper: run the browser core on raw RGB files from Node.
//   node codec_cli.mjs inspect <in.rgb> <width> <height> [password]
//   node codec_cli.mjs encode  <in.rgb> <width> <height> <message.txt> <method> <out.rgb> [password]
import {readFileSync, writeFileSync} from 'node:fs';
import {encode, inspect} from '../../demo/core/codec.js';

const [mode, path, width, height, ...rest] = process.argv.slice(2);
const image = {width: +width, height: +height, rgb: new Uint8Array(readFileSync(path))};
const started = performance.now();
if (mode === 'inspect') {
  const report = await inspect(image, rest[0] ?? null);
  console.log(JSON.stringify({...report, elapsed_ms: Math.round(performance.now() - started)}));
} else {
  const [messageFile, method, out, password] = rest;
  const message = new TextDecoder().decode(readFileSync(messageFile));
  const output = await encode(image, message, method, password ?? null);
  writeFileSync(out, output.rgb);
  console.log(JSON.stringify({width: output.width, height: output.height, elapsed_ms: Math.round(performance.now() - started)}));
}
