"""One ASGI app: the page, its API and the MCP endpoint, each behind its own secret.

The page uses HTTP Basic (a password the person types in the browser). MCP uses a Bearer token.
Only `/health` is open.
"""

from __future__ import annotations

import base64
import binascii
import hmac
import json
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, Response
from starlette.routing import Route

from finserver.ledger import Ledger
from finserver.mcp_tools import build_mcp
from finserver.records import Invalid

WEB_ROOT = Path(__file__).resolve().parent.parent
MARKER = '<meta name="fin-backend" content="api">'
MAX_BODY = 20 * 1024 * 1024
MIN_SECRET = 16
CSP = (
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; frame-ancestors 'none'"
)


def _same(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


class Guard:
    """Authentication, Host check and response headers, before anything else runs."""

    def __init__(
        self, app: Any, *, ui_password: str, mcp_token: str, allowed_hosts: list[str]
    ) -> None:
        self.app = app
        self.ui_password, self.mcp_token = ui_password, mcp_token
        self.allowed_hosts = {h.lower() for h in allowed_hosts}

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "lifespan":
            return await self.app(scope, receive, send)
        if scope["type"] != "http":
            return None
        headers = {k.decode("latin-1"): v.decode("latin-1") for k, v in scope["headers"]}
        path = scope["path"]
        if path != "/health":
            host = headers.get("host", "").lower()
            if host.rsplit(":", 1)[0] not in self.allowed_hosts and host not in self.allowed_hosts:
                return await Response("host not allowed", 421)(scope, receive, send)
            if path == "/mcp":
                if not _same(headers.get("authorization", ""), f"Bearer {self.mcp_token}"):
                    return await Response("unauthorized", 401)(scope, receive, send)
            elif not self._ui_ok(headers.get("authorization", "")):
                challenge = {"WWW-Authenticate": 'Basic realm="juniper-financial", charset="UTF-8"'}
                return await Response("unauthorized", 401, challenge)(scope, receive, send)

        async def secured(message: Any) -> None:
            if message["type"] == "http.response.start":
                message.setdefault("headers", [])
                message["headers"] = [
                    *message["headers"],
                    (b"x-content-type-options", b"nosniff"),
                    (b"referrer-policy", b"no-referrer"),
                    (b"cache-control", b"no-store"),
                    (b"content-security-policy", CSP.encode()),
                ]
            await send(message)

        return await self.app(scope, receive, secured)

    def _ui_ok(self, header: str) -> bool:
        scheme, _, value = header.partition(" ")
        if scheme.lower() != "basic":
            return False
        try:
            _, _, password = base64.b64decode(value).decode().partition(":")
        except (binascii.Error, UnicodeDecodeError):
            return False
        return _same(password, self.ui_password)


def build_app(
    ledger: Ledger, *, ui_password: str, mcp_token: str, allowed_hosts: list[str]
) -> Guard:
    for name, secret in (("a senha da tela", ui_password), ("o token do MCP", mcp_token)):
        if len(secret) < MIN_SECRET:
            raise ValueError(f"{name} precisa ter ao menos {MIN_SECRET} caracteres")

    async def health(_: Request) -> Response:
        return JSONResponse({"status": "ok"})

    async def index(_: Request) -> Response:
        page = (WEB_ROOT / "index.html").read_text(encoding="utf-8")
        head = '<meta charset="utf-8">'
        page = page.replace(head, head + MARKER, 1) if head in page else MARKER + page
        return HTMLResponse(page)

    def asset(name: str, media: str) -> Route:
        async def serve(_: Request) -> Response:
            return Response((WEB_ROOT / name).read_bytes(), media_type=media)

        return Route(f"/{name}", serve)

    async def state(_: Request) -> Response:
        return JSONResponse(ledger.state())

    async def operation(request: Request) -> Response:
        # A page from another site can make the browser send the saved password, but it cannot
        # send JSON without a preflight this server never approves; Origin is checked as well.
        origin = request.headers.get("origin")
        if origin and urlsplit(origin).netloc != request.headers.get("host"):
            return JSONResponse({"error": "origem não permitida"}, 403)
        if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
            return JSONResponse({"error": "envie JSON"}, 415)
        body = b""
        async for chunk in request.stream():
            body += chunk
            if len(body) > MAX_BODY:
                return JSONResponse({"error": "grande demais"}, 413)
        try:
            data = json.loads(body)
            ledger.apply(data["op"], list(data.get("args") or []))
        except Invalid as exc:
            return JSONResponse({"error": str(exc)}, 400)
        except (ValueError, KeyError, TypeError, AttributeError):
            return JSONResponse({"error": "pedido inválido"}, 400)
        return JSONResponse(ledger.state())

    security = TransportSecuritySettings(
        allowed_hosts=[h for host in allowed_hosts for h in (host, f"{host}:*")],
        allowed_origins=[],
    )
    app = build_mcp(ledger).streamable_http_app(
        stateless_http=True, json_response=True, transport_security=security
    )
    app.router.routes.extend([
        Route("/health", health),
        Route("/", index),
        Route("/index.html", index),
        asset("app.js", "text/javascript; charset=utf-8"),
        asset("style.css", "text/css; charset=utf-8"),
        Route("/api/state", state),
        Route("/api/op", operation, methods=["POST"]),
    ])
    return Guard(
        app, ui_password=ui_password, mcp_token=mcp_token, allowed_hosts=allowed_hosts
    )
