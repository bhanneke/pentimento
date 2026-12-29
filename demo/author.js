// Authorship page: a secret on this device, a lock code for a note, and zero-knowledge proofs that the
// holder of a seal's secret endorses a statement. The secret is never stored and never sent anywhere.
import {startDust} from './dust.js';
import {SEAL, lookupSeal} from './seal.js';

const $ = id => document.getElementById(id);
const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
try { startDust($('dust')); } catch { /* decoration only */ }

let secret = null; // BigInt, in memory only
let snark = null;

// snarkjs (UMD) is loaded only when a lock code or proof is needed.
function snarkjs() {
  snark ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'zk/snarkjs.min.js';
    s.onload = () => resolve(window.snarkjs);
    s.onerror = () => reject(new Error('The proof library could not be loaded.'));
    document.head.append(s);
  });
  return snark;
}

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
const word = n => '0x' + n.toString(16).padStart(64, '0');

function setStatus(id, text, kind = '') {
  const el = $(id);
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

export function normalizeFingerprint(value) {
  const fp = String(value).trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(fp)) throw new Error('A seal fingerprint is 64 hexadecimal characters, as Pentimento shows it when you hide or read the picture.');
  return fp;
}

function split(fp) {
  return {fpHi: BigInt('0x' + fp.slice(0, 32)), fpLo: BigInt('0x' + fp.slice(32))};
}

export async function claimOf(statement) {
  return BigInt('0x' + await sha256(statement)) >> 8n;
}

function newSecret() {
  let s = 0n;
  while (s === 0n || s >= FIELD) s = BigInt('0x' + hex(crypto.getRandomValues(new Uint8Array(31))));
  return s;
}

const SECRET_PREFIX = 'pentimento-author-secret:v1:';
function parseSecret(text) {
  const m = String(text).trim().match(/^pentimento-author-secret:v1:([0-9a-f]{62})$/);
  if (!m) throw new Error('This is not a Pentimento author secret file.');
  const s = BigInt('0x' + m[1]);
  if (s === 0n || s >= FIELD) throw new Error('This secret is not valid.');
  return s;
}

function showSecret() {
  const ready = secret !== null;
  $('secret-state').textContent = ready ? 'A secret is loaded in this page (not stored anywhere).' : 'No secret loaded.';
  $('secret-state').className = 'status' + (ready ? ' ok' : '');
  $('secret-download').hidden = !ready;
  for (const id of ['make-lock', 'make-proof']) $(id).disabled = !ready;
}

function download(name, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], {type}));
  const a = Object.assign(document.createElement('a'), {href: url, download: name});
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function readFile(input) {
  const file = input.files?.[0];
  if (!file || file.size > 64 * 1024) throw new Error('Choose the file again (it must be small).');
  return file.text();
}

async function commitmentOf(fp) {
  const s = await snarkjs();
  const w = {type: 'mem'};
  await s.wtns.calculate({secret, ...split(fp)}, 'zk/commit.wasm', w);
  return BigInt((await s.wtns.exportJson(w))[1]);
}

function fingerprintFromInput(fpId) {
  return normalizeFingerprint($(fpId).value);
}

// 1. Secret
$('secret-new').addEventListener('click', () => {
  secret = newSecret();
  showSecret();
  download('pentimento-author-secret.txt', SECRET_PREFIX + secret.toString(16).padStart(62, '0') + '\n');
});
$('secret-download').addEventListener('click', () =>
  download('pentimento-author-secret.txt', SECRET_PREFIX + secret.toString(16).padStart(62, '0') + '\n'));
$('secret-file').addEventListener('change', async e => {
  try { secret = parseSecret(await readFile(e.target)); showSecret(); }
  catch (err) { setStatus('secret-state', err.message, 'bad'); }
  e.target.value = '';
});

// 2. Lock code for a note
$('make-lock').addEventListener('click', async () => {
  try {
    setStatus('lock-out', 'Computing…');
    const fp = fingerprintFromInput('lock-fp');
    const c = await commitmentOf(fp);
    $('lock-result').hidden = false;
    $('lock-fp-out').textContent = '0x' + fp;
    $('lock-code').textContent = word(c);
    setStatus('lock-out', 'Give this lock code when sealing the note. It reveals nothing about you or your secret.', 'ok');
  } catch (err) { setStatus('lock-out', err.message, 'bad'); }
});

