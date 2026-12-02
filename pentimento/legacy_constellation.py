#!/usr/bin/env python3
"""AWK1: a public, fixed-light constellation carrying an exact byte message.

Decoder input: received image only. No source image, manifest or message needed.
Dependencies: Python 3.10+, Pillow and NumPy. See README.md for channel limits.
"""
import argparse
import hashlib
import io
import json
import math
import struct
import zlib
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from . import reed_solomon as rs

SIZE = 2048
GRID = 32
PITCH = 50.0
START = 249.0
SLOT_STEP = 10.0
ANCHORS = np.array([[128., 128.], [1920., 128.], [1920., 1920.], [128., 1920.]])
PILOTS = {0: 0, 31: 5, 1023: 10, 992: 15}
MAGIC = b'AWK1'
HEADER = struct.Struct('>4sBHH32s')
DATA_BYTES = 414
GRAY = [0, 1, 3, 2]
# Real editions have ~30k bright runs at 2048px; crafted dot fields reach millions,
# and the pure-Python component pass would then cost seconds and gigabytes.
MAX_ANCHOR_RUNS = 250_000


class XorShift:
    def __init__(self, seed):
        self.state = seed

    def next(self):
        x = self.state
        x ^= (x << 13) & 0xffffffff
        x ^= x >> 17
        x ^= (x << 5) & 0xffffffff
        self.state = x & 0xffffffff
        return self.state


def layout():
    jitter = XorShift(0xA17A1E01)
    centres = []
    for row in range(GRID):
        for col in range(GRID):
            dx = (jitter.next() % 11) - 5
            dy = (jitter.next() % 11) - 5
            centres.append((START + col * PITCH + dx, START + row * PITCH + dy))
    order = [i for i in range(GRID * GRID) if i not in PILOTS]
    shuffle = XorShift(0xA17A1E02)
    for i in range(len(order) - 1, 0, -1):
        j = shuffle.next() % (i + 1)
        order[i], order[j] = order[j], order[i]
    return np.array(centres), order


CENTRES, ORDER = layout()
OFFSETS = np.array([[(GRAY[v >> 2] - 1.5) * SLOT_STEP,
                     (GRAY[v & 3] - 1.5) * SLOT_STEP] for v in range(16)])


def pack(payload):
    if len(payload) > 65535:
        raise ValueError('Uncompressed payload exceeds v1 limit')
    compressed = zlib.compress(payload, 9)
    header = HEADER.pack(MAGIC, 0, len(compressed), len(payload), hashlib.sha256(payload).digest())
    if len(header) + len(compressed) > DATA_BYTES:
        raise ValueError(f'Compressed payload is {len(compressed)} bytes; v1 maximum is 373')
    packet = (header + compressed).ljust(DATA_BYTES, b'\0')
    blocks = [rs.encode(packet[i:i + 207]) for i in (0, 207)]
    interleaved = bytes(value for pair in zip(*blocks) for value in pair)
    return interleaved, {'raw_bytes': len(payload), 'compressed_bytes': len(compressed),
                         'header_bytes': HEADER.size, 'padding_bytes': DATA_BYTES - len(header) - len(compressed),
                         'parity_bytes': 96, 'encoded_bytes': len(interleaved),
                         'sha256': hashlib.sha256(payload).hexdigest()}


def unpack(encoded):
    if len(encoded) != 510:
        raise ValueError('Wrong encoded length')
    a, count_a = rs.decode(encoded[0::2])
    b, count_b = rs.decode(encoded[1::2])
    packet = a + b
    magic, flags, length, raw_length, digest = HEADER.unpack(packet[:HEADER.size])
    if magic != MAGIC or flags != 0 or length > 373:
        raise ValueError('Unrecognised AWK1 header')
    compressed = packet[HEADER.size:HEADER.size + length]
    if any(packet[HEADER.size + length:]):
        raise ValueError('Non-zero reserved padding')
    inflater = zlib.decompressobj()
    payload = inflater.decompress(compressed, raw_length + 1)
    if (len(payload) != raw_length or not inflater.eof or inflater.unused_data
            or inflater.unconsumed_tail or hashlib.sha256(payload).digest() != digest):
        raise ValueError('Exact-message integrity check failed')
    return payload, [count_a, count_b]


