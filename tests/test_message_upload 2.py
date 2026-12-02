import io
import unittest

from fastapi.testclient import TestClient
from PIL import Image

from pentimento.api import app
from pentimento.codecs import inspect_image


class MessageUploadTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app, base_url='http://localhost')
        buf = io.BytesIO()
        Image.new('RGB', (100, 100), 'gray').save(buf, format='PNG')
        self.image = buf.getvalue()

    def tearDown(self):
        self.client.close()

    def encode(self, message_bytes, data=None):
        return self.client.post('/v1/encode',
            files={'image': ('cover.png', self.image, 'image/png'),
                   'message_utf8': ('message.txt', message_bytes, 'text/plain;charset=utf-8')},
            data={'method': 'png-lsb-v1', **(data or {})})

    def test_mixed_line_endings_and_unicode_are_exact(self):
        message = '\ufeff  LF\nCRLF\r\nCR\r\tπ 🌱 e\u0301 <b>plain text</b>  '
        for password in (None, 'test-password'):
            response = self.encode(message.encode('utf-8'), {'password': password} if password else {})
            self.assertEqual(response.status_code, 200)
            result = inspect_image(response.content, password, ['png-lsb-v1'])
            self.assertEqual(result['matches'][0]['message'].encode('utf-8'), message.encode('utf-8'))

    def test_invalid_or_ambiguous_message_files_are_rejected(self):
        for raw, data, error in (
            (b'', {}, 'Message must not be empty.'),
            (b'\xff', {}, 'Message file must contain valid UTF-8 text.'),
            (b'x' * 65536, {}, 'Message exceeds 65,535 UTF-8 bytes.'),
            (b'file message', {'message': 'form message'}, 'Provide either message or message_utf8, not both.'),
        ):
            with self.subTest(error=error):
                response = self.encode(raw, data)
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json(), {'detail': error})


if __name__ == '__main__':
    unittest.main()
