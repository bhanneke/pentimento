"""A smaller JPEG copy for networks with upload limits: under 2 MB and read back to the same note."""
import io
import unittest
import numpy as np
from PIL import Image
from pentimento import codecs as c


def detailed(size=2048, seed=5):
    """A busy, painting-like picture (brush strokes drawn by code) whose texture-v1 PNG is above 2 MB."""
    from PIL import ImageDraw, ImageFilter
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[:size, :size] / size
    base = np.stack([0.55 + 0.35 * np.sin(3.1 * x + 1.2) * np.cos(2.3 * y), 0.30 + 0.25 * np.sin(2.2 * y + 0.4),
                     0.35 + 0.40 * np.cos(2.7 * x - 1.9 * y)], -1)
    img = Image.fromarray((np.clip(base, 0, 1) * 255).astype('uint8')).convert('RGBA')
    palette = [(143, 176, 255), (201, 184, 255), (255, 95, 162), (255, 217, 168), (20, 24, 44), (238, 240, 247)]
    for layer in range(2):
        over = Image.new('RGBA', (size, size), (0, 0, 0, 0)); d = ImageDraw.Draw(over)
        for _ in range(int(220 * size / 2048)):
            cx, cy = rng.uniform(0, size, 2); ang = rng.normal(0.6, 0.5); length = rng.uniform(0.06, 0.25) * size
            pts = [(cx + t * length * np.cos(ang) + 0.015 * size * np.sin(t * 6), cy + t * length * np.sin(ang)) for t in np.linspace(0, 1, 10)]
            d.line(pts, fill=palette[rng.integers(len(palette))] + (int(rng.uniform(60, 170)),), width=int(rng.uniform(0.007, 0.03) * size))
        img = Image.alpha_composite(img, over.filter(ImageFilter.GaussianBlur(1.2 + layer)))
    buf = io.BytesIO()
    img.convert('RGB').save(buf, format='PNG')
    return buf.getvalue()


NOTE = 'A note for a network with an upload limit, kept exact.'


class SmallJpegTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.png, cls.report = c.encode_image(detailed(), NOTE, 'texture-v1')

    def test_detailed_picture_gets_a_checked_jpeg_under_the_limit(self):
        self.assertGreater(len(self.png), c.JPEG_LIMIT)
        jpeg, quality = c.small_jpeg(self.png, NOTE)
        self.assertLess(len(jpeg), c.JPEG_LIMIT)
        self.assertEqual(Image.open(io.BytesIO(jpeg)).format, 'JPEG')
        back = c.inspect_image(jpeg)['matches'][0]
        self.assertEqual((back['message'], back['seal_fingerprint']), (NOTE, self.report['seal_fingerprint']))
        self.assertIn(quality, (95, 92, 90, 85))

    def test_refuses_when_nothing_fits_or_no_texture(self):
        with self.assertRaisesRegex(ValueError, 'share the PNG'):
            c.small_jpeg(self.png, NOTE, limit=10_000)
        lsb, _ = c.encode_image(detailed(300), NOTE, 'png-lsb-v1')
        with self.assertRaisesRegex(ValueError, 'texture-v1'):
            c.small_jpeg(lsb, NOTE)

    def test_password_protected_copy(self):
        png, _ = c.encode_image(detailed(seed=9), NOTE, 'texture-v1', 'pw-jpeg')
        jpeg, _ = c.small_jpeg(png, NOTE, 'pw-jpeg')
        self.assertEqual(c.inspect_image(jpeg)['status'], 'password_required')
        self.assertEqual(c.inspect_image(jpeg, 'pw-jpeg')['matches'][0]['message'], NOTE)


if __name__ == '__main__':
    unittest.main()
