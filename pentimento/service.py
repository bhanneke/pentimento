"""Shared operations and a bounded, short-lived image store for agent uploads."""
import secrets
from contextlib import contextmanager
import threading
import time
from .codecs import MAX_UPLOAD, METHODS, encode_image, image_size, inspect_image
from .workers import ProcessingError, WorkerPool

LIMIT = threading.BoundedSemaphore(2)
MCP_PENDING = threading.BoundedSemaphore(8)
# Image work runs in separate processes with a time and memory limit per job.
POOL = WorkerPool(size=2)


class BusyError(ValueError):
    pass


@contextmanager
def processing_slot(wait_timeout=0):
    # MCP may queue up to eight active/waiting calls; HTTP stays fail-fast.
    queued = wait_timeout > 0
    if queued and not MCP_PENDING.acquire(blocking=False):
        raise BusyError('Image processing queue is full. Retry in 5 seconds.')
    acquired = False
    try:
        acquired = LIMIT.acquire(timeout=wait_timeout)
        if not acquired:
            raise BusyError('Image processing is busy. Retry in 5 seconds.')
        yield
    finally:
        if acquired:
            LIMIT.release()
        if queued:
            MCP_PENDING.release()


def inspect(data, password=None, *, wait_timeout=0):
    with processing_slot(wait_timeout):
        return POOL.run(inspect_image, data, password)


def encode(data, message, method, password=None, *, preserve_metadata=False, square='pad'):
    with processing_slot():
        return POOL.run(encode_image, data, message, method, password, preserve_metadata=preserve_metadata, square=square)


class ImageStore:
    def __init__(self, ttl=600, capacity=128 * 1024 * 1024):
        self.ttl, self.capacity = ttl, capacity
        self.items = {}
        self.lock = threading.Lock()

    def _prune(self):
        now = time.monotonic()
        self.items = {key: value for key, value in self.items.items() if value[0] > now}

    def put(self, data):
        # Full validation decodes the image, so it shares the fail-fast CPU limit.
        with processing_slot():
            width, height = POOL.run(image_size, data)
        with self.lock:
            self._prune()
            if sum(len(value[1]) for value in self.items.values()) + len(data) > self.capacity:
                raise BusyError('Temporary upload storage is full. Retry after images expire.')
            image_id = secrets.token_urlsafe(24)
            self.items[image_id] = (time.monotonic() + self.ttl, data)
        return {'image_id': image_id, 'expires_in_seconds': self.ttl,
                'width': width, 'height': height}

    def get(self, image_id):
        with self.lock:
            self._prune()
            if image_id not in self.items:
                raise ValueError('Unknown or expired image_id. Upload the image again.')
            return self.items[image_id][1]

    def delete(self, image_id):
        with self.lock:
            self.items.pop(image_id, None)


STORE = ImageStore()
