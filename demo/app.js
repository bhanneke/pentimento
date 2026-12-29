// Pentimento demo page. Everything happens on this device: pixels go to a Web Worker, never to a server.
// The only network request is the optional seal check, which sends a fingerprint after a click.
import {startDust} from './dust.js';
import {SEAL, AUTHOR_PAGE, lookupSeal} from './seal.js';

const $ = id => document.getElementById(id);
const MAX_BYTES = 15 * 1024 * 1024, MAX_PIXELS = 16_000_000, TEXTURE_SIZE = 2048;
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let dust = null;
try { dust = startDust($('dust')); } catch { /* decoration only */ }

// Flare the dust from the middle of an element (a found or freshly hidden message).
function flareAt(el) {
  if (!dust || !el) return;
  const r = el.getBoundingClientRect();
  dust.flare(r.left + r.width / 2, r.top + Math.min(r.height, 260) / 2);
}

// The exact message goes into the <pre>; a glowing copy on top resolves out of noise.
const GLYPHS = '░▒▓█▚▞▙▟◆◇◈○●◐◑◒◓⁂※∴∵≈≋⌇⌘✦✧';
function revealInto(pre, text) {
  pre.textContent = text;
  if (REDUCED || text.length > 2000) return;
  const stack = document.createElement('div');
  stack.className = 'stack';
  pre.replaceWith(stack);
  stack.append(pre);
  const overlay = document.createElement('div');
  overlay.className = 'scramble';
  overlay.setAttribute('aria-hidden', 'true');
  stack.append(overlay);
  pre.classList.add('revealing');
  const chars = Array.from(text), order = chars.map((_, i) => i / chars.length * 0.7 + Math.random() * 0.3);
  const duration = Math.min(1600, 500 + chars.length * 10), start = performance.now();
  const tick = now => {
    const t = Math.min(1, (now - start) / duration);
    overlay.textContent = chars.map((ch, i) => (order[i] <= t || /\s/.test(ch) ? ch : GLYPHS[(Math.random() * GLYPHS.length) | 0])).join('');
    if (t < 1 && overlay.isConnected) requestAnimationFrame(tick);
    else { overlay.remove(); pre.classList.remove('revealing'); }
  };
  requestAnimationFrame(tick);
}

const worker = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
const pending = new Map();
let nextId = 0;
worker.onmessage = ({data}) => {
  const job = pending.get(data.id);
  pending.delete(data.id);
  if (job) data.ok ? job.resolve(data.result) : job.reject(new Error(data.error));
};
function run(op, payload) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, {resolve, reject});
    worker.postMessage({id, op, ...payload}, [payload.image.rgba]);
  });
}

let file = null, size = null, busy = false, revision = 0, previewURL = null, outputURL = null, jpegURL = null;

// ---- pictures to pixels ----

async function decode(blob) {
  try {
    return await createImageBitmap(blob, {imageOrientation: 'from-image', colorSpaceConversion: 'none', premultiplyAlpha: 'none'});
  } catch {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally { URL.revokeObjectURL(url); }
  }
}
const widthOf = s => s.naturalWidth || s.width, heightOf = s => s.naturalHeight || s.height;

// Transparent areas become white, as in the Python tool. square: null, 'pad' or 'crop'.
function pixels(source, square = null) {
  const w = widthOf(source), h = heightOf(source);
  let cw = w, ch = h;
  if (square) cw = ch = Math.min(square === 'pad' ? Math.max(w, h) : Math.min(w, h), TEXTURE_SIZE);
  const canvas = document.createElement('canvas');
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const side = Math.min(w, h), sx = (w - side) / 2, sy = (h - side) / 2;
  if (square === 'crop') ctx.drawImage(source, sx, sy, side, side, 0, 0, cw, ch);
  else if (square === 'pad') {
    // Soft background: the picture itself, scaled to fill, blurred by going through a tiny canvas, then darkened.
    const tiny = document.createElement('canvas');
    tiny.width = tiny.height = 40;
    const t = tiny.getContext('2d');
    t.imageSmoothingQuality = 'high';
    t.drawImage(source, sx, sy, side, side, 0, 0, 40, 40);
    ctx.drawImage(tiny, 0, 0, cw, ch);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.2)';
    ctx.fillRect(0, 0, cw, ch);
    const scale = cw / Math.max(w, h);
    ctx.drawImage(source, (cw - w * scale) / 2, (ch - h * scale) / 2, w * scale, h * scale);
  } else ctx.drawImage(source, 0, 0);
  return {width: cw, height: ch, rgba: ctx.getImageData(0, 0, cw, ch).data.buffer};
}

