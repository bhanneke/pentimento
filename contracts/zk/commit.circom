// SPDX-License-Identifier: GPL-3.0-only
// Includes circomlib (GPL-3.0); see contracts/zk/NOTICE.md.
pragma circom 2.1.9;

// Computes a seal's commitment, Poseidon(secret, fpHi, fpLo), with the same hash as the
// authorship circuit, so no separate JavaScript hash library is needed.
include "circomlib/circuits/poseidon.circom";

template Commit() {
    signal input secret;
    signal input fpHi;
    signal input fpLo;
    signal output commitment;
    component h = Poseidon(3);
    h.inputs[0] <== secret;
    h.inputs[1] <== fpHi;
    h.inputs[2] <== fpLo;
    commitment <== h.out;
}

component main = Commit();
