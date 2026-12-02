#!/usr/bin/env python3
"""AWT2: read an exact payload from a subtle texture watermark.

Requires only the received image, this file, reed_solomon.py, Pillow and NumPy.
No source art, expected answer, manifest, model, key, or network is consulted.
"""
import argparse
import hashlib
import json
import struct
import zlib
from pathlib import Path
import numpy as np
from PIL import Image, ImageOps
from . import reed_solomon as rs

SIZE, BLOCK, GRID = 2048, 8, 256
REPEATS, STREAM_BITS, STEP = 7, 4080, 40
SEED = 0x41575432
HEADER = struct.Struct('>4sBHH32s')


def pack(payload):
    if len(payload) > 65535:
        raise ValueError('Uncompressed payload exceeds format limit')
    compressed = zlib.compress(payload, 9)
    if len(compressed) > 373:
        raise ValueError('Compressed payload exceeds 373-byte capacity')
    header = HEADER.pack(b'AWK1', 0, len(compressed), len(payload), hashlib.sha256(payload).digest())
    data = (header + compressed).ljust(414, b'\0')
    a, b = rs.encode(data[:207]), rs.encode(data[207:])
    return bytes(v for pair in zip(a, b) for v in pair)


def unpack(stream):
    if len(stream) != 510:
        raise ValueError('Incorrect stream length')
    a, ca = rs.decode(stream[0::2])
    b, cb = rs.decode(stream[1::2])
    data = a + b
    magic, flags, length, raw_length, digest = HEADER.unpack(data[:HEADER.size])
    if magic != b'AWK1' or flags or length > 373 or any(data[HEADER.size + length:]):
        raise ValueError('Invalid frame or padding')
    inflater = zlib.decompressobj()
    payload = inflater.decompress(data[HEADER.size:HEADER.size + length], raw_length + 1)
    if (not inflater.eof or inflater.unused_data or inflater.unconsumed_tail
            or len(payload) != raw_length or hashlib.sha256(payload).digest() != digest):
        raise ValueError('Exact-message integrity check failed')
    return payload, [ca, cb]


def positions():
    indices = [y * GRID + x for y in range(2, GRID - 2) for x in range(2, GRID - 2)]
    state = SEED
    for i in range(len(indices) - 1, 0, -1):
        state ^= (state << 13) & 0xffffffff
        state ^= state >> 17
        state ^= (state << 5) & 0xffffffff
        state &= 0xffffffff
        j = state % (i + 1)
        indices[i], indices[j] = indices[j], indices[i]
    return np.divmod(np.array(indices[:STREAM_BITS * REPEATS]), GRID)


YS, XS = positions()
_t = np.arange(BLOCK)
KERNEL = (np.cos(np.pi * (2 * _t[None, :] + 1) / 16)
          - np.cos(np.pi * (2 * _t[:, None] + 1) / 16)) / (4 * np.sqrt(2))


def scores(image):
    if image.mode in ('RGBA', 'LA') or 'transparency' in image.info:
        base = Image.new('RGBA', image.size, 'white')
        base.alpha_composite(image.convert('RGBA'))
        image = base
    image = image.convert('RGB').resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    gray = np.asarray(image, dtype=float) @ np.array([.299, .587, .114])
    blocks = gray.reshape(GRID, BLOCK, GRID, BLOCK).transpose(0, 2, 1, 3)[YS, XS]
    return np.sum(blocks * KERNEL, axis=(-1, -2)).reshape(REPEATS, STREAM_BITS)


def decode(image, try_orientations=True):
    received_size = list(image.size)
    for mirrored in ([False, True] if try_orientations else [False]):
        oriented = ImageOps.mirror(image) if mirrored else image
        for turn in range(4 if try_orientations else 1):
            if turn:
                oriented = oriented.transpose(Image.Transpose.ROTATE_90)
            d = scores(oriented)
            for gain in (1, .95, .9, .85, .8, 1.05, 1.1):
                soft = np.cos(np.pi * d / (STEP * gain)).sum(axis=0)
                stream = np.packbits(soft < 0).tobytes()
                try:
                    payload, corrections = unpack(stream)
                    return payload, {
                        'carrier': 'AWT2', 'packet': 'AWK1',
                        'integrity': 'SHA-256 verified', 'payload_bytes': len(payload),
                        'sha256': hashlib.sha256(payload).hexdigest(),
                        'corrected_bytes_per_block': corrections,
                        'quarter_turns_applied': turn, 'mirror_applied': mirrored,
                        'gain': gain, 'received_dimensions': received_size,
                    }
                except (ValueError, zlib.error):
                    pass
    raise ValueError('No verified AWT2 message')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    p = sub.add_parser('pack', help='Create an input packet for the numerical encoder')
    p.add_argument('payload', type=Path)
    p.add_argument('--out', type=Path, required=True)
    d = sub.add_parser('decode', help='Read the received image without a reference image')
    d.add_argument('image', type=Path)
    d.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.command == 'pack':
            packet = pack(args.payload.read_bytes())
            args.out.write_bytes(packet)
            print(json.dumps({'packet_bytes': len(packet)}))
        else:
            with Image.open(args.image) as im:
                payload, report = decode(im)
            args.out.write_bytes(payload)
            print(json.dumps(report, indent=2))
    except (ValueError, OSError) as exc:
        parser.exit(2, f'{exc}\n')


if __name__ == '__main__':
    main()
