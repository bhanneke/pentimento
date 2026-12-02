import io
import threading
import unittest
from unittest.mock import patch
import numpy as np
from PIL import Image
from fastapi.testclient import TestClient
from pentimento import api, codecs as c, legacy_constellation as lc, service
from pentimento.api import app


def png(image):
    buf = io.BytesIO()
    image.save(buf, format='PNG')
    return buf.getvalue()


def padded_constellation(payload):
    # Padding defeats the image-bounds layout, forcing the anchor-detection path.
    pattern = lc.render(lc.values_from_encoded(lc.pack(payload)[0])).convert('RGB').resize((1024, 1024))
    canvas = Image.new('RGB', (1300, 1200), 'black')
    canvas.paste(pattern, (180, 90))
    return canvas


class ConstellationLimitTests(unittest.TestCase):
    def test_detected_anchors_still_decode(self):
        payload, info = lc.decode_image(padded_constellation(b'synthetic constellation test'))
        self.assertEqual(payload, b'synthetic constellation test')
        self.assertEqual(info['registration'], 'detected anchors')

    def test_dense_dot_field_skips_component_pass(self):
        # 600 x 600 isolated bright dots: 360k runs, far above any real edition.
        dots = np.zeros((1200, 1200, 3), np.uint8)
        dots[::2, ::2] = 255
        image = Image.fromarray(dots)
        with patch.object(lc, 'components', side_effect=AssertionError('component pass ran')):
            with self.assertRaises(ValueError):
                lc.find_anchors(lc.luminance(image))
            report = c.inspect_image(png(image))
        self.assertEqual(report['status'], 'no_supported_message_recovered')
        self.assertEqual(len(report['attempts']), 4)


class FormatAllowlistTests(unittest.TestCase):
    def test_other_pillow_parsers_never_see_uploads(self):
        from PIL import GifImagePlugin, XbmImagePlugin
        xbm = b'#define x_width 1\n#define x_height 1\nstatic char x_bits[] = {0x00};\n'
        allowed = png(Image.new('RGB', (8, 8)))
        buf = io.BytesIO()
        Image.new('RGB', (8, 8)).save(buf, format='GIF')
        with patch.object(XbmImagePlugin.XbmImageFile, '_open', side_effect=AssertionError('XBM parsed')), \
             patch.object(GifImagePlugin.GifImageFile, '_open', side_effect=AssertionError('GIF parsed')):
            for data in (xbm, buf.getvalue()):
                with self.assertRaisesRegex(ValueError, 'Use a single PNG, JPEG, WebP or BMP image'):
                    c.load_image(data)
        self.assertEqual(c.load_image(allowed).size, (8, 8))


class OutputLimitTests(unittest.TestCase):
    def test_oversized_png_output_is_refused_clearly(self):
        # Noise compresses badly: as lossless PNG this ~7.5 MP image is far above 15 MiB.
        noisy = np.random.default_rng(5).integers(0, 256, (2500, 3000, 3), dtype=np.uint8)
        buf = io.BytesIO()
        Image.fromarray(noisy).save(buf, format='JPEG', quality=92)
        with self.assertRaisesRegex(ValueError, r'encoded PNG would be \d+\.\d MiB, above the 15 MiB'):
            c.encode_image(buf.getvalue(), 'x', 'png-lsb-v1')


class UploadLimitTests(unittest.TestCase):
    def test_upload_validation_shares_cpu_limit(self):
        data = png(Image.new('RGB', (64, 64), 'gray'))
        client = TestClient(app, base_url='http://localhost')
        with patch.object(service, 'LIMIT', threading.BoundedSemaphore(0)):
            with self.assertRaises(service.BusyError):
                service.ImageStore().put(data)
            response = client.post('/v1/images', files={'image': ('gray.png', data, 'image/png')})
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers['retry-after'], '5')
        self.assertEqual(client.post('/v1/images', files={'image': ('gray.png', data, 'image/png')}).status_code, 200)


class HostTests(unittest.TestCase):
    def test_default_hosts_exclude_test_alias(self):
        self.assertEqual(api.HOSTS, ['localhost', '127.0.0.1'])
        self.assertEqual(TestClient(app).get('/health').status_code, 400)
        self.assertEqual(TestClient(app, base_url='http://localhost').get('/health').status_code, 200)


if __name__ == '__main__':
    unittest.main()
