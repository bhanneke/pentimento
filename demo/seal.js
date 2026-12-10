// Optional seal check. Only when the visitor asks, the note's fingerprint (its SHA-256, never the
// note itself) goes to the public Base Sepolia test-network node, which says whether and when it was sealed.
// Seal v2 records an optional authorship commitment (see author.html); seal v1 recorded the payer's address.
const LIVE = {
  rpc: 'https://sepolia.base.org',
  v2: '0xCE094C01A6e29b5Fd9fa7C9445A179E45DDD9bA3', // PentimentoSealV2 with the ZK authorship verifier
  v1: '0x5d2E438932F745D625F14b1842AC2cDeED59584F',
  explorer: 'https://sepolia.basescan.org',
};

// Local testing only: on localhost, ?rpc= and ?seal= point the page at a local test chain.
function config() {
  const local = ['localhost', '127.0.0.1'].includes(globalThis.location?.hostname);
  const q = local ? new URLSearchParams(location.search) : null;
  return {...LIVE, rpc: q?.get('rpc') || LIVE.rpc, v2: q?.get('seal') || LIVE.v2, v1: q?.get('seal') ? null : LIVE.v1};
}
export const SEAL = config();
// The authorship page (author.html) links in only once it is published.
export const AUTHOR_PAGE = true;
const SEAL_OF = '0x3038bfa5'; // sealOf(bytes32), the same selector in v1 and v2

export function sealCall(fingerprint) {
  const fp = String(fingerprint).toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(fp)) throw new Error('A fingerprint is 64 hexadecimal characters.');
  return SEAL_OF + fp;
}

const word = (hex, i) => hex.slice(2 + 64 * i, 2 + 64 * (i + 1));
const isZero = w => /^0+$/.test(w);

/** v1 answers (at, author); v2 answers (at, commitment, author). */
export function parseSeal(result, version = 1) {
  const words = version === 2 ? 3 : 2;
  if (typeof result !== 'string' || !new RegExp(`^0x[0-9a-f]{${64 * words}}$`, 'i').test(result)) {
    throw new Error('Unexpected answer from the network.');
  }
  const at = Number(BigInt('0x' + word(result, 0)));
  if (!at) return {sealed: false};
  const seal = {sealed: true, at, version};
  const authorWord = word(result, words - 1);
  if (!isZero(authorWord)) seal.author = '0x' + authorWord.slice(24).toLowerCase();
  if (version === 2 && !isZero(word(result, 1))) seal.commitment = '0x' + word(result, 1).toLowerCase();
  return seal;
}

async function call(to, data, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetchImpl(SEAL.rpc, {
      method: 'POST', headers: {'Content-Type': 'application/json'}, signal: controller.signal,
      referrerPolicy: 'no-referrer', credentials: 'omit',
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{to, data}, 'latest']}),
    });
    if (!response.ok) throw new Error(`Network answered ${response.status}.`);
    const body = await response.json();
    if (body.error) throw new Error('Network error.');
    return body.result;
  } finally {
    clearTimeout(timer);
  }
}

/** Look the fingerprint up in seal v2, then in the older v1 contract. */
export async function lookupSeal(fingerprint, fetchImpl = fetch) {
  const data = sealCall(fingerprint);
  if (SEAL.v2) {
    const seal = parseSeal(await call(SEAL.v2, data, fetchImpl), 2);
    if (seal.sealed) return {...seal, contract: SEAL.v2};
  }
  if (SEAL.v1) {
    const seal = parseSeal(await call(SEAL.v1, data, fetchImpl), 1);
    if (seal.sealed) return {...seal, contract: SEAL.v1};
  }
  return {sealed: false};
}
