"""The real server on a local port: authentication, page API and the MCP endpoint."""

import asyncio
import socket
import threading
import time

import httpx2
import pytest
import uvicorn
from mcp import Client
from mcp.client.streamable_http import streamable_http_client

from finserver.ledger import Ledger
from finserver.store import Store
from finserver.web import build_app

PASSWORD, TOKEN = "senha-de-teste-123456", "token-de-teste-123456"
AUTH = httpx2.BasicAuth("eu", PASSWORD)


@pytest.fixture
def server(tmp_path):
    ledger = Ledger(Store(tmp_path / "fin.db"))
    app = build_app(ledger, ui_password=PASSWORD, mcp_token=TOKEN, allowed_hosts=["127.0.0.1"])
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    uv = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    thread = threading.Thread(target=uv.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not uv.started:
        assert time.monotonic() < deadline
        time.sleep(0.02)
    yield f"http://127.0.0.1:{sock.getsockname()[1]}", ledger
    uv.should_exit = True
    thread.join(timeout=10)


def test_secrets_are_required_and_not_interchangeable(server):
    url, _ = server
    assert httpx2.get(f"{url}/health").status_code == 200
    for path in ("/", "/app.js", "/api/state"):
        assert httpx2.get(url + path).status_code == 401
        assert httpx2.get(url + path, headers={"Authorization": f"Bearer {TOKEN}"}).status_code == 401
        assert httpx2.get(url + path, auth=AUTH).status_code == 200
    assert httpx2.post(f"{url}/mcp", json={}).status_code == 401
    assert httpx2.post(f"{url}/mcp", json={}, auth=AUTH).status_code == 401
    assert httpx2.get(f"{url}/health", headers={"Host": "evil.example"}).status_code == 200
    assert httpx2.get(url, auth=AUTH, headers={"Host": "evil.example"}).status_code == 421
    assert httpx2.get(f"{url}/finserver/web.py", auth=AUTH).status_code == 404


def test_page_is_marked_and_writes_refuse_other_sites(server):
    url, ledger = server
    assert 'name="fin-backend" content="api"' in httpx2.get(url, auth=AUTH).text
    op = {"op": "addCat", "args": [{"type": "expense", "name": "Pets"}]}
    assert httpx2.post(f"{url}/api/op", json=op, auth=AUTH,
                       headers={"Origin": "http://evil.example"}).status_code == 403
    assert httpx2.post(f"{url}/api/op", content=b"{}", auth=AUTH,
                       headers={"Content-Type": "text/plain"}).status_code == 415
    assert httpx2.post(f"{url}/api/op", json={"op": "nada"}, auth=AUTH).status_code == 400
    assert ledger.state()["c"] == []
    done = httpx2.post(f"{url}/api/op", json=op, auth=AUTH, headers={"Origin": url})
    assert done.status_code == 200 and done.json()["c"][0]["name"] == "Pets"


def test_short_secrets_stop_the_server(tmp_path):
    with pytest.raises(ValueError):
        build_app(Ledger(Store(tmp_path / "f.db")), ui_password="curta", mcp_token=TOKEN,
                  allowed_hosts=["127.0.0.1"])


def test_mcp_with_the_official_client(server):
    url, ledger = server

    async def scenario():
        headers = {"Authorization": f"Bearer {TOKEN}"}
        async with (
            httpx2.AsyncClient(headers=headers) as http,
            Client(streamable_http_client(f"{url}/mcp", http_client=http)) as client,
        ):
            names = {t.name for t in (await client.list_tools()).tools}
            added = await client.call_tool("add_transaction", {
                "type": "expense", "amount": 49.9, "category": "Mercado",
                "description": "Feira"})
            refused = await client.call_tool("add_transaction", {
                "type": "expense", "amount": 1, "category": "Naves", "description": "x"})
            summary = await client.call_tool("month_summary", {})
            return names, added, refused, summary

    names, added, refused, summary = asyncio.run(scenario())
    assert names == {"month_summary", "list_transactions", "budget_status", "pending_bills",
                     "add_transaction", "set_paid", "delete_transaction", "set_budget"}
    assert not added.is_error and "R$ 49,90" in added.content[0].text
    assert refused.is_error and "categoria desconhecida" in refused.content[0].text
    assert "despesas R$ 49,90" in summary.content[0].text
    assert ledger.state()["tx"][0]["amount"] == 4990
