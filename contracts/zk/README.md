# Authorship circuit

This folder holds the source of the compiled files in `demo/zk`. The GPL-3.0 (`LICENSE-GPL-3.0`) applies to it and to `demo/zk`, because the circuits include the Poseidon hash from circomlib. The rest of the repository is under the MIT licence.

- `authorship.circom`: proves that someone holds the secret behind a seal and endorses a statement.
- `commit.circom`: computes the lock code for a seal.
- `build.sh`: builds both circuits and the proving and verification keys.

To rebuild, install circom 2.2.3 from https://github.com/iden3/circom (tag `v2.2.3`), then run:

```
npm ci --ignore-scripts
./build.sh
```

The script downloads the public powers-of-tau file and compares it with the checksum in the snarkjs README. The keys come out identical to those in `demo/zk`. The two `.wasm` files differ in a few bytes that hold line numbers: the source gained two lines of licence comments after that build.

No human auditor has reviewed the circuit yet. The demo uses it on a test network.
