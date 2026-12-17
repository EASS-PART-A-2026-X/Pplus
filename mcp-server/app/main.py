from __future__ import annotations

from fastmcp import FastMCP
from starlette.requests import Request
from starlette.responses import JSONResponse

mcp = FastMCP("pplus")


@mcp.custom_route("/health", methods=["GET"])
async def health(_request: Request) -> JSONResponse:
    return JSONResponse({"status": "ok"})


from app import (  # noqa: E402,F401  (import registers the tools on `mcp`)
    preview,
    preview_more,
    tools_read,
    tools_read_more,
    tools_write,
    tools_write_more,
)

mcp.custom_route("/internal/preview", methods=["POST"])(preview.preview_route)

# Stateless: no MCP session state is shared between requests or tenants.
app = mcp.http_app(path="/mcp", stateless_http=True)