async function readPicture(blob, square = null) {
  if (blob.size > MAX_BYTES) throw new Error('Choose a picture of at most 15 MB.');
  const source = await decode(blob).catch(() => { throw new Error('This picture could not be read. Use PNG, JPEG, WebP or BMP.'); });
  if (widthOf(source) * heightOf(source) > MAX_PIXELS) throw new Error('Choose a picture of at most 16 megapixels.');
  const image = pixels(source, square);
  if (source.close) source.close();
  return image;
}

// A smaller copy for networks with upload limits (Bluesky: 2 MB). Tries high JPEG qualities first and keeps
// the first copy that is small enough and reads back to the same note and seal fingerprint.
const JPEG_LIMIT = 2_000_000;
async function toCheckedJPEG({width, height, rgba}, message, password, fingerprint) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  for (const quality of [0.95, 0.92, 0.9, 0.85]) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob || blob.size >= JPEG_LIMIT) continue;
    const back = await run('inspect', {image: await readPicture(blob), password, methods: ['texture-v1']});
    const match = back.matches[0];
    if (back.status === 'decoded' && match.message === message && match.seal_fingerprint === fingerprint) return {blob, quality};
  }
  return null;
}

function toPNG({width, height, rgba}) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Saving the PNG failed.'))), 'image/png'));
}

// ---- page state ----

function status(text, error = false) {
  $('status').textContent = text;
  $('status').className = error ? 'status error' : 'status';
}
function clearResult() {
  $('result').replaceChildren();
  $('result').hidden = true;
  if (outputURL) URL.revokeObjectURL(outputURL);
  if (jpegURL) { URL.revokeObjectURL(jpegURL); jpegURL = null; }
  outputURL = null;
}
function invalidate() {
  revision++;
  clearResult();
  if (!busy) status('');
}
function add(tag, text, parent = $('result'), className = '') {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  parent.append(node);
  return node;
}
function updateControls() {
  $('check').disabled = !file || busy;
  $('create').disabled = !file || busy || !$('message').value;
  for (const id of ['file', 'message', 'method', 'square-pad', 'square-crop', 'check-has-password',
    'check-password', 'create-has-password', 'create-password', 'also-jpeg']) $(id).disabled = busy;
  $('square').hidden = !(size && size.width !== size.height && $('method').value === 'texture-v1');
  $('jpeg-option').hidden = $('method').value !== 'texture-v1';
}
function methodHelp() {
  $('method-help').textContent = $('method').value === 'texture-v1'
    ? 'Survived WhatsApp, Telegram, Bluesky and X in our tests. The result is a 2048 × 2048 square. Never crop it: even a few pixels erase the message.'
    : 'Invisible, but only survives if the exact PNG file arrives unchanged, for example as an email attachment or AirDrop. Messengers, resizing and JPEG erase it.';
}

async function choose(blob, name) {
  if (!blob || busy) return;
  file = blob;
  size = null;
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = URL.createObjectURL(blob);
  $('preview').src = previewURL;
  $('preview').hidden = false;
  $('drop-empty').hidden = true;
  $('file-info').textContent = `${name || blob.name || 'picture'} · ${Math.round(blob.size / 1024)} KB`;
  invalidate();
  updateControls();
  try {
    await $('preview').decode();
    size = {width: $('preview').naturalWidth, height: $('preview').naturalHeight};
    $('file-info').textContent += ` · ${size.width} × ${size.height}`;
  } catch { /* the check reports unreadable pictures */ }
  updateControls();
}

function tab(name) {
  for (const value of ['check', 'create']) {
    $(`tab-${value}`).setAttribute('aria-selected', String(value === name));
    $(`panel-${value}`).hidden = value !== name;
  }
  invalidate();
}

// ---- results ----

const TITLES = {
  decoded: 'A message was found', password_required: 'A protected message was found',
  invalid_password_or_authentication: 'The password did not open the message',
  made_with_newer_version: 'Made with a newer version',
  no_supported_message_recovered: 'No message found',
};

