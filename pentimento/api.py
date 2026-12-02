"""Local web application, OpenAPI HTTP endpoints, and optional MCP endpoint."""
from contextlib import asynccontextmanager
import os
from pathlib import Path
from urllib.parse import urlsplit
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, SecretStr
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.concurrency import run_in_threadpool
from mcp.server.transport_security import TransportSecuritySettings
from . import __version__, service
from .access import Access, RateLimited
from .codecs import MAX_UPLOAD, METHODS
from .envelope import MAX_RAW
from .mcp_server import create_mcp

ROOT = Path(__file__).resolve().parent.parent
TOKEN = os.getenv('WATERMARK_API_KEY', '')
# Optional revocable, rate-limited guest tokens (hashes only); see `python -m pentimento token`.
HOSTS = [h.strip() for h in os.getenv('WATERMARK_HOSTS', 'localhost,127.0.0.1').split(',') if h.strip()]
# Tailnet mode: behind Tailscale Serve, callers are identified by their Tailscale login instead of a token.
TAILNET = os.getenv('WATERMARK_TAILNET_ACCESS', '0') == '1'
REMOTE_HOSTS = [h for h in HOSTS if h not in ('localhost', '127.0.0.1')]
if TAILNET and any(not h.endswith('.ts.net') for h in REMOTE_HOSTS):
    raise RuntimeError('WATERMARK_TAILNET_ACCESS=1 requires every remote hostname to be a Tailscale .ts.net name.')
if REMOTE_HOSTS and not (TOKEN or TAILNET):
    raise RuntimeError('Set WATERMARK_API_KEY (or WATERMARK_TAILNET_ACCESS=1 behind Tailscale) when enabling a remote hostname.')
ACCESS = Access(TOKEN, os.getenv('WATERMARK_TOKENS_FILE') or None, tailnet=TAILNET,
                owner_logins=[login.strip() for login in os.getenv('WATERMARK_OWNER_LOGINS', '').split(',') if login.strip()])
MCP_ENABLED = os.getenv('WATERMARK_ENABLE_MCP', '1') == '1'
server = create_mcp(service.STORE)
mcp_app = server.streamable_http_app(stateless_http=True, json_response=True,
    transport_security=TransportSecuritySettings(
        allowed_hosts=[value for h in HOSTS for value in (h, h + ':*')],
        allowed_origins=[value for h in HOSTS for value in ('http://' + h + ':*', 'https://' + h, 'https://' + h + ':*')])) if MCP_ENABLED else None


@asynccontextmanager
async def lifespan(app):
    await run_in_threadpool(service.POOL.start)
    if MCP_ENABLED:
        async with server.session_manager.run():
            yield
    else:
        yield


app = FastAPI(title='Pentimento', version=__version__, lifespan=lifespan,
              docs_url=None, redoc_url=None,
              description='Upload an image and check all supported message formats. Public encoding is the default; password encryption is optional.')
app.add_middleware(TrustedHostMiddleware, allowed_hosts=HOSTS)


@app.middleware('http')
async def boundaries(request: Request, call_next):
    protected = request.url.path.startswith(('/v1/', '/mcp'))
    caller = None
    if protected and ACCESS.required:
        caller = ACCESS.identify(request.headers.get('authorization'),
                                 request.headers.get('tailscale-user-login'),
                                 request.headers.get('x-forwarded-for'))
        if caller is None:
            return JSONResponse({'detail': 'API access token required.'}, status_code=401)
    origin = request.headers.get('origin')
    if origin and request.method not in ('GET', 'HEAD'):
        try:
            parsed = urlsplit(origin)
            origin_ok = parsed.netloc == request.headers.get('host') and parsed.scheme in ('http', 'https')
        except ValueError:
            origin_ok = False
        if not origin_ok:
            return JSONResponse({'detail': 'Cross-origin requests are not enabled.'}, status_code=403)
    if request.method == 'POST':
        try:
            length = int(request.headers.get('content-length', '-1'))
        except ValueError:
            length = -1
        if length < 0:
            return JSONResponse({'detail': 'Content-Length is required.'}, status_code=411)
        if length > MAX_UPLOAD + 128 * 1024:
            return JSONResponse({'detail': 'Request is too large.'}, status_code=413)
    # Guests get a per-minute budget and one request at a time; the owner key is unlimited.
    limited = caller is not None and request.method == 'POST'
    if limited:
        try:
            ACCESS.begin(caller)
        except RateLimited as exc:
            return JSONResponse({'detail': str(exc)}, status_code=429, headers={'Retry-After': str(exc.retry_after)})
    try:
        response = await call_next(request)
    finally:
        if limited:
            ACCESS.end(caller)
    if protected:
        response.headers['Cache-Control'] = 'no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['Referrer-Policy'] = 'no-referrer'
    response.headers['Content-Security-Policy'] = "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'"
    return response


