# Format specification, v0.1

The carriers and encryption are separate layers. All numbers below are format constants, not secrets. The Python implementation is the reference for rounding and image resampling.

## OWM1 envelope

1. Encode the exact string as UTF-8 without Unicode normalization, whitespace stripping or newline substitution. Reject more than 65,535 bytes.
2. Compress with zlib level 9.
3. Version 2 (written by default): prepend a fresh 16-byte random seal salt to the compressed bytes before the next step; the seal fingerprint is SHA-256(`pentimento/seal/v2` + byte `00` + salt + UTF-8 message). Version 1 has no salt; its seal fingerprint is SHA-256(UTF-8 message). Public mode: body = (salt +) compressed bytes. Encrypted mode: body = 16-byte random salt + 12-byte random nonce + AES-256-GCM ciphertext (including its 16-byte authentication tag). Derive the 32-byte key with scrypt over UTF-8 password bytes, `N=32768`, `r=8`, `p=1`. A password has 1–1,024 UTF-8 bytes; the codec does not normalize it. AAD is `OWM1` + bytes `vv 01` (vv = version) + uncompressed length as unsigned big-endian uint32. Salt and nonce are fresh for every encoding.
4. Prepend the 46-byte big-endian header `>4sBBII32s`: magic `OWM1`, version `2` (or `1` for older pictures), flags (`0` public / `1` encrypted), uncompressed length, body length, SHA-256 of body.
5. Zero-pad to 828 bytes. Split into four 207-byte blocks; encode each as RS(255,207) using GF(256), primitive polynomial `0x11d`, generator 2 and roots alpha^0…alpha^47. Interleave the four codewords by byte column, making 1,020 bytes.

**Later versions** keep steps 4 and 5 for the first five header bytes (magic and version), the block layout and the carriers. A reader that finds an intact packet with a higher version than it knows reports `made_with_newer_version` with the version number and reads nothing else.

Decode reverses this process, verifies reserved zero padding and body hash, authenticates encrypted content when a password is available, then performs bounded zlib decompression and strict UTF-8 decoding. The public hash detects accidental changes, not malicious authorship or forgery. See `envelope.py` and `reed_solomon.py` for executable details.

## PNG low-bit carrier (`png-lsb-v1`)

Normalize the image as described in the README. In row-major RGB channel order, replace the low bit of the first 8,160 channels with the packet bits, most-significant bit first within each byte. Save RGB PNG. At least 2,720 pixels are required. The decoder tries four quarter-turns, with and without horizontal mirroring, and accepts only a verified envelope.

## DCT texture carrier (`texture-v1`)

Resize square input to 2048 × 2048 using Pillow LANCZOS. Divide into a 256 × 256 grid of non-overlapping 8 × 8 blocks. Form luminance `0.299R + 0.587G + 0.114B`.

Enumerate grid positions row-major with x,y from 2 through 253 inclusive. Shuffle by descending Fisher–Yates, using xorshift32 seed `0x41575432`: XOR left 13, right 17, left 5, masking to 32 bits; `j = state % (i+1)`. Select the first 40,800 positions. Repeat the packet's 8,160 bits five times in that order.

For each selected block, compute `d = sum(luminance * K)`, where:

```text
K[y,x] = (cos(pi*(2*x+1)/16) - cos(pi*(2*y+1)/16)) / (4*sqrt(2))
target = (2 * floor((d/40 - bit)/2 + 0.5) + bit) * 40
delta[y,x] = ((target-d)/2) * K[y,x]
```

Add the same delta to all three channels. Round with `floor(value+0.5)`, clamp to [0,255], and save RGB PNG. After encoding, decode the saved bytes and compare the complete message before returning them.

On reading, resize to 2048, obtain each `d`, and sum `cos(pi*d/(40*gain))` over the five copies. Negative sums decode as 1. Try gains `1, .95, .9, .85, .8, 1.05, 1.1` and eight orientation hypotheses. Accept only a valid envelope. There is no crop registration, arbitrary-angle rotation recovery, or geometric perspective correction in this carrier.

## Legacy formats

Both legacy formats use a 414-byte padded AWK1 packet and two interleaved RS(255,207) blocks (510 bytes). Its 41-byte header is `>4sBHH32s`: `AWK1`, flags 0, compressed length, uncompressed length, SHA-256 of uncompressed bytes. zlib data must fit 373 bytes. They are public and unencrypted.

- `awt2`: the same texture placement seed, kernel and quantization as above, but 4,080 bits with seven repetitions (28,560 blocks). See `legacy_texture.py`.
- `awk1-constellation`: 1,020 data lights carry four bits each through positional offsets within a jittered 32 × 32 grid. Four pilot lights plus four corner anchors register orientation/geometry. Fixed seeds and Gray-coded offsets are defined in `legacy_constellation.py`; recovery validates the AWK1 packet hash. This conspicuous original format is included for compatibility, not as the current subtle encoding choice.

The format registry is finite. Methods such as arbitrary QR marks, PNG metadata comments, generic third-party LSB algorithms, or unknown steganographic protocols are not implicitly supported.
