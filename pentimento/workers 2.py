"""Isolated worker processes: a stuck or memory-hungry image job is stopped, not the server."""
import multiprocessing
import os
import resource
import sys
import threading
import time

TIMEOUT = float(os.getenv('WATERMARK_JOB_TIMEOUT', '30'))
MEMORY_MB = int(os.getenv('WATERMARK_WORKER_MEMORY_MB', '2048'))
EXIT_MEMORY = 86
# A worker whose peak memory ends a job above this share of the limit is replaced.
RECYCLE_SHARE = .75


class ProcessingError(ValueError):
    pass


def peak_bytes():
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak if sys.platform == 'darwin' else peak * 1024


def warm():
    from . import codecs  # noqa: F401  (numpy, Pillow and the decoders load once per worker)
    return os.getpid()


def _serve(conn, memory_bytes):
    # Peak RSS only grows, so crossing the limit once ends the worker.
    def watchdog():
        while True:
            if peak_bytes() > memory_bytes:
                os._exit(EXIT_MEMORY)
            time.sleep(.02)
    threading.Thread(target=watchdog, daemon=True).start()
    while True:
        try:
            func, args, kwargs = conn.recv()
        except (EOFError, OSError):
            return
        try:
            reply = (True, func(*args, **kwargs))
        except Exception as exc:
            reply = (False, exc)
        try:
            conn.send(reply + (peak_bytes(),))
        except Exception as exc:  # unpicklable result or exception
            conn.send((False, RuntimeError(f'{type(exc).__name__}: {exc}'), peak_bytes()))


class Worker:
    def __init__(self, context, memory_bytes):
        self.conn, child = context.Pipe()
        self.process = context.Process(target=_serve, args=(child, memory_bytes), daemon=True)
        self.process.start()
        child.close()

    def kill(self):
        self.process.kill()
        self.process.join(5)
        self.conn.close()


class WorkerPool:
    def __init__(self, size=2, timeout=TIMEOUT, memory_mb=MEMORY_MB):
        self.size, self.timeout = size, timeout
        self.memory_bytes = memory_mb * 1024 * 1024
        self.context = multiprocessing.get_context('spawn')
        self.idle, self.count = [], 0
        self.ready = threading.Condition()

    def start(self):
        """Start all workers and confirm each answers, so the first request pays no import cost."""
        workers = [self._acquire() for _ in range(self.size)]
        failed = []
        for worker in workers:
            try:
                worker.conn.send((warm, (), {}))
                ok = worker.conn.poll(max(self.timeout, 30)) and worker.conn.recv()[0]
            except (EOFError, OSError):
                ok = False
            (self._release(worker, healthy=True) if ok else failed.append(worker))
        for worker in failed:
            self._release(worker, healthy=False)
        if failed:
            raise ProcessingError('Image workers could not start.')

    def _acquire(self):
        with self.ready:
            while not self.idle and self.count >= self.size:
                self.ready.wait()
            if self.idle:
                return self.idle.pop()
            self.count += 1
        try:
            return Worker(self.context, self.memory_bytes)
        except BaseException:
            with self.ready:
                self.count -= 1
                self.ready.notify()
            raise

    def _release(self, worker, healthy):
        if not healthy:
            worker.kill()
        with self.ready:
            if healthy:
                self.idle.append(worker)
            else:
                self.count -= 1
            self.ready.notify()

    def run(self, func, *args, **kwargs):
        worker = self._acquire()
        healthy = False
        try:
            try:
                worker.conn.send((func, args, kwargs))
            except OSError as exc:  # the worker died before or while receiving the job
                raise ProcessingError('Image processing stopped unexpectedly. Try again or use another image.') from exc
            if not worker.conn.poll(self.timeout):
                raise ProcessingError('Image processing took too long and was stopped. Try a smaller image.')
            try:
                ok, value, peak = worker.conn.recv()
            except (EOFError, OSError):
                worker.process.join(5)
                if worker.process.exitcode == EXIT_MEMORY:
                    raise ProcessingError('Image processing needed too much memory and was stopped. Try a smaller image.')
                raise ProcessingError('Image processing stopped unexpectedly. Try again or use another image.')
            healthy = peak <= self.memory_bytes * RECYCLE_SHARE
            if not ok:
                raise value
            return value
        finally:
            self._release(worker, healthy)

    def close(self):
        with self.ready:
            workers, self.idle = self.idle, []
            self.count -= len(workers)
        for worker in workers:
            worker.kill()
