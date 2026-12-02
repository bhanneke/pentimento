import os
import time
import unittest
from unittest.mock import patch
from mcp import Client
from pentimento import service
from pentimento.mcp_server import create_mcp
from pentimento.workers import ProcessingError, WorkerPool


# Jobs must be importable top-level functions: workers are spawned processes.
def add(a, b):
    return a + b


def slow(seconds):
    time.sleep(seconds)


def hog(megabytes):
    blocks = []
    for _ in range(megabytes):
        blocks.append(bytearray(1024 * 1024))  # zero-filled, so pages are touched
    return len(blocks)


def reject():
    raise ValueError('Exact message from the job.')


def crash():
    os._exit(3)


class WorkerPoolTests(unittest.TestCase):
    def setUp(self):
        self.pool = WorkerPool(size=1, timeout=3, memory_mb=400)

    def tearDown(self):
        self.pool.close()

    def test_results_and_errors_cross_the_process_boundary(self):
        self.assertEqual(self.pool.run(add, 2, b=3), 5)
        with self.assertRaisesRegex(ValueError, 'Exact message from the job.'):
            self.pool.run(reject)
        self.assertEqual(self.pool.run(add, 1, 1), 2)

    def test_timeout_stops_the_job_and_replaces_the_worker(self):
        self.pool.timeout = .5
        started = time.monotonic()
        with self.assertRaisesRegex(ProcessingError, 'took too long'):
            self.pool.run(slow, 30)
        self.assertLess(time.monotonic() - started, 5)
        self.pool.timeout = 10
        self.assertEqual(self.pool.run(add, 1, 2), 3)

    def test_memory_limit_stops_the_job(self):
        with self.assertRaisesRegex(ProcessingError, 'too much memory'):
            self.pool.run(hog, 2000)
        self.assertEqual(self.pool.run(hog, 10), 10)

    def test_crash_is_reported_and_recovered(self):
        with self.assertRaisesRegex(ProcessingError, 'stopped unexpectedly'):
            self.pool.run(crash)
        self.assertEqual(self.pool.run(add, 4, 4), 8)


class FailingPool:
    def run(self, *args, **kwargs):
        raise ProcessingError('Image processing took too long and was stopped. Try a smaller image.')


class ProcessingErrorMappingTests(unittest.IsolatedAsyncioTestCase):
    async def test_mcp_reports_processing_failed(self):
        store = service.ImageStore()
        store.items['h' * 32] = (time.monotonic() + 60, b'unused')
        with patch.object(service, 'POOL', FailingPool()):
            async with Client(create_mcp(store)) as client:
                result = await client.call_tool('inspect_image', {'image_id': 'h' * 32})
        self.assertTrue(result.is_error)
        text = '\n'.join(item.text for item in result.content if item.type == 'text')
        self.assertIn('processing_failed: Image processing took too long', text)


if __name__ == '__main__':
    unittest.main()
