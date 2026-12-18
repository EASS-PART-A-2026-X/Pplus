"""Shared test doubles: a stub MCP server, a stub preview endpoint and scripted models."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx2
from fastmcp import FastMCP
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

from app.admission import Admission
from app.runner import Services
from app.scripted_model import function_model
from app.settings import Settings


def make_settings(**kw: Any) -> Settings:
    kw.setdefault("ai_mode", "test")
    kw.setdefault("progress_event", False)  # most tests count events exactly
    return Settings(preview_secret="psec", ai_service_secret="s3cret", **kw)


def build_server() -> tuple[FastMCP, list[dict[str, Any]]]:
    """Stub MCP: one read tool and two write tools carrying `label_he` meta."""
    calls: list[dict[str, Any]] = []
    server = FastMCP("stub")

    @server.tool(annotations={"readOnlyHint": True}, meta={"label_he": "מחפש פריטים"})
    async def search_items(query: str) -> str:
        """Search items."""
        calls.append({"tool": "search_items", "query": query})
        return json.dumps({"items": [query]})

    @server.tool(annotations={"readOnlyHint": False}, meta={"label_he": "מעדכן מלאי"})
    async def adjust_stock(item: str, qty: str) -> dict[str, Any]:
        """Adjust stock."""
        calls.append({"tool": "adjust_stock", "item": item})
        return {
            "ok": True,
            "document_number": "ADJ-7",
            "invalidates": ["stock", "items"],
        }

    @server.tool(annotations={"readOnlyHint": False}, meta={"label_he": "יוצר פריט"})
    async def create_item(name: str) -> dict[str, Any]:
        """Create item."""
        calls.append({"tool": "create_item", "name": name})
        return {"ok": True, "invalidates": ["items", "stock"]}

    @server.tool(annotations={"readOnlyHint": False}, meta={"label_he": "יוצר קטגוריה"})
    async def create_category(name: str) -> dict[str, Any]:
        """Create category (a write that does not post stock)."""
        calls.append({"tool": "create_category", "name": name})
        return {"ok": True, "invalidates": ["stock", "items"]}

    @server.tool(annotations={"readOnlyHint": False})
    async def create_receipt(post: bool = False) -> dict[str, Any]:
        """Create a receipt."""
        calls.append({"tool": "create_receipt", "post": post})
        return {"ok": True, "invalidates": ["documents"]}

    @server.tool(annotations={"readOnlyHint": False})
    async def create_shipment(post: bool = False) -> dict[str, Any]:
        """Create a shipment."""
        calls.append({"tool": "create_shipment", "post": post})
        return {"ok": True, "invalidates": ["documents"]}

    @server.tool(annotations={"readOnlyHint": False})
    async def update_item(is_active: bool | None = None) -> dict[str, Any]:
        """Update an item."""
        calls.append({"tool": "update_item", "is_active": is_active})
        return {"ok": True, "invalidates": ["items"]}

    @server.tool(annotations={"readOnlyHint": False}, meta={"label_he": "רושם מסמך"})
    async def post_document(document_id: str) -> dict[str, Any]:
        """Post a document."""
        calls.append({"tool": "post_document", "document_id": document_id})
        return {"ok": True, "invalidates": ["stock", "documents"]}

    @server.tool(annotations={"readOnlyHint": False})
    async def failing_write(name: str) -> dict[str, Any]:
        """A write that reports a business failure."""
        calls.append({"tool": "failing_write", "name": name})
        return {
            "ok": False,
            "error": {"code": "stock.negative", "message_he": "המלאי לא מספיק"},
            "invalidates": ["documents"],
        }

    return server, calls


@asynccontextmanager
async def mcp_transport(server: FastMCP) -> AsyncIterator[httpx2.AsyncBaseTransport]:
    app = server.http_app(path="/mcp")
    async with app.router.lifespan_context(app):
        yield httpx2.ASGITransport(app=app)


PREVIEW_OK: dict[str, Any] = {
    "title_he": "התאמת מלאי",
    "title_en": "Stock adjustment",
    "lines": [{"label_he": "כמות", "before": "1", "after": "5"}],
    "bound_versions": {"item-1": 3},
    "invalidates": ["stock"],
    "confirm_label_he": "אשר",
}


def preview_transport(seen: list[httpx2.Request] | None = None) -> httpx2.MockTransport:
    """Stub of the mcp-server preview endpoint: an item named `bad` is a 422."""

    def handler(request: httpx2.Request) -> httpx2.Response:
        if seen is not None:
            seen.append(request)
        body = json.loads(request.content)
        args = body["args"]
        if "bad" in (args.get("item"), args.get("name")):
            return httpx2.Response(
                422, json={"code": "assistant.preview_failed", "message_he": "פריט לא קיים"}
            )
        if "ghost" in (args.get("item"), args.get("name")):
            return httpx2.Response(
                422,
                json={
                    "code": "reference.search_first",
                    "message_he": "'ghost' is not a sku or an id",
                },
            )
        return httpx2.Response(200, json=PREVIEW_OK)

    return httpx2.MockTransport(handler)


def make_services(
    transport: httpx2.AsyncBaseTransport,
    model: FunctionModel,
    settings: Settings | None = None,
    preview: httpx2.AsyncBaseTransport | None = None,
    admission: Admission | None = None,
) -> Services:
    s = settings or make_settings()
    return Services(
        settings=s,
        mcp_transport=transport,
        preview_client=httpx2.AsyncClient(
            transport=preview or preview_transport(), trust_env=False
        ),
        model=model,
        admission=admission,  # type: ignore[arg-type]  # None: Services builds the default
    )


def scripted(
    *steps: list[tuple[str, dict[str, Any]]] | str,
    seen: list[list[ModelMessage]] | None = None,
) -> FunctionModel:
    """Model: call N emits steps[N] (tool calls, or text if a str); after the script, 'done'."""

    def fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        if seen is not None:
            seen.append(list(messages))
        n = sum(1 for m in messages if isinstance(m, ModelResponse))
        if n < len(steps):
            step = steps[n]
            if isinstance(step, str):
                return ModelResponse(parts=[TextPart(step)])
            return ModelResponse(
                parts=[
                    ToolCallPart(name, args, tool_call_id=f"c{n}_{i}")
                    for i, (name, args) in enumerate(step)
                ]
            )
        return ModelResponse(parts=[TextPart("done")])

    return function_model(fn)


def repeated_calls(name: str, n: int) -> list[list[tuple[str, dict[str, Any]]]]:
    """`n` model steps that each call `name` with fresh args."""
    return [[(name, {"query": str(i)})] for i in range(n)]