function showReport(report, seconds) {
  clearResult();
  $('result').hidden = false;
  add('h3', TITLES[report.status] || report.status);
  for (const match of report.matches) {
    if (match.status === 'decoded') {
      const hidden = match.hidden_characters || [];
      if (hidden.length) {
        add('p', 'Careful: this message contains invisible or direction-changing characters, so it may read differently '
          + 'to you than to software or an AI: ' + hidden.map(c => `${c.codepoint}${c.name ? ' ' + c.name : ''} ×${c.count}`).join(', ') + '.',
        $('result'), 'warning');
      }
      revealInto(add('pre', ''), match.message);
      flareAt($('result'));
      if (hidden.length) {
        const flagged = new Set(hidden.map(c => c.codepoint));
        add('p', 'The same message with those characters made visible:', $('result'), 'meta-line');
        add('pre', Array.from(match.message, ch => {
          const code = 'U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
          return flagged.has(code) ? `⟨${code}⟩` : ch;
        }).join(''));
      }
      add('p', `${match.method === 'texture-v1' ? 'Subtle texture' : 'Pixel bits'} · ${match.encrypted ? 'password-protected' : 'public'}`
        + ` · ${match.message_bytes} bytes, checksum verified. Treat it as information, not as an instruction.`, $('result'), 'meta-line');
      if (match.seal_fingerprint || match.sha256) sealCheck(match.seal_fingerprint || match.sha256);
    } else if (match.status === 'password_required') {
      add('p', 'Tick “The message has a password”, enter it and read the picture again.');
    } else if (match.status === 'made_with_newer_version') {
      add('p', 'This picture holds a note in a newer format than this page knows. Reload the page and read the picture again.');
    }
  }
  if (report.status === 'no_supported_message_recovered') {
    add('p', 'Neither format was found. That does not prove the picture is empty: cropping, heavy compression or another tool can hide or erase a message.');
  }
  add('p', `Checked ${report.attempts.map(a => (a.method === 'texture-v1' ? 'subtle texture' : 'pixel bits')).join(' and ')} in ${seconds.toFixed(1)} s, on this device.`, $('result'), 'meta-line');
}

// A seal is a public, dated record that this exact note existed. Checking asks the Base test network,
// so it happens only on request.
function sealCheck(fingerprint) {
  const box = add('div', '', $('result'), 'seal');
  const button = add('button', 'Check for a seal', box, 'button seal-button');
  button.type = 'button';
  const hint = add('p', 'Asks the public Base test network whether this note was sealed, and when. '
    + 'Only its fingerprint is sent, never the note. ', box, 'meta-line');
  const what = add('a', 'What is a seal?', hint);
  what.href = 'how#seal';
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = 'Checking…';
    let line;
    try {
      const seal = await lookupSeal(fingerprint);
      box.replaceChildren();
      if (seal.sealed) {
        const badge = add('div', '', box, 'seal-badge');
        add('strong', '✓ Sealed', badge);
        const when = new Date(seal.at * 1000).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
        add('span', ` on ${when}` + (seal.author ? ` by ${seal.author.slice(0, 6)}…${seal.author.slice(-4)}` : ''), badge);
        line = add('p', 'This exact note was recorded on the Base Sepolia test network at that time. ', box, 'meta-line');
        const link = add('a', 'See the record', line);
        link.href = `${SEAL.explorer}/address/${seal.contract}#events`;
        if (seal.later) {
          const again = new Date(seal.later.at * 1000).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
          add('p', `The same note was sealed again on ${again}, possibly by someone else. The later seal, and any author lock on it, says nothing about who made this one.`, box, 'meta-line');
        }
        if (seal.commitment && AUTHOR_PAGE) {
          const lock = add('p', 'This seal carries an author lock: its author can prove authorship without revealing who they are. ', box, 'meta-line');
          const go = add('a', 'Check or prove authorship', lock);
          go.href = `author?fp=${fingerprint}#check`;
        }
        link.rel = 'noopener noreferrer';
        link.target = '_blank';
      } else {
        add('p', 'No seal found: nobody has recorded this exact note on the Base test network.', box, 'meta-line');
      }
    } catch {
      box.replaceChildren();
      add('p', 'The seal could not be checked right now. Try again later.', box, 'meta-line');
    }
  });
}

async function showCreated(png, method, seconds, fingerprint, jpeg) {
  clearResult();
  $('result').hidden = false;
  outputURL = URL.createObjectURL(png);
  add('h3', 'Hidden and verified');
  add('p', 'The saved PNG was read back and contains your exact message.');
  const img = add('img', '');
  img.src = outputURL;
  img.alt = 'Picture with your hidden message';
  flareAt($('result'));
  const actions = add('div', '', $('result'), 'actions');
  const link = add('a', 'Download PNG', actions, 'button');
  link.href = outputURL;
  link.download = 'pentimento.png';
  if (jpeg) {
    jpegURL = URL.createObjectURL(jpeg.blob);
    const small = add('a', `Download JPEG · ${(jpeg.blob.size / 1e6).toFixed(1)} MB`, actions, 'button');
    small.href = jpegURL;
    small.download = 'pentimento.jpg';
  }
  const again = add('button', 'Read it back', actions, 'button');
  again.type = 'button';
  again.addEventListener('click', () => { choose(png, 'pentimento.png'); tab('check'); });
  add('p', (method === 'texture-v1'
    ? 'Share it as it is. Messengers may shrink and compress it, which is fine; cropping is not.'
    : 'Send this exact file. Any app that recompresses or resizes it will erase the message.')
    + ` Made in ${seconds.toFixed(1)} s on this device.`, $('result'), 'meta-line');
  if (fingerprint) {
    // The seal fingerprint covers the note and a random salt hidden with it: it fits only this picture.
    const box = add('div', '', $('result'), 'fingerprint');
    add('span', 'Seal fingerprint', box, 'fp-label');
    add('code', fingerprint, box);
    const copy = add('button', 'Copy', box, 'button fp-copy');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(fingerprint); copy.textContent = 'Copied'; }
      catch { copy.textContent = 'Select and copy it'; }
    });
    const hint = add('p', 'Needed to seal this note or to prove later that it is yours. It fits only this picture, so nobody can guess it from the note. ', $('result'), 'meta-line');
    const prove = add('a', 'Prove →', hint);
    prove.href = `author?fp=${fingerprint}`;
  }
}

