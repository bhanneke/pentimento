import io
import unittest
import numpy as np
from PIL import Image
from fastapi.testclient import TestClient
from pentimento import codecs as c
from pentimento.api import app

MESSAGE = 'Square test: café́ ✓\r\n  '


def photo(width=600, height=400):
    y, x = np.mgrid[:height, :width]
    a = np.stack([60 + x / width * 150, 80 + y / height * 120, 120 + 0 * x], -1)
    a[:, :40] = [250, 40, 40]  # a red band on the left edge shows whether edges were kept
    buf = io.BytesIO()
    Image.fromarray(a.astype(np.uint8)).save(buf, format='PNG')
    return buf.getvalue()


class SquareTests(unittest.TestCase):
    def test_pad_keeps_whole_picture_and_crop_keeps_centre(self):
        padded, report = c.encode_image(photo(), MESSAGE, 'texture-v1')
        cropped, crop_report = c.encode_image(photo(), MESSAGE, 'texture-v1', square='crop')
        self.assertEqual((report['square'], crop_report['square']), ('pad', 'crop'))
        for data in (padded, cropped):
            self.assertEqual(Image.open(io.BytesIO(data)).size, (2048, 2048))
            self.assertEqual(c.inspect_image(data)['matches'][0]['message'], MESSAGE)
        # Pad keeps the red left band (now at x = 0..136 of 2048 inside the bordered area); crop removes it.
        pad_px = np.asarray(Image.open(io.BytesIO(padded)).convert('RGB'))[1024, 60]
        crop_px = np.asarray(Image.open(io.BytesIO(cropped)).convert('RGB'))[1024, 60]
        self.assertGreater(int(pad_px[0]) - int(pad_px[1]), 120)
        self.assertLess(int(crop_px[0]) - int(crop_px[1]), 120)

    def test_square_input_and_pixel_bits_are_untouched(self):
        _, report = c.encode_image(photo(500, 500), MESSAGE, 'texture-v1', square='crop')
        self.assertEqual(report['square'], 'none')
        data, report = c.encode_image(photo(), MESSAGE, 'png-lsb-v1', square='crop')
        self.assertEqual((report['square'], Image.open(io.BytesIO(data)).size), ('none', (600, 400)))

    def test_api_square_field_and_validation(self):
        client = TestClient(app, base_url='http://localhost')
        form = lambda square: client.post('/v1/encode', files={'image': ('p.png', photo())},
                                          data={'message': MESSAGE, 'method': 'texture-v1', **({'square': square} if square else {})})
        response = form(None)
        self.assertEqual((response.status_code, response.headers['x-watermark-square']), (200, 'pad'))
        self.assertEqual(form('crop').headers['x-watermark-square'], 'crop')
        bad = form('stretch')
        self.assertEqual(bad.status_code, 422)
        self.assertIn("'pad' or 'crop'", bad.json()['detail'])


if __name__ == '__main__':
    unittest.main()