// 3. Prove authorship
$('make-proof').addEventListener('click', async () => {
  try {
    const fp = normalizeFingerprint($('proof-fp').value);
    const statement = $('proof-statement').value.trim();
    if (!statement) throw new Error('Write the statement you want to endorse.');
    setStatus('proof-out', 'Checking the seal…');
    const found = await lookupSeal(fp);
    if (!found.sealed) throw new Error('This note is not sealed.');
    const seal = lockedSeal(found);
    if (!seal) throw new Error('This seal has no author lock, so authorship cannot be proved.');
    const commitment = await commitmentOf(fp);
    if (word(commitment) !== seal.commitment) throw new Error('Your secret does not open this seal’s lock.');
    setStatus('proof-out', 'Creating the proof on this device…');
    const s = await snarkjs();
    const t = performance.now();
    const {proof, publicSignals} = await s.plonk.fullProve(
      {secret, ...split(fp), commitment, claim: await claimOf(statement)}, 'zk/authorship.wasm', 'zk/authorship.zkey');
    const calldata = JSON.parse('[' + (await s.plonk.exportSolidityCallData(proof, publicSignals)).replace(/\]\s*\[/, '],[') + ']')[0];
    const file = {type: 'pentimento-authorship-proof', version: 1, fingerprint: '0x' + fp, statement,
      contract: seal.contract, proof, publicSignals, calldata};
    download('pentimento-authorship-proof.json', JSON.stringify(file, null, 1), 'application/json');
    setStatus('proof-out', `Proof created in ${((performance.now() - t) / 1000).toFixed(1)} s and downloaded. Share it with anyone; it does not reveal your secret.`, 'ok');
  } catch (err) { setStatus('proof-out', err.message, 'bad'); }
});

// The seal that carries an author lock: the earliest one, or a later one in the newer contract.
function lockedSeal(found) {
  return found.commitment ? found : found.later?.commitment ? found.later : null;
}

// 4. Check a proof
export async function checkProof(file) {
  if (file?.type !== 'pentimento-authorship-proof' || file.version !== 1) throw new Error('This is not a Pentimento authorship proof.');
  const fp = normalizeFingerprint(file.fingerprint);
  if (typeof file.statement !== 'string' || !file.statement) throw new Error('The proof has no statement.');
  const found = await lookupSeal(fp);
  const seal = lockedSeal(found);
  if (!seal) return {ok: false, reason: 'This note has no sealed author lock.'};
  const expected = [split(fp).fpHi, split(fp).fpLo, BigInt(seal.commitment), await claimOf(file.statement)].map(String);
  if (!Array.isArray(file.publicSignals) || file.publicSignals.length !== 4 || file.publicSignals.some((v, i) => v !== expected[i])) {
    return {ok: false, reason: 'The proof does not belong to this sealed note and statement.'};
  }
  const s = await snarkjs();
  const vkey = await (await fetch('zk/verification_key.json')).json();
  return (await s.plonk.verify(vkey, expected, file.proof))
    ? {ok: true, seal, earlier: seal === found ? null : found} : {ok: false, reason: 'The proof is not valid.'};
}

$('check-file').addEventListener('change', async e => {
  const out = $('check-out');
  out.replaceChildren();
  try {
    setStatus('check-state', 'Checking on this device…');
    const file = JSON.parse(await readFile(e.target));
    const result = await checkProof(file);
    if (result.ok) {
      const when = new Date(result.seal.at * 1000).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
      const badge = Object.assign(document.createElement('div'), {className: 'seal-badge'});
      badge.append(Object.assign(document.createElement('strong'),
        {textContent: result.earlier ? '✓ Proof valid, for the later seal only' : '✓ Authorship proved'}));
      badge.append(Object.assign(document.createElement('span'), {textContent: ` “${file.statement}”`}));
      out.append(badge);
      setStatus('check-state', `The holder of the secret behind this seal (sealed ${when}) endorses this statement. The proof shows who holds the secret agrees, not that the statement is true.`
        + (result.earlier ? ` Careful: this note was already sealed on ${new Date(result.earlier.at * 1000).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})}, before this lock existed. The proof does not show authorship of that earlier seal.` : ''), result.earlier ? 'bad' : 'ok');
    } else setStatus('check-state', result.reason, 'bad');
  } catch (err) { setStatus('check-state', err.message === 'Unexpected end of JSON input' ? 'This file is not a proof.' : err.message, 'bad'); }
  e.target.value = '';
});

// Deep links: author?fp=…#check or #prove
const params = new URLSearchParams(location.search);
if (params.get('fp')) { $('proof-fp').value = params.get('fp'); $('lock-fp').value = params.get('fp'); }
const today = new Date().toLocaleDateString('en-GB', {day: 'numeric', month: 'long', year: 'numeric'});
$('proof-statement').value = `Author: your name, ${today}`;
showSecret();
