const $ = id => document.getElementById(id);
let selectedFile = null, previewURL = null, outputURL = null, busy = false, revision = 0, imageSquare = null;

function status(message, error = false) {
  $('status').textContent = message;
  $('status').className = error ? 'error' : '';
}

function clearResult() {
  $('result').replaceChildren();
  $('result').hidden = true;
  if (outputURL) URL.revokeObjectURL(outputURL);
  outputURL = null;
}

function invalidate() {
  ++revision;
  clearResult();
  status('');
}

function updateButtons() {
  $('check-button').disabled = !selectedFile || busy;
  $('encode-button').disabled = !selectedFile || busy || !$('message').value;
  $('image-input').disabled = busy;
  $('clear-image').disabled = busy;
  $('message').readOnly = busy;
  for (const id of ['method', 'square-pad', 'square-crop', 'encrypt-toggle', 'encode-password', 'preserve-metadata',
    'check-password-toggle', 'check-password', 'api-token']) $(id).disabled = busy;
}

function updateMessage() {
  $('byte-count').textContent = `${new TextEncoder().encode($('message').value).length} bytes`;
  invalidate();
  updateButtons();
}

function methodHelp() {
  $('method-help').textContent = $('method').value === 'texture-v1'
    ? 'Survived WhatsApp and Telegram in our tests. Exports a 2048 × 2048 square. Never crop the result: even a few pixels erase the message.'
    : 'Invisible, but only survives if the exact PNG file arrives unchanged (email attachment, AirDrop, download). Messengers, resizing or JPEG conversion erase it.';
  $('square-wrap').hidden = !($('method').value === 'texture-v1' && imageSquare === false);
}

function choose(file) {
  if (!file || busy) return;
  if (file.size > 15 * 1024 * 1024) {
    status('Choose a picture of at most 15 MiB.', true);
    return;
  }
  if (!/\.(png|jpe?g|webp|bmp)$/i.test(file.name)
      && !['image/png', 'image/jpeg', 'image/webp', 'image/bmp'].includes(file.type)) {
    status('Choose a PNG, JPEG, WebP or BMP image. HEIC is not supported yet.', true);
    return;
  }
  selectedFile = file;
  imageSquare = null;
  methodHelp();
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = URL.createObjectURL(file);
  $('preview').src = previewURL;
  $('preview').hidden = false;
  $('empty-preview').hidden = true;
  $('image-info').textContent = `${file.name} · ${(file.size / 1024).toFixed(0)} KiB`;
  $('clear-image').hidden = false;
  invalidate();
  updateButtons();
}

function tab(name) {
  for (const value of ['check', 'create']) {
    $(`${value}-tab`).setAttribute('aria-selected', String(value === name));
    $(`${value}-tab`).tabIndex = value === name ? 0 : -1;
    $(`${value}-panel`).hidden = value !== name;
  }
  invalidate();
}

window.addEventListener('pagehide', () => {
  ++revision;
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = null;
  clearResult();
});
window.addEventListener('pageshow', event => {
  if (event.persisted && selectedFile) {
    previewURL = URL.createObjectURL(selectedFile);
    $('preview').src = previewURL;
  }
});

$('image-input').addEventListener('change', event => {
  choose(event.target.files[0]);
  event.target.value = '';
});
for (const type of ['dragenter', 'dragover']) $('dropzone').addEventListener(type, event => {
  event.preventDefault();
  if (!busy) $('dropzone').classList.add('dragover');
});
for (const type of ['dragleave', 'drop']) $('dropzone').addEventListener(type, event => {
  event.preventDefault();
  $('dropzone').classList.remove('dragover');
  if (type === 'drop') choose(event.dataTransfer.files[0]);
});
$('clear-image').addEventListener('click', () => {
  if (busy) return;
  selectedFile = null;
  imageSquare = null;
  methodHelp();
  $('image-input').value = '';
  $('preview').hidden = true;
  $('preview').removeAttribute('src');
  $('empty-preview').hidden = false;
  $('clear-image').hidden = true;
  $('image-info').textContent = 'Choose a whole image to check or add a message.';
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = null;
  invalidate();
  updateButtons();
});
for (const name of ['check', 'create']) {
  $(`${name}-tab`).addEventListener('click', () => tab(name));
  $(`${name}-tab`).addEventListener('keydown', event => {
    if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      const next = name === 'check' ? 'create' : 'check';
      tab(next);
      $(`${next}-tab`).focus();
    }
  });
}
$('create-tab').tabIndex = -1;
$('check-password-toggle').addEventListener('change', event => {
  $('check-password-wrap').hidden = !event.target.checked;
  if (!event.target.checked) $('check-password').value = '';
  invalidate();
});
$('encrypt-toggle').addEventListener('change', event => {
  $('encode-password-wrap').hidden = !event.target.checked;
  $('public-help').textContent = event.target.checked
    ? 'Only someone with the password can read this message.'
    : 'Public by default: anyone with the decoder can recover the message.';
  if (!event.target.checked) $('encode-password').value = '';
  invalidate();
});
$('message').addEventListener('input', updateMessage);
$('method').addEventListener('change', () => { methodHelp(); invalidate(); });
$('preview').addEventListener('load', () => {
  const image = $('preview');
  imageSquare = image.naturalWidth === image.naturalHeight;
  methodHelp();
});
for (const id of ['square-pad', 'square-crop']) $(id).addEventListener('change', invalidate);
$('preserve-metadata').addEventListener('change', invalidate);
for (const id of ['encode-password', 'check-password', 'api-token']) $(id).addEventListener('input', invalidate);

