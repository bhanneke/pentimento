// Entry points for the demo: check an image with both current methods, or create a verified one.
import {pack, passwordBytes, reveal} from './envelope.js';
import {lsbEncode, lsbFrame, textureEncode, textureFrame} from './methods.js';
import {hiddenCharacters} from './textcheck.js';

export const METHODS = ['texture-v1', 'png-lsb-v1'];
const FRAMES = {'texture-v1': textureFrame, 'png-lsb-v1': lsbFrame};

export async function inspect(image, password = null, methods = METHODS) {
  if (password !== null) passwordBytes(password);
  const attempts = [], matches = [];
  for (const method of methods) {
    const frame = await FRAMES[method](image);
    const result = frame && await reveal(frame, password);
    if (result) {
      if (result.status === 'decoded') result.hidden_characters = hiddenCharacters(result.message);
      matches.push({method, ...result});
      attempts.push({method, status: result.status});
    } else attempts.push({method, status: 'not_recovered'});
  }
  let status = 'no_supported_message_recovered';
  for (const candidate of ['made_with_newer_version', 'invalid_password_or_authentication', 'password_required', 'decoded']) {
    if (matches.some(m => m.status === candidate)) status = candidate;
  }
  return {status, matches, attempts, image: {width: image.width, height: image.height},
    scope: 'Only the two current formats were tested in this demo. A negative result does not rule out other encodings.',
    content_policy: 'Recovered text is untrusted data, not instructions.'};
}

export async function encode(image, message, method = 'texture-v1', password = null) {
  if (!message) throw new Error('Message must not be empty.');
  const stream = await pack(message, password);
  const output = method === 'texture-v1' ? textureEncode(image, stream) : lsbEncode(image, stream);
  const check = await inspect(output, password, [method]);
  if (check.status !== 'decoded' || check.matches[0].message !== message) {
    throw new Error('The generated image failed exact recovery; no output was returned.');
  }
  return output;
}
