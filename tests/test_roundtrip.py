import asyncio
import io
import tempfile
import threading
import unittest
from unittest.mock import patch
from pathlib import Path
import numpy as np
from PIL import Image
from fastapi.testclient import TestClient
from mcp import Client
from pentimento import codecs as c, envelope as e, reed_solomon as rs, service
from pentimento.api import app
from pentimento.mcp_server import create_mcp


def cover(width=320, height=320):
    y, x = np.mgrid[:height, :width]
    rng = np.random.default_rng(81)
    a = np.stack([35 + x / width * 130, 45 + y / height * 130, 80 + (x+y)/(width+height)*80], axis=-1)
    a += rng.normal(0, 4, a.shape)
    buf = io.BytesIO()
    Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).save(buf, format='PNG')
    return buf.getvalue()


def from_later_version(method='texture-v1', version=3):
    """A picture as a later Pentimento might make it: same carrier and header start, unknown contents."""
    stream = e.pack('unreadable here')
    frame = b''.join(rs.decode(stream[i::4])[0] for i in range(4))
    frame = frame[:4] + bytes([version, 7]) + bytes(range(1, 256)) * 3 + bytes(57)
    blocks = [rs.encode(frame[i:i+207]) for i in range(0, e.DATA_BYTES, 207)]
    stream = bytes(v for column in zip(*blocks) for v in column)
    buf = io.BytesIO()
    (c.texture_encode if method == 'texture-v1' else c.lsb_encode)(c.load_image(cover()), stream).save(buf, format='PNG')
    return buf.getvalue()


MESSAGE = '  Exact words, punctuation, π and 星.\nA second line.\n'


class EnvelopeTests(unittest.TestCase):
    def test_public_utf8(self):
        result = e.reveal(e.read_frame(e.pack(MESSAGE)))
        self.assertEqual(result['message'], MESSAGE)
        self.assertFalse(result['encrypted'])

    def test_password_and_randomness(self):
        a, b = e.pack(MESSAGE, 'test-password'), e.pack(MESSAGE, 'test-password')
        self.assertNotEqual(a, b)
        frame = e.read_frame(a)
        self.assertEqual(e.reveal(frame)['status'], 'password_required')
        self.assertEqual(e.reveal(frame, 'wrong')['status'], 'invalid_password_or_authentication')
        self.assertEqual(e.reveal(frame, 'test-password')['message'], MESSAGE)

    def test_error_correction_and_rejection(self):
        packet = bytearray(e.pack(MESSAGE))
        for i in range(20):
            packet[i*4] ^= 81
        self.assertEqual(e.reveal(e.read_frame(packet))['message'], MESSAGE)
        for i in range(20, 45):
            packet[i*4] ^= 81
        with self.assertRaises(ValueError):
            e.read_frame(packet)

    def test_capacity_is_checked(self):
        with self.assertRaises(ValueError):
            e.pack('x' * 65536)
        with self.assertRaises(ValueError):
            e.pack(MESSAGE, '')


class CodecTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cover = cover()
        cls.outputs = {method: c.encode_image(cls.cover, MESSAGE, method)[0] for method in ('texture-v1','png-lsb-v1')}

    def test_auto_detection(self):
        for method, image in self.outputs.items():
            with self.subTest(method=method):
                result = c.inspect_image(image)
                self.assertEqual(result['status'], 'decoded')
                self.assertEqual(len(result['attempts']), len(c.METHODS))
                self.assertEqual(result['matches'][0]['method'], method)
                self.assertEqual(result['matches'][0]['message'], MESSAGE)

    def test_encrypted_carriers(self):
        for method in ('texture-v1','png-lsb-v1'):
            with self.subTest(method=method):
                encoded, _ = c.encode_image(self.cover, MESSAGE, method, 'test-password')
                self.assertEqual(c.inspect_image(encoded, methods=[method])['status'], 'password_required')
                self.assertEqual(c.inspect_image(encoded, 'wrong', [method])['status'], 'invalid_password_or_authentication')
                self.assertEqual(c.inspect_image(encoded, 'test-password', [method])['matches'][0]['message'], MESSAGE)

    def test_unencoded_control(self):
        result = c.inspect_image(self.cover)
        self.assertEqual(result['status'], 'no_supported_message_recovered')
        self.assertEqual(result['matches'], [])

    def test_image_limits_and_rectangles(self):
        with self.assertRaises(ValueError):
            c.load_image(b'not an image')
        rectangle = cover(400, 200)
        # Texture now squares rectangles (padding by default) instead of refusing them.
        _, squared = c.encode_image(rectangle, MESSAGE, 'texture-v1')
        self.assertEqual((squared['output'], squared['square']), ([2048, 2048], 'pad'))
        encoded, info = c.encode_image(rectangle, MESSAGE, 'png-lsb-v1')
        self.assertEqual(info['output'], [400, 200])
        self.assertEqual(c.inspect_image(encoded, methods=['png-lsb-v1'])['matches'][0]['message'], MESSAGE)


class APITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app, base_url='http://localhost').__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.client.__exit__(None, None, None)

    def test_upload_check_create(self):
        client = self.client
        image = cover()
        encoded = client.post('/v1/encode', files={'image':('cover.png', image, 'image/png')}, data={'message':MESSAGE,'method':'png-lsb-v1'})
        self.assertEqual(encoded.status_code, 200, encoded.text[:200] if encoded.status_code!=200 else '')
        self.assertEqual(encoded.headers['x-watermark-verified'], 'true')
        report = client.post('/v1/check', files={'image':('encoded.png', encoded.content, 'image/png')}).json()
        self.assertEqual(report['status'], 'decoded')
        self.assertEqual(report['matches'][0]['message'], MESSAGE)
        uploaded = client.post('/v1/images', files={'image':('encoded.png', encoded.content, 'image/png')}).json()
        inspected = client.post('/v1/inspect', json={'image_id':uploaded['image_id']})
        self.assertEqual(inspected.json()['matches'][0]['message'], MESSAGE)
        self.assertEqual(inspected.headers['cache-control'], 'no-store')
        client.delete('/v1/images/'+uploaded['image_id'])
        self.assertEqual(client.post('/v1/inspect', json={'image_id':uploaded['image_id']}).status_code, 422)

    def test_request_boundaries(self):
        client = self.client
        self.assertEqual(client.post('/v1/check', files={'image':('bad.png',b'bad')}).status_code,422)
        self.assertEqual(client.post('/v1/images', headers={'Origin':'https://unrelated.example'}, files={'image':('x.png',cover())}).status_code,403)
        self.assertEqual(client.get('/health',headers={'Host':'unrelated.example'}).status_code,400)
        schema=client.get('/openapi.json').json()
        self.assertIn('/v1/check',schema['paths'])
        self.assertEqual(client.get('/').status_code,200)

    def test_empty_message_and_http_backpressure(self):
        for data in ({'method': 'png-lsb-v1'}, {'method': 'png-lsb-v1', 'message': ''}):
            response = self.client.post('/v1/encode', files={'image': ('cover.png', cover())}, data=data)
            self.assertEqual(response.status_code, 422)
            self.assertEqual(response.json(), {'detail': 'Message must not be empty.'})
        # HTTP keeps its immediate 429 instead of waiting behind MCP work.
        with patch.object(service, 'LIMIT', threading.BoundedSemaphore(0)):
            response = self.client.post('/v1/check', files={'image': ('cover.png', cover())})
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers['retry-after'], '5')

    def test_empty_password_form_is_public(self):
        response = self.client.post('/v1/encode', files={'image': ('cover.png', cover())},
                                    data={'message': MESSAGE, 'method': 'png-lsb-v1', 'password': ''})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['x-watermark-encrypted'], 'false')

    def test_store_expiry(self):
        store=service.ImageStore(ttl=-1)
        info=store.put(cover())
        with self.assertRaises(ValueError):
            store.get(info['image_id'])