def values_from_encoded(encoded):
    values = np.zeros(1024, dtype=np.uint8)
    nibbles = [v for byte in encoded for v in (byte >> 4, byte & 15)]
    for cell, value in zip(ORDER, nibbles):
        values[cell] = value
    for cell, value in PILOTS.items():
        values[cell] = value
    return values


def encoded_from_values(values):
    nibbles = [int(values[i]) for i in ORDER]
    return bytes((a << 4) | b for a, b in zip(nibbles[::2], nibbles[1::2]))


def points_from_values(values):
    return CENTRES + OFFSETS[values]


def render(values, transparent=False):
    """Rasterise code-native geometric artwork. This does not modify a cover image."""
    supersample = 2
    dim = SIZE * supersample
    mask = Image.new('L', (dim, dim), 0)
    draw = ImageDraw.Draw(mask)
    def disk(x, y, r, fill):
        x, y, r = x * supersample, y * supersample, r * supersample
        draw.ellipse((x-r, y-r, x+r, y+r), fill=fill)
    for x, y in points_from_values(values):
        disk(x, y, 3.25, 255)
    for x, y in ANCHORS:
        disk(x, y, 13, 255)
    mask = mask.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    halo = mask.filter(ImageFilter.GaussianBlur(5))
    alpha = np.maximum(np.asarray(mask), np.minimum(255, np.asarray(halo).astype(float)*1.9)).astype(np.uint8)
    light = Image.new('RGBA', (SIZE, SIZE), (255, 245, 222, 0))
    light.putalpha(Image.fromarray(alpha))
    ornaments = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
    od = ImageDraw.Draw(ornaments)
    for i, (x, y) in enumerate(ANCHORS):
        for j in range(i + 1):
            start = 15 + j * 90
            od.arc((x-25, y-25, x+25, y+25), start, start+48, fill=(224, 176, 95, 190), width=2)
    light = Image.alpha_composite(light, ornaments)
    if transparent:
        return light
    yy, xx = np.mgrid[:SIZE, :SIZE]
    radius = ((xx - SIZE*.5)**2 + (yy-SIZE*.47)**2)**.5 / SIZE
    glow = np.clip(1-radius*1.5, 0, 1)
    bg = np.stack([5 + 4*glow, 10 + 8*glow, 20 + 13*glow], axis=-1).astype(np.uint8)
    base = Image.fromarray(bg).convert('RGBA')
    return Image.alpha_composite(base, light).convert('RGB')


def write_svg(values, path):
    parts = ['<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048" viewBox="0 0 2048 2048">',
             '<title>AWK1 fixed constellation: 1,024 position-coded lights and four anchors</title>',
             '<defs><radialGradient id="glow"><stop stop-color="#ffe8b0" stop-opacity=".35"/><stop offset="1" stop-color="#ffe8b0" stop-opacity="0"/></radialGradient></defs>']
    for x, y in points_from_values(values):
        parts.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="12" fill="url(#glow)"/><circle cx="{x:.2f}" cy="{y:.2f}" r="3.25" fill="#fff5de"/>')
    for i, (x, y) in enumerate(ANCHORS):
        parts.append(f'<circle cx="{x}" cy="{y}" r="22" fill="url(#glow)"/><circle cx="{x}" cy="{y}" r="13" fill="#fff5de"/>')
        for j in range(i+1):
            a, b = math.radians(15+j*90), math.radians(63+j*90)
            parts.append(f'<path d="M {x+25*math.cos(a):.3f} {y+25*math.sin(a):.3f} A 25 25 0 0 1 {x+25*math.cos(b):.3f} {y+25*math.sin(b):.3f}" fill="none" stroke="#e0b05f" stroke-width="2"/>')
    parts.append('</svg>')
    path.write_text('\n'.join(parts))


def luminance(image):
    if image.mode == 'RGBA':
        base = Image.new('RGBA', image.size, (0, 0, 0, 255))
        image = Image.alpha_composite(base, image)
    a = np.asarray(image.convert('RGB'), dtype=float)
    return a @ np.array([.2126, .7152, .0722])