function headers() {
  const token = $('api-token').value;
  return token ? {Authorization: `Bearer ${token}`} : {};
}
async function request(path, body) {
  const response = await fetch(path, {method: 'POST', body, headers: headers()});
  if (!response.ok) {
    let message = 'The request failed.';
    try {
      const error = await response.json();
      message = typeof error.detail === 'string' ? error.detail : JSON.stringify(error.detail);
    } catch {}
    throw new Error(message);
  }
  return response;
}
function add(tag, text, parent = $('result')) {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}
function showReport(report) {
  clearResult();
  $('result').hidden = false;
  const titles = {
    decoded: 'Message recovered', password_required: 'A password is needed',
    invalid_password_or_authentication: 'Password or authentication check failed',
    made_with_newer_version: 'Made with a newer version',
    no_supported_message_recovered: 'No supported message recovered'
  };
  add('h4', titles[report.status] || report.status);
  for (const match of report.matches) {
    if (match.status === 'made_with_newer_version') { add('p', match.hint); continue; }
    add('p', `${match.method} · ${match.encrypted ? 'password-protected' : 'public encoding'}`);
    if (match.status === 'decoded') {
      const hidden = match.hidden_characters || [];
      if (hidden.length) {
        const warning = add('p', 'Warning: this message contains characters that are invisible or change text direction, '
          + 'so it may read differently to you than to software or an AI: '
          + hidden.map(c => `${c.codepoint} ${c.name} ×${c.count}`).join(', ') + '.');
        warning.className = 'warning';
      }
      add('pre', match.message);
      if (hidden.length) {
        add('p', 'The same message with those characters made visible:');
        const flagged = new Set(hidden.map(c => c.codepoint));
        add('pre', Array.from(match.message, ch => {
          const code = 'U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
          return flagged.has(code) ? `⟨${code}⟩` : ch;
        }).join(''));
      }
    }
    else if (match.status === 'password_required') add('p', 'A valid encrypted payload was found. Enter its password and check again.');
  }
  const list = add('ul', '');
  for (const attempt of report.attempts) add('li', `${attempt.method}: ${attempt.status.replaceAll('_', ' ')}`, list);
  if (report.status === 'no_supported_message_recovered') add('p', report.scope);
}
function showCreated(blob, metadataKept) {
  clearResult();
  outputURL = URL.createObjectURL(blob);
  $('result').hidden = false;
  add('h4', 'Created and verified');
  add('p', 'This PNG was decoded successfully and contains your exact message. Save it to keep the story.');
  const image = add('img', '');
  image.src = outputURL;
  image.alt = 'Verified watermarked picture';
  image.className = 'output-preview';
  add('p', metadataKept
    ? 'Supported camera and date metadata was kept. Location is excluded.'
    : 'No original metadata was included.');
  const actions = add('div', '');
  actions.className = 'result-actions';
  const link = add('a', 'Download watermarked picture', actions);
  link.href = outputURL;
  link.download = 'watermarked.png';
  link.className = 'download';
  const check = add('button', 'Check this picture', actions);
  check.type = 'button';
  check.className = 'secondary';
  check.addEventListener('click', () => {
    const file = new File([blob], 'watermarked.png', {type: 'image/png'});
    choose(file);
    $('check-password-toggle').checked = false;
    $('check-password').value = '';
    $('check-password-wrap').hidden = true;
    tab('check');
    status('The saved picture is selected. Check all formats to recover its message.');
  });
}
async function run(action) {
  if (busy || !selectedFile) return;
  busy = true;
  const requestRevision = ++revision;
  clearResult();
  updateButtons();
  status(action === 'check' ? 'Checking all supported formats…' : 'Encoding, then checking the exact message…');
  try {
    const body = new FormData();
    body.append('image', selectedFile);
    if (action === 'check') {
      if ($('check-password-toggle').checked) {
        if (!$('check-password').value) throw new Error('Enter the message password, or turn the password option off.');
        body.append('password', $('check-password').value);
      }
      const report = await (await request('/v1/check', body)).json();
      if (requestRevision !== revision) return;
      showReport(report);
      status('Check complete.');
    } else {
      // Multipart text fields normalize line endings; a UTF-8 file preserves the editor's bytes.
      body.append('message_utf8', new Blob([$('message').value], {type: 'text/plain;charset=utf-8'}), 'message.txt');
      body.append('method', $('method').value);
      if ($('method').value === 'texture-v1') body.append('square', $('square-crop').checked ? 'crop' : 'pad');
      body.append('preserve_metadata', String($('preserve-metadata').checked));
      if ($('encrypt-toggle').checked) {
        if (!$('encode-password').value) throw new Error('Enter a password, or choose public encoding.');
        body.append('password', $('encode-password').value);
      }
      const response = await request('/v1/encode', body);
      const blob = await response.blob();
      if (requestRevision !== revision) return;
      if (response.headers.get('X-Watermark-Verified') !== 'true') throw new Error('The server did not confirm exact recovery. No download was offered.');
      showCreated(blob, response.headers.get('X-Watermark-Metadata') === 'camera_and_date');
      status('Your picture is ready.');
    }
  } catch (error) {
    if (requestRevision === revision) status(error.message, true);
  } finally {
    busy = false;
    updateButtons();
  }
}
$('check-button').addEventListener('click', () => run('check'));
$('encode-button').addEventListener('click', () => run('encode'));
$('curl-example').textContent = `curl -F "image=@picture.png" \\\n  ${location.origin}/v1/check`;
updateButtons();