class MCPTests(unittest.IsolatedAsyncioTestCase):
    def assert_tool_error(self, result, code):
        self.assertTrue(result.is_error)
        text = '\n'.join(item.text for item in result.content if item.type == 'text')
        self.assertIn(code + ':', text)
        self.assertIsNone(result.structured_content)
        return text

    async def test_tools_and_structured_result(self):
        store=service.ImageStore()
        encoded,_=c.encode_image(cover(),MESSAGE,'png-lsb-v1')
        image_id=store.put(encoded)['image_id']
        async with Client(create_mcp(store), raise_exceptions=True) as client:
            listed=await client.list_tools()
            names={tool.name for tool in listed.tools}
            self.assertEqual(names,{'list_methods','inspect_image'})
            result=await client.call_tool('inspect_image',{'image_id':image_id})
            self.assertEqual(result.structured_content['status'],'decoded')
            self.assertEqual(result.structured_content['matches'][0]['message'],MESSAGE)

    async def test_local_file_root(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            encoded,_=c.encode_image(cover(),MESSAGE,'png-lsb-v1')
            (root/'image.png').write_bytes(encoded)
            async with Client(create_mcp(local_root=root),raise_exceptions=False) as client:
                self.assertEqual({t.name for t in (await client.list_tools()).tools},
                                 {'list_methods', 'inspect_file'})
                good=await client.call_tool('inspect_file',{'path':'image.png'})
                self.assertEqual(good.structured_content['status'],'decoded')
                outside = Path(__file__).resolve()
                (root / 'outside.png').symlink_to(outside)
                errors = []
                for path in ('missing.png', str(outside), 'outside.png'):
                    bad = await client.call_tool('inspect_file', {'path': path})
                    errors.append(self.assert_tool_error(bad, 'file_unavailable'))
                self.assertEqual(len(set(errors)), 1)
                self.assertNotIn(str(outside), errors[0])
                (root / 'bad.png').write_bytes(b'not an image')
                bad = await client.call_tool('inspect_file', {'path': 'bad.png'})
                self.assertIn('could not be read', self.assert_tool_error(bad, 'invalid_input'))

    async def test_handle_password_and_busy_errors_are_actionable(self):
        store = service.ImageStore()
        image_id = store.put(cover())['image_id']
        async with Client(create_mcp(store, wait_timeout=.01)) as client:
            bad = await client.call_tool('inspect_image', {'image_id': 'unknown'})
            self.assertIn('Upload the image again', self.assert_tool_error(bad, 'invalid_image_id'))
            bad = await client.call_tool('inspect_image', {'image_id': image_id, 'password': ''})
            self.assertIn('Password must contain', self.assert_tool_error(bad, 'invalid_input'))
            for capacity in ('LIMIT', 'MCP_PENDING'):
                with patch.object(service, capacity, threading.BoundedSemaphore(0)):
                    bad = await client.call_tool('inspect_image', {'image_id': image_id})
                self.assertIn('Retry in 5 seconds', self.assert_tool_error(bad, 'server_busy'))
            # Errors/timeouts must release admission slots for later valid requests.
            good = await client.call_tool('inspect_image', {'image_id': image_id})
            self.assertEqual(good.structured_content['status'], 'no_supported_message_recovered')
            store.delete(image_id)
            bad = await client.call_tool('inspect_image', {'image_id': image_id})
            self.assert_tool_error(bad, 'invalid_image_id')

    async def test_five_parallel_inspections_complete_on_both_tool_sets(self):
        encoded, _ = c.encode_image(cover(), MESSAGE, 'png-lsb-v1')
        store = service.ImageStore()
        image_id = store.put(encoded)['image_id']
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'image.png').write_bytes(encoded)
            configurations = [
                (create_mcp(store), 'inspect_image', {'image_id': image_id}),
                (create_mcp(local_root=root), 'inspect_file', {'path': 'image.png'}),
            ]
            for server, name, arguments in configurations:
                async with Client(server, raise_exceptions=True) as client:
                    results = await asyncio.gather(*(client.call_tool(name, arguments) for _ in range(5)))
                    for result in results:
                        self.assertEqual(result.structured_content['status'], 'decoded')
                        self.assertEqual(result.structured_content['matches'][0]['message'], MESSAGE)
                        self.assertEqual(len(result.structured_content['attempts']), 4)


class AdmissionTests(unittest.TestCase):
    def test_queued_calls_preserve_two_worker_limit(self):
        # Hold the first two jobs while the third waits; it must not enter the decoder.
        from concurrent.futures import ThreadPoolExecutor
        release = threading.Event()
        entered = threading.Barrier(3)
        third_entered = threading.Event()

        def work(first):
            with service.processing_slot(wait_timeout=2):
                if first:
                    entered.wait(timeout=2)
                    self.assertTrue(release.wait(timeout=2))
                else:
                    third_entered.set()

        with ThreadPoolExecutor(max_workers=3) as pool:
            first = [pool.submit(work, True) for _ in range(2)]
            try:
                entered.wait(timeout=2)
                third = pool.submit(work, False)
                self.assertFalse(third_entered.wait(timeout=.05))
            finally:
                release.set()
            for future in first + [third]:
                future.result(timeout=2)
        self.assertTrue(third_entered.is_set())


class SealFingerprintTests(unittest.TestCase):
    def test_encode_report_carries_the_salted_seal_fingerprint(self):
        made, report = c.encode_image(cover(), 'yes', 'texture-v1')
        read = c.inspect_image(made)['matches'][0]
        self.assertEqual(report['seal_fingerprint'], read['seal_fingerprint'])
        self.assertTrue(read['seal_salted'])
        import hashlib
        self.assertNotEqual(report['seal_fingerprint'], hashlib.sha256(b'yes').hexdigest())


class LaterVersionTests(unittest.TestCase):
    def test_a_later_version_is_named_instead_of_no_message_found(self):
        for method in ('texture-v1', 'png-lsb-v1'):
            with self.subTest(method):
                picture = from_later_version(method)
                report = c.inspect_image(picture, 'any password')
                self.assertEqual(report['status'], 'made_with_newer_version')
                self.assertEqual([(m['method'], m['format_version']) for m in report['matches']], [(method, 3)])
                self.assertNotIn('message', report['matches'][0])
                self.assertIn('Update Pentimento', report['matches'][0]['hint'])
        small = io.BytesIO()
        Image.open(io.BytesIO(from_later_version())).resize((1280, 1280), Image.Resampling.LANCZOS).save(small, format='JPEG', quality=80)
        self.assertEqual(c.inspect_image(small.getvalue())['status'], 'made_with_newer_version')

    def test_version_0_is_still_no_message(self):
        self.assertEqual(c.inspect_image(from_later_version('png-lsb-v1', 0))['status'], 'no_supported_message_recovered')


if __name__=='__main__':
    unittest.main()


if __name__=='__main__':
    unittest.main()
