// SPDX-License-Identifier: GPL-3.0-only
// Includes circomlib (GPL-3.0); see contracts/zk/NOTICE.md.
pragma circom 2.1.9;

// Pentimento authorship: prove you hold the secret behind a seal's commitment, without revealing it.
//
//   commitment = Poseidon(secret, fpHi, fpLo)
//
// fpHi and fpLo are the upper and lower 128 bits of the note's SHA-256 fingerprint (a field element
// holds only 254 bits). Binding the fingerprint into the commitment means one secret can serve all of
// an author's notes, yet each seal's commitment looks unrelated to the others.
//
// claim is a public field element derived from the statement the author endorses, for example
// "Author: Björn Hanneke, 7 Dec 2026". It is constrained below so a proof cannot be reused for a
// different statement.
include "circomlib/circuits/poseidon.circom";

template Authorship() {
    signal input secret;      // private: never leaves the author's device
    signal input fpHi;        // public
    signal input fpLo;        // public
    signal input commitment;  // public: stored in the seal
    signal input claim;       // public: the endorsed statement, hashed

    component h = Poseidon(3);
    h.inputs[0] <== secret;
    h.inputs[1] <== fpHi;
    h.inputs[2] <== fpLo;
    commitment === h.out;

    // A zero secret would be guessable; require a non-zero one.
    signal inv;
    inv <-- secret != 0 ? 1 / secret : 0;
    inv * secret === 1;

    // Tie the claim into the constraint system so it cannot be swapped.
    signal claimSquared;
    claimSquared <== claim * claim;
}

component main {public [fpHi, fpLo, commitment, claim]} = Authorship();
