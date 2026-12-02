// Systematic RS(255, 207) over GF(256), matching pentimento/reed_solomon.py:
// primitive polynomial 0x11d, generator alpha = 2, consecutive roots alpha^0..47.

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 256) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const div = (a, b) => {
  if (!b) throw new Error('GF division by zero');
  return a ? EXP[(LOG[a] - LOG[b] + 255) % 255] : 0;
};

function polyEval(poly, a) {
  let value = 0;
  for (const c of poly) value = mul(value, a) ^ c;
  return value;
}

const generators = new Map();
function generator(nsym) {
  if (!generators.has(nsym)) {
    let g = [1];
    for (let i = 0; i < nsym; i++) {
      const out = new Array(g.length + 1).fill(0);
      g.forEach((c, j) => { out[j] ^= c; out[j + 1] ^= mul(c, EXP[i]); });
      g = out;
    }
    generators.set(nsym, g);
  }
  return generators.get(nsym);
}

export function encode(data, nsym = 48) {
  if (!data.length || data.length + nsym > 255) throw new Error('Invalid RS block length');
  const g = generator(nsym);
  const work = new Uint8Array(data.length + nsym);
  work.set(data);
  for (let i = 0; i < data.length; i++) {
    const coefficient = work[i];
    if (coefficient) for (let j = 1; j < g.length; j++) work[i + j] ^= mul(g[j], coefficient);
  }
  work.set(data);
  return work;
}

function syndromes(codeword, nsym) {
  const out = new Array(nsym);
  for (let i = 0; i < nsym; i++) out[i] = polyEval(codeword, EXP[i]);
  return out;
}

function solve(matrix, values) {
  const n = values.length;
  const rows = matrix.map((row, i) => [...row, values[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    while (pivot < n && !rows[pivot][col]) pivot++;
    if (pivot === n) throw new Error('Singular error system');
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const scale = rows[col][col];
    rows[col] = rows[col].map(v => div(v, scale));
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = rows[row][col];
      if (factor) rows[row] = rows[row].map((a, k) => a ^ mul(factor, rows[col][k]));
    }
  }
  return rows.map(row => row[n]);
}

// Returns [data, correctedCount] or throws when the block cannot be corrected.
export function decode(codeword, nsym = 48) {
  if (codeword.length > 255 || codeword.length <= nsym) throw new Error('Invalid RS block length');
  const syn = syndromes(codeword, nsym);
  if (!syn.some(Boolean)) return [codeword.slice(0, -nsym), 0];
  // Berlekamp–Massey with ascending coefficients, as in the Python reference.
  let locator = new Array(nsym + 1).fill(0), previous = new Array(nsym + 1).fill(0);
  locator[0] = previous[0] = 1;
  let degree = 0, shift = 1, oldDiscrepancy = 1;
  for (let n = 0; n < nsym; n++) {
    let discrepancy = syn[n];
    for (let i = 1; i <= degree; i++) discrepancy ^= mul(locator[i], syn[n - i]);
    if (!discrepancy) { shift++; continue; }
    const saved = locator.slice();
    const factor = div(discrepancy, oldDiscrepancy);
    for (let j = 0; j < nsym + 1 - shift; j++) locator[j + shift] ^= mul(factor, previous[j]);
    if (2 * degree <= n) {
      degree = n + 1 - degree;
      previous = saved; oldDiscrepancy = discrepancy; shift = 1;
    } else shift++;
  }
  if (degree === 0 || 2 * degree > nsym) throw new Error('RS correction capacity exceeded');
  const reversed = locator.slice(0, degree + 1).reverse();
  const locations = [], xs = [];
  for (let pos = 0; pos < codeword.length; pos++) {
    const exponent = codeword.length - 1 - pos;
    if (polyEval(reversed, EXP[(255 - (exponent % 255)) % 255]) === 0) {
      locations.push(pos);
      xs.push(EXP[exponent % 255]);
    }
  }
  if (locations.length !== degree) throw new Error('Cannot locate all RS errors');
  const matrix = [];
  for (let row = 0; row < degree; row++) matrix.push(xs.map(a => (row === 0 ? 1 : EXP[(LOG[a] * row) % 255])));
  const magnitudes = solve(matrix, syn.slice(0, degree));
  const corrected = Uint8Array.from(codeword);
  locations.forEach((pos, i) => { corrected[pos] ^= magnitudes[i]; });
  if (syndromes(corrected, nsym).some(Boolean)) throw new Error('RS syndrome check failed');
  return [corrected.slice(0, -nsym), locations.length];
}
