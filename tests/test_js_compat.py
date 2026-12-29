"""The browser demo (demo/core, JavaScript) and the Python package must read each other's images.

Node decodes nothing itself here: Python turns files into raw RGB the same way load_image does,
so both sides see identical pixels. Skipped when Node is not installed.
"""
import hashlib
import io
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
import numpy as np
from PIL import Image, ImageOps
from pentimento import codecs as c

ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / 'tests/js/codec_cli.mjs'
NODE = shutil.which('node')
SHORT = 'Hello, AI reader.\r\nA note: café́ · π • 星 ✓ 👋🏽\tend  \n'
LONG = ('A longer note that fills most of the capacity: ' + ' '.join(f'word{i} {i * 7 % 13}' for i in range(150)) + '\n')
# Optional folder of real messenger copies: received/*.jpg plus expected-sha256.json.
SHARED = Path(os.environ.get('PENTIMENTO_SHARED_SAMPLES', '/nonexistent'))


def cover(width=900, height=900, seed=3):
    y, x = np.mgrid[:height, :width] / max(width, height)
    rng = np.random.default_rng(seed)
    a = np.stack([60 + 120 * x, 70 + 110 * y, 140 - 50 * x * y], -1) + rng.normal(0, 9, (height, width, 3))
    buf = io.BytesIO()
    Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).save(buf, format='PNG')
    return buf.getvalue()


def jpeg(data, quality=75, edge=None):
    im = Image.open(io.BytesIO(data)).convert('RGB')
    if edge:
        im = im.resize((edge, edge), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format='JPEG', quality=quality)
    return buf.getvalue()


def transformed(data, op):
    im = Image.open(io.BytesIO(data)).convert('RGB')
    im = ImageOps.mirror(im) if op == 'mirror' else im.transpose(Image.Transpose.ROTATE_90)
    buf = io.BytesIO()
    im.save(buf, format='PNG')
    return buf.getvalue()