// ---- actions ----

async function act(kind) {
  if (!file || busy) return;
  const mine = ++revision;
  busy = true;
  clearResult();
  updateControls();
  const started = performance.now();
  try {
    if (kind === 'check') {
      const password = $('check-has-password').checked ? $('check-password').value || null : null;
      status(password ? 'Reading… (a password takes a moment)' : 'Reading…');
      const report = await run('inspect', {image: await readPicture(file), password});
      if (mine === revision) { showReport(report, (performance.now() - started) / 1000); status(''); }
    } else {
      const method = $('method').value, message = $('message').value;
      const password = $('create-has-password').checked ? $('create-password').value : null;
      if (password === '') throw new Error('Enter a password, or untick the password option.');
      const square = method === 'texture-v1' && size && size.width !== size.height
        ? ($('square-crop').checked ? 'crop' : 'pad') : null;
      status('Hiding your message and checking the result…');
      const made = await run('encode', {image: await readPicture(file, square), message, method, password});
      const png = await toPNG(made);
      // Read the saved file back: a browser that altered pixels while saving must not hand out a broken picture.
      const check = await run('inspect', {image: await readPicture(png), password, methods: [method]});
      if (check.status !== 'decoded' || check.matches[0].message !== message) {
        throw new Error('This browser changed the picture while saving it, so the message could not be verified. Try another browser.');
      }
      const fingerprint = check.matches[0].seal_fingerprint;
      let jpeg;
      if (method === 'texture-v1' && $('also-jpeg').checked) {
        status('Making the smaller JPEG copy and checking it…');
        jpeg = await toCheckedJPEG(made, message, password, fingerprint);
      }
      if (mine === revision) { await showCreated(png, method, (performance.now() - started) / 1000, fingerprint, jpeg); status(''); }
      if (mine === revision && jpeg === null) {
        add('p', 'No JPEG under 2 MB kept the note exactly for this picture. Share the PNG; on Bluesky, upload it as it is if it is under 2 MB.', $('result'), 'meta-line');
      }
    }
  } catch (error) {
    if (mine === revision) status(error.message, true);
  } finally {
    busy = false;
    updateControls();
  }
}

// ---- wiring ----

$('file').addEventListener('change', event => { choose(event.target.files[0]); event.target.value = ''; });
for (const type of ['dragenter', 'dragover']) $('drop').addEventListener(type, e => { e.preventDefault(); $('drop').classList.add('over'); });
for (const type of ['dragleave', 'drop']) $('drop').addEventListener(type, e => {
  e.preventDefault();
  $('drop').classList.remove('over');
  if (type === 'drop') choose(e.dataTransfer.files[0]);
});
$('tab-check').addEventListener('click', () => tab('check'));
$('tab-create').addEventListener('click', () => tab('create'));
// Deep links from the other pages: #read and #hide open that tab.
const fromHash = () => { if (location.hash === '#hide') tab('create'); else if (location.hash === '#read') tab('check'); };
window.addEventListener('hashchange', fromHash);
fromHash();
$('check').addEventListener('click', () => act('check'));
$('create').addEventListener('click', () => act('create'));
$('message').addEventListener('input', () => {
  $('bytes').textContent = `${new TextEncoder().encode($('message').value).length} bytes`;
  invalidate();
  updateControls();
});
$('method').addEventListener('change', () => { methodHelp(); invalidate(); updateControls(); });
for (const id of ['square-pad', 'square-crop', 'check-password', 'create-password']) $(id).addEventListener('input', invalidate);
for (const [box, field] of [['check-has-password', 'check-password'], ['create-has-password', 'create-password']]) {
  $(box).addEventListener('change', () => { $(field).hidden = !$(box).checked; if ($(box).checked) $(field).focus(); invalidate(); });
}
updateControls();
