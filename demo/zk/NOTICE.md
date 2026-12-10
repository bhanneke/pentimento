# Licence of this folder: GPL-3.0

These files are licensed under the GNU General Public License v3.0 (`LICENSE-GPL-3.0`), not under
Pentimento's MIT licence. Sources:

- `snarkjs.min.js`: snarkjs 0.7.6, © 0KIMS association. Source: https://github.com/iden3/snarkjs/tree/v0.7.6
- `authorship.wasm`, `commit.wasm`: compiled from `contracts/zk/*.circom` (GPL-3.0), which include the
  Poseidon hash from circomlib 2.0.5 (© 0KIMS association, https://github.com/iden3/circomlib/tree/v2.0.5).
- `authorship.zkey`, `verification_key.json`: generated with snarkjs from that circuit and the public
  Hermez powers-of-tau ceremony; reproducible with `contracts/zk/build.sh`.

The page that loads them (`author.html`, `author.js`) is Pentimento's own code under the MIT licence.