@unittest.skipUnless(NODE, 'Node.js is not installed')
class JSCompatTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def js_inspect(self, data, password=None):
        image = c.load_image(data)
        raw = self.dir / 'in.rgb'
        raw.write_bytes(image.tobytes())
        args = [NODE, str(CLI), 'inspect', str(raw), str(image.width), str(image.height)] + ([password] if password else [])
        return json.loads(subprocess.run(args, check=True, capture_output=True, text=True).stdout)

    def js_encode(self, data, message, method, password=None):
        image = c.load_image(data)
        raw, out, text = self.dir / 'in.rgb', self.dir / 'out.rgb', self.dir / 'msg.txt'
        raw.write_bytes(image.tobytes())
        text.write_bytes(message.encode('utf-8'))
        args = [NODE, str(CLI), 'encode', str(raw), str(image.width), str(image.height), str(text), method, str(out)]
        info = json.loads(subprocess.run(args + ([password] if password else []), check=True, capture_output=True, text=True).stdout)
        buf = io.BytesIO()
        Image.frombytes('RGB', (info['width'], info['height']), out.read_bytes()).save(buf, format='PNG')
        return buf.getvalue()

    def assert_exact(self, report, message, method):
        decoded = [m for m in report['matches'] if m['status'] == 'decoded']
        self.assertTrue(decoded, report['status'])
        self.assertEqual(decoded[0]['method'], method)
        self.assertEqual(decoded[0]['sha256'], hashlib.sha256(message.encode()).hexdigest())

    def test_python_images_decode_in_javascript(self):
        texture, _ = c.encode_image(cover(), SHORT, 'texture-v1')
        lsb, _ = c.encode_image(cover(640, 400), LONG, 'png-lsb-v1')
        for label, data, message, method in [
            ('texture', texture, SHORT, 'texture-v1'),
            ('texture jpeg75 at 1280', jpeg(texture, 75, 1280), SHORT, 'texture-v1'),
            ('texture jpeg85 at 1024', jpeg(texture, 85, 1024), SHORT, 'texture-v1'),
            ('texture rotated', transformed(texture, 'rotate'), SHORT, 'texture-v1'),
            ('texture mirrored', transformed(texture, 'mirror'), SHORT, 'texture-v1'),
            ('lsb rectangle', lsb, LONG, 'png-lsb-v1'),
            ('lsb rotated', transformed(lsb, 'rotate'), LONG, 'png-lsb-v1'),
            ('lsb mirrored', transformed(lsb, 'mirror'), LONG, 'png-lsb-v1'),
        ]:
            with self.subTest(label):
                self.assert_exact(self.js_inspect(data), message, method)

    def test_passwords_match_python(self):
        protected, _ = c.encode_image(cover(), LONG, 'texture-v1', 'pw-test-only')
        self.assertEqual(self.js_inspect(protected)['status'], 'password_required')
        self.assertEqual(self.js_inspect(protected, 'wrong')['status'], 'invalid_password_or_authentication')
        report = self.js_inspect(protected, 'pw-test-only')
        self.assert_exact(report, LONG, 'texture-v1')
        self.assertEqual(report['matches'][0]['integrity'], 'aes_gcm_verified')

    def test_javascript_images_decode_in_python(self):
        for message, method, password in [(SHORT, 'texture-v1', None), (LONG, 'texture-v1', 'pw-js'),
                                          (SHORT, 'png-lsb-v1', None), (LONG, 'png-lsb-v1', 'pw-js')]:
            with self.subTest(method=method, protected=bool(password)):
                made = self.js_encode(cover(800, 800) if method == 'texture-v1' else cover(700, 500), message, method, password)
                self.assert_exact(c.inspect_image(made, password), message, method)
                if method == 'texture-v1':  # and it survives what a messenger does
                    self.assert_exact(c.inspect_image(jpeg(made, 75, 1280), password), message, method)

    def test_salted_seal_fingerprints_agree(self):
        """Version 2 pictures: Python and JavaScript compute the same salted seal fingerprint, also after JPEG."""
        for password in (None, 'pw-salt'):
            with self.subTest(made_by='python', protected=bool(password)):
                made, _ = c.encode_image(cover(), SHORT, 'texture-v1', password)
                py = c.inspect_image(made, password)['matches'][0]
                js = self.js_inspect(jpeg(made, 85, 1280), password)['matches'][0]
                self.assertTrue(py['seal_salted'])
                self.assertNotEqual(py['seal_fingerprint'], hashlib.sha256(SHORT.encode()).hexdigest())
                self.assertEqual(js['seal_fingerprint'], py['seal_fingerprint'])
            with self.subTest(made_by='javascript', protected=bool(password)):
                made = self.js_encode(cover(800, 800), SHORT, 'texture-v1', password)
                js = self.js_inspect(made, password)['matches'][0]
                py = c.inspect_image(jpeg(made, 75, 1280), password)['matches'][0]
                self.assertTrue(js['seal_salted'])
                self.assertEqual(py['seal_fingerprint'], js['seal_fingerprint'])
        a, b = (c.inspect_image(c.encode_image(cover(), 'yes', 'texture-v1')[0])['matches'][0]['seal_fingerprint'] for _ in range(2))
        self.assertNotEqual(a, b, 'the same short note gets a different fingerprint in every picture')

    def test_a_later_version_is_named_in_javascript_too(self):
        from test_roundtrip import from_later_version
        for method in ('texture-v1', 'png-lsb-v1'):
            with self.subTest(method):
                picture = from_later_version(method)
                js, py = self.js_inspect(picture, 'any password'), c.inspect_image(picture, 'any password')
                self.assertEqual(js['status'], 'made_with_newer_version')
                self.assertEqual(js['matches'], py['matches'])
        self.assertEqual(self.js_inspect(from_later_version('png-lsb-v1', 0))['status'], 'no_supported_message_recovered')

    def test_version_1_pictures_keep_their_fingerprint(self):
        """Pictures made before salting (the published examples) keep fingerprint = SHA-256 of the note."""
        examples = sorted((ROOT / 'demo' / 'examples').glob('*-*.*'))
        checked = 0
        for path in examples:
            if path.name.startswith(('sent-', 'bluesky-post', 'bluesky-demo', 'x-post')):
                continue
            with self.subTest(path.name):
                data = path.read_bytes()
                py = c.inspect_image(data)['matches'][0]
                js = self.js_inspect(data)['matches'][0]
                self.assertFalse(py['seal_salted'])
                self.assertEqual(py['seal_fingerprint'], hashlib.sha256(py['message'].encode()).hexdigest())
                self.assertEqual(js['seal_fingerprint'], py['seal_fingerprint'])
                checked += 1
        self.assertGreaterEqual(checked, 5)

    def test_no_false_positives_and_hidden_characters(self):
        for data in (cover(), jpeg(cover(), 75), cover(700, 500, seed=9)):
            self.assertEqual(self.js_inspect(data)['status'], 'no_supported_message_recovered')
        flagged, _ = c.encode_image(cover(), 'read me‮ txt.exe​\n', 'png-lsb-v1')
        hidden = self.js_inspect(flagged)['matches'][0]['hidden_characters']
        self.assertEqual({h['codepoint'] for h in hidden}, {'U+202E', 'U+200B'})

    @unittest.skipUnless((SHARED / 'received').exists(), 'set PENTIMENTO_SHARED_SAMPLES to a folder of real messenger copies')
    def test_real_whatsapp_and_telegram_copies(self):
        expected = set(json.loads((SHARED / 'expected-sha256.json').read_text()).values())
        files = sorted(p for p in (SHARED / 'received').rglob('*') if p.suffix.lower() in ('.jpg', '.jpeg'))
        self.assertTrue(files)
        for path in files:
            with self.subTest(path.name):
                python = c.inspect_image(path.read_bytes())
                js = self.js_inspect(path.read_bytes())
                self.assertEqual(js['status'], python['status'])
                if python['status'] == 'decoded':
                    self.assertIn(js['matches'][0]['sha256'], expected)


if __name__ == '__main__':
    unittest.main()