def components(mask):
    """Connected components via run-length unions; no SciPy/OpenCV required."""
    parent, runs = [], []
    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    previous = []
    for y, row in enumerate(mask):
        edges = np.flatnonzero(np.diff(np.r_[False, row, False].astype(np.int8)))
        current = []
        p = 0
        for left, right in zip(edges[::2], edges[1::2]):
            i = len(parent)
            parent.append(i)
            runs.append((y, int(left), int(right)))
            while p < len(previous) and previous[p][1] < left:
                p += 1
            j = p
            while j < len(previous) and previous[j][0] <= right:
                parent[root(i)] = root(previous[j][2])
                j += 1
            current.append((left, right, i))
        previous = current
    stats = {}
    for i, (y, left, right) in enumerate(runs):
        n = right-left
        key = root(i)
        s = stats.setdefault(key, [0, 0., 0., left, y, right, y+1])
        s[0] += n
        s[1] += n * (left+right-1)/2
        s[2] += n * y
        s[3], s[4] = min(s[3], left), min(s[4], y)
        s[5], s[6] = max(s[5], right), max(s[6], y+1)
    return list(stats.values())


def find_anchors(y):
    for threshold in (220, 195, 170):
        mask = y > threshold
        if mask.mean() > .3:
            continue
        runs = np.count_nonzero(mask[:, 1:] & ~mask[:, :-1]) + np.count_nonzero(mask[:, 0])
        if runs > MAX_ANCHOR_RUNS:
            continue
        candidates = []
        for area, sx, sy, x0, y0, x1, y1 in components(mask):
            w, h = x1-x0, y1-y0
            if w > y.shape[1]*.08 or h > y.shape[0]*.08:
                continue
            if area >= 12 and .65 < w/h < 1.55 and area/(w*h) > .5:
                candidates.append((area, sx/area, sy/area))
        candidates.sort(reverse=True)
        if len(candidates) < 4:
            continue
        top = candidates[:4]
        if top[0][0] > 2.5*top[-1][0]:
            continue
        if len(candidates) > 4 and top[-1][0] < 2*candidates[4][0]:
            continue
        pts = np.array([[p[1], p[2]] for p in top])
        centre = pts.mean(axis=0)
        pts = pts[np.argsort(np.arctan2(pts[:, 1]-centre[1], pts[:, 0]-centre[0]))]
        if np.ptp(pts[:, 0]) < y.shape[1]*.35 or np.ptp(pts[:, 1]) < y.shape[0]*.35:
            continue
        return pts
    raise ValueError('Four unambiguous anchor lights were not found')


def homography(source, dest):
    rows, rhs = [], []
    for (x, y), (u, v) in zip(source, dest):
        rows.extend([[x, y, 1, 0, 0, 0, -u*x, -u*y],
                     [0, 0, 0, x, y, 1, -v*x, -v*y]])
        rhs.extend([u, v])
    h = np.r_[np.linalg.solve(np.array(rows), np.array(rhs)), 1.]
    return h.reshape(3, 3)


