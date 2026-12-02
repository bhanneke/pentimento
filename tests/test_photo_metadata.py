import io
import unittest

from fastapi.testclient import TestClient
from PIL import Image

from pentimento import codecs
from pentimento.api import app


MESSAGE = '  Reviewed words: π 🌱\r\n\tKeep these spaces.  '


def camera_jpeg(square=False):
    image = Image.new('RGB', (320, 320) if square else (320, 200), (90, 135, 170))
    exif = Image.Exif()
    exif[271] = 'Test camera maker'
    exif[272] = 'Test camera model'
    exif[274] = 6
    exif[306] = '2026:10:27 12:34:56'
    exif[270] = 'Private description: must not be copied'
    exif[34853] = {1: 'N', 2: (52.0, 30.0, 0.0), 3: 'E', 4: (13.0, 24.0, 0.0)}
    exif[34665] = {
        36867: '2026:10:27 12:34:56', 36881: '+01:00',
        33437: 2.8, 34855: 100, 42036: 'Test lens',
        37500: b'private maker note', 37510: b'private user comment',
        42033: 'private body serial', 42037: 'private lens serial',
        40962: 320, 40963: 200,  # Dimensions must not survive a resize or transpose.
    }
    buf = io.BytesIO()
    image.save(buf, format='JPEG', exif=exif)
    return buf.getvalue()


class PhotoMetadataTests(unittest.TestCase):
    def test_default_strips_exif_and_preserves_oriented_dimensions(self):
        encoded, report = codecs.encode_image(camera_jpeg(), MESSAGE, 'png-lsb-v1')
        with Image.open(io.BytesIO(encoded)) as image:
            self.assertEqual(image.size, (200, 320))
            self.assertEqual(dict(image.getexif()), {})
        self.assertEqual(report['metadata'], 'none')

    def test_optional_metadata_excludes_location_identifiers_and_comments(self):
        for method, password in (('png-lsb-v1', None), ('texture-v1', 'test-password')):
            with self.subTest(method=method):
                encoded, report = codecs.encode_image(
                    camera_jpeg(square=method == 'texture-v1'), MESSAGE, method, password,
                    preserve_metadata=True)
                with Image.open(io.BytesIO(encoded)) as image:
                    exif = image.getexif()
                    self.assertEqual(set(exif), {271, 272, 306, 34665})
                    self.assertEqual(exif[271], 'Test camera maker')
                    detail = exif.get_ifd(34665)
                    self.assertEqual(set(detail), {36867, 36881, 33437, 34855, 42036})
                    self.assertEqual(detail[36867], '2026:10:27 12:34:56')
                    self.assertEqual(image.size, (2048, 2048) if method == 'texture-v1' else (200, 320))
                self.assertEqual(report['metadata'], 'camera_and_date')
                result = codecs.inspect_image(encoded, password, [method])
                self.assertEqual(result['matches'][0]['message'], MESSAGE)

    def test_metadata_absent_is_reported_accurately(self):
        buf = io.BytesIO()
        Image.new('RGB', (100, 100), 'gray').save(buf, format='PNG')
        _, report = codecs.encode_image(buf.getvalue(), MESSAGE, 'png-lsb-v1', preserve_metadata=True)
        self.assertEqual(report['metadata'], 'none')

    def test_http_metadata_option(self):
        # These HTTP routes don't need a lifespan. The MCP session manager is
        # intentionally started only once, by the existing API test class.
        client = TestClient(app, base_url='http://localhost')
        try:
            for preserve in ('false', 'true'):
                response = client.post('/v1/encode', files={'image': ('photo.jpg', camera_jpeg(), 'image/jpeg')},
                                       data={'message': MESSAGE, 'method': 'png-lsb-v1',
                                             'preserve_metadata': preserve})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers['x-watermark-metadata'],
                                 'camera_and_date' if preserve == 'true' else 'none')
                with Image.open(io.BytesIO(response.content)) as image:
                    self.assertEqual(bool(image.getexif()), preserve == 'true')
        finally:
            client.close()


if __name__ == '__main__':
    unittest.main()
