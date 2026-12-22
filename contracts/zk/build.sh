#!/bin/sh
# Rebuild the authorship circuit and its PLONK keys, as used by demo/zk.
# Needs circom 2.2.3 (built from github.com/iden3/circom, tag v2.2.3) and `npm ci --ignore-scripts` here.
set -eu
cd "$(dirname "$0")"
mkdir -p build
if [ ! -f build/pot10.ptau ]; then
  curl -sSL -o build/pot10.ptau https://circom.info/powersOfTau28_hez_final_10.ptau
fi
# Hermez ceremony file; checksum published in the snarkjs README.
python3 - <<'PY'
import hashlib, sys
h = hashlib.blake2b(open('build/pot10.ptau', 'rb').read(), digest_size=64).hexdigest()
ok = h == '6cfeb8cda92453099d20120bdd0e8a5c4e7706c2da9a8f09ccc157ed2464d921fd0437fb70db42104769efd7d6f3c1f964bcf448c455eab6f6c7d863e88a5849'
sys.exit(0 if ok else 'powers-of-tau checksum mismatch')
PY
for c in authorship commit; do circom "$c.circom" --r1cs --wasm --sym -l node_modules -o build; done
npx snarkjs plonk setup build/authorship.r1cs build/pot10.ptau build/authorship.zkey
npx snarkjs zkey export verificationkey build/authorship.zkey build/verification_key.json