def transform(points, h):
    p = np.c_[points.reshape(-1, 2), np.ones(points.size//2)] @ h.T
    return (p[:, :2]/p[:, 2:3]).reshape(points.shape)


def sample(y, points):
    x, yy = points[..., 0], points[..., 1]
    x0 = np.floor(x).astype(int)
    y0 = np.floor(yy).astype(int)
    if np.any(x0 < 0) or np.any(y0 < 0) or np.any(x0+1 >= y.shape[1]) or np.any(y0+1 >= y.shape[0]):
        raise ValueError('A data region is outside the received image')
    dx, dy = x-x0, yy-y0
    return ((1-dx)*(1-dy)*y[y0,x0] + dx*(1-dy)*y[y0,x0+1]
            + (1-dx)*dy*y[y0+1,x0] + dx*dy*y[y0+1,x0+1])


def read_values(y, h):
    candidates = CENTRES[:, None, :] + OFFSETS[None, :, :]
    # Integrate the dot core, then subtract a local annular baseline.
    core = np.array([[0,0], [-1.5,0], [1.5,0], [0,-1.5], [0,1.5]])
    ring = np.array([[5,0], [-5,0], [0,5], [0,-5]])
    scores = sample(y, transform(candidates[..., None, :] + core, h)).mean(axis=-1)
    scores -= sample(y, transform(candidates[..., None, :] + ring, h)).mean(axis=-1)*.65
    values = scores.argmax(axis=1)
    ranked = np.sort(scores, axis=1)
    margins = ranked[:, -1]-ranked[:, -2]
    return values, margins


def decode_image(image):
    y = luminance(image)
    failures = []
    # A complete uncropped image has a public, dimension-normalised layout.
    # Try that first so unrelated bright objects in artwork cannot steal anchors.
    full_frame = ANCHORS * np.array([image.width/SIZE, image.height/SIZE])
    candidates = [('image bounds', full_frame)]
    for candidate_index in range(2):
        if candidate_index == 1:
            try:
                candidates.append(('detected anchors', find_anchors(y)))
            except ValueError as exc:
                failures.append(str(exc))
                break
        registration, anchors = candidates[candidate_index]
        for mirrored in (False, True):
            loop = anchors[::-1] if mirrored else anchors
            for turn in range(4):
                dest = np.roll(loop, turn, axis=0)
                try:
                    h = homography(ANCHORS, dest)
                    values, margins = read_values(y, h)
                    payload, corrected = unpack(encoded_from_values(values))
                    return payload, {'sha256': hashlib.sha256(payload).hexdigest(),
                                     'payload_bytes': len(payload), 'corrected_bytes_per_block': corrected,
                                     'pilot_matches': sum(int(values[k]) == v for k,v in PILOTS.items()),
                                     'minimum_symbol_margin': round(float(margins.min()), 2),
                                     'anchors_pixels': dest.round(3).tolist(),
                                     'registration': registration,
                                     'orientation_index': turn, 'mirrored': mirrored,
                                     'integrity': 'SHA-256 verified'}
                except (ValueError, zlib.error, np.linalg.LinAlgError) as exc:
                    failures.append(str(exc))
    raise ValueError('No valid AWK1 message: correction or integrity checks failed')


def encode_files(payload_path, out):
    payload = payload_path.read_bytes()
    encoded, metadata = pack(payload)
    values = values_from_encoded(encoded)
    points = points_from_values(values)
    out.mkdir(parents=True, exist_ok=True)
    render(values).save(out/'pattern-on-dark.png')
    render(values, True).save(out/'pattern-transparent.png')
    write_svg(values, out/'pattern-transparent.svg')
    manifest = {'format': 'AWK1', 'canonical_size': [SIZE, SIZE], 'grid': [32, 32],
                'data_lights': 1020, 'pilot_lights': 4, 'anchor_lights': 4,
                'bits_per_data_light': 4, 'reed_solomon': '2 x RS(255,207), 48 parity bytes per block',
                'metadata': metadata, 'anchors': ANCHORS.tolist(),
                'pilots': PILOTS,
                'lights': [{'cell': i, 'value': int(values[i]), 'x': float(x), 'y': float(y),
                            'pilot': i in PILOTS} for i, (x,y) in enumerate(points)]}
    (out/'pattern-manifest.json').write_text(json.dumps(manifest, indent=2)+'\n')
    recovered, report = decode_image(Image.open(out/'pattern-on-dark.png'))
    if recovered != payload:
        raise AssertionError('Generated pattern did not preserve input bytes')
    (out/'recovered-payload.txt').write_bytes(recovered)
    (out/'initial-decode.json').write_text(json.dumps(report, indent=2)+'\n')
    return metadata


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    enc = sub.add_parser('encode')
    enc.add_argument('payload', type=Path)
    enc.add_argument('--out', type=Path, default=Path('.'))
    dec = sub.add_parser('decode')
    dec.add_argument('image', type=Path)
    dec.add_argument('--out', type=Path)
    args = parser.parse_args()
    if args.command == 'encode':
        print(json.dumps(encode_files(args.payload, args.out), indent=2))
    else:
        try:
            with Image.open(args.image) as image:
                payload, result = decode_image(image)
            if args.out:
                args.out.write_bytes(payload)
            print(json.dumps(result, indent=2))
            if not args.out:
                print(payload.decode('utf-8'))
        except (ValueError, OSError) as exc:
            parser.exit(2, f'No verified message: {exc}\n')


if __name__ == '__main__':
    main()