@app.exception_handler(service.BusyError)
async def busy_error(request, exc):
    return JSONResponse({'detail': str(exc)}, status_code=429, headers={'Retry-After': '5'})


@app.exception_handler(ValueError)
async def value_error(request, exc):
    return JSONResponse({'detail': str(exc)}, status_code=422)


@app.exception_handler(RequestValidationError)
async def validation_error(request, exc):
    if request.url.path == '/v1/encode' and any(
        error['loc'] == ('body', 'message') and error['type'] == 'missing'
        for error in exc.errors()
    ):
        return JSONResponse({'detail': 'Message must not be empty.'}, status_code=422)
    return await request_validation_exception_handler(request, exc)


async def uploaded(file):
    data = await file.read(MAX_UPLOAD + 1)
    await file.close()
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, 'Image exceeds 15 MiB.')
    return data


async def message_text(message, message_utf8):
    if message_utf8 is not None:
        try:
            if message is not None:
                raise ValueError('Provide either message or message_utf8, not both.')
            raw = await message_utf8.read(MAX_RAW + 1)
        finally:
            await message_utf8.close()
        if len(raw) > MAX_RAW:
            raise ValueError('Message exceeds 65,535 UTF-8 bytes.')
        try:
            message = raw.decode('utf-8')
        except UnicodeDecodeError as exc:
            raise ValueError('Message file must contain valid UTF-8 text.') from exc
    if message is None or message == '':
        raise ValueError('Message must not be empty.')
    return message


@app.get('/health')
def health():
    return {'status': 'ok', 'version': __version__, 'mcp_enabled': MCP_ENABLED}


@app.get('/v1/methods')
def methods():
    return {'methods': METHODS}


@app.post('/v1/check')
async def check_image(image: UploadFile = File(...), password: str | None = Form(None)):
    """Upload a picture and try every supported decoder. No method hint is needed."""
    return await run_in_threadpool(service.inspect, await uploaded(image), password)


@app.post('/v1/images')
async def upload_image(image: UploadFile = File(...)):
    """Upload an image for MCP inspection; returns a random handle valid for ten minutes."""
    return await run_in_threadpool(service.STORE.put, await uploaded(image))


class InspectRequest(BaseModel):
    image_id: str = Field(min_length=16, max_length=128)
    password: SecretStr | None = None


@app.post('/v1/inspect')
def inspect_uploaded(body: InspectRequest):
    password = body.password.get_secret_value() if body.password is not None else None
    return service.inspect(service.STORE.get(body.image_id), password)


@app.delete('/v1/images/{image_id}')
def forget_image(image_id: str):
    service.STORE.delete(image_id)
    return {'deleted': True}


@app.post('/v1/encode', response_class=Response, responses={200: {'content': {'image/png': {}}, 'description': 'PNG whose message was decoded and verified before return.'}})
async def encode_image(image: UploadFile = File(...), message: str | None = Form(None),
                       method: str = Form('texture-v1'), password: str | None = Form(None),
                       preserve_metadata: bool = Form(False), message_utf8: UploadFile | None = File(None),
                       square: str = Form('pad')):
    """Create a verified PNG. Use message_utf8 to avoid browser form newline conversion.
    For texture-v1, a rectangular picture is made square: square=pad (default) keeps all of it, square=crop keeps the centre."""
    message = await message_text(message, message_utf8)
    encoded, report = await run_in_threadpool(service.encode, await uploaded(image), message, method, password,
                                              preserve_metadata=preserve_metadata, square=square)
    return Response(encoded, media_type='image/png', headers={
        'Content-Disposition': 'attachment; filename="watermarked.png"',
        'X-Watermark-Method': report['method'], 'X-Watermark-Verified': 'true',
        'X-Watermark-Encrypted': str(report['encrypted']).lower(),
        'X-Watermark-Metadata': report['metadata'], 'X-Watermark-Square': report['square']})


@app.get('/')
def index():
    return FileResponse(ROOT / 'web/index.html')


@app.get('/llms.txt', response_class=FileResponse)
def agent_index():
    return FileResponse(ROOT / 'docs/llms.txt', media_type='text/plain')


app.mount('/assets', StaticFiles(directory=ROOT / 'web'), name='assets')
if MCP_ENABLED:
    app.mount('/', mcp_app)
