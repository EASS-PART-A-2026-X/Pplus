"""Spec Appendix C completeness (Task 5.1, D23): every code has Hebrew + English text, every
problem body carries `message_he`/`message_en`, and every code is asserted by some test."""

from __future__ import annotations

import ast
import re
from pathlib import Path

import httpx

from app.platform.messages import ERROR_ITEM_CODES, MESSAGES
from tests.helpers import HEBREW, assert_problem

SPEC = Path(__file__).resolve().parents[3] / "docs" / "specs" / "ex1-backend-spec.md"
TESTS_ROOT = Path(__file__).resolve().parents[1]

# The source of truth copied from spec Appendix C; `test_appendix_c_matches_spec` keeps it
# in step with the spec table.
APPENDIX_C: list[tuple[int, str]] = [
    (400, "request.malformed"),
    (404, "not_found"),
    (404, "capability.off"),
    (409, "version.conflict"),
    (409, "stock.busy"),
    (409, "idempotency.in_progress"),
    (409, "document.not_draft"),
    (409, "document.immutable"),
    (409, "document.already_reversed"),
    (409, "document.already_posted"),
    (409, "receipt.duplicate_external_ref"),
    (409, "item.in_use"),
    (409, "item.sku_locked"),
    (409, "category.in_use"),
    (409, "uom.in_use"),
    (409, "customer.in_use"),
    (409, "supplier.in_use"),
    (409, "adjustment_reason.in_use"),
    (409, "location.not_empty"),
    (409, "location.protected"),
    (409, "dock.taken"),
    (409, "vehicle.in_use"),
    (422, "location.not_internal"),
    (422, "location.inactive"),
    (422, "location.not_warehouse"),
    (422, "validation.failed"),
    (422, "dock.unknown"),
    (422, "document.kind_mismatch"),
    (422, "vehicle.inactive"),
    (422, "shipment.overweight"),
    (422, "shipment.over_capacity"),
    (422, "stock.negative"),
    (422, "uom.not_defined_for_item"),
    (422, "uom.cycle"),
    (422, "uom.parent_missing"),
    (422, "uom.base_missing"),
    (422, "uom.weight_not_countable"),
    (422, "uom.factor_invalid"),
    (422, "document.no_lines"),
    (422, "document.item_inactive"),
    (422, "document.partner_mismatch"),
    (422, "adjustment.reason_note_required"),
    (422, "adjustment.reason_unknown"),
    (422, "document.approval_required"),
    (422, "capability.dependency_missing"),
    (422, "capability.unknown"),
    (422, "idempotency.mismatch"),
    (401, "assistant.token_invalid"),
    (403, "assistant.scope_denied"),
    (503, "assistant.unavailable"),
    (409, "assistant.action_expired"),
    (409, "assistant.action_not_pending"),
    (422, "assistant.batch_incomplete"),
    (409, "assistant.turn_in_progress"),
    (429, "assistant.daily_limit"),
    (429, "rate_limit.exceeded"),
    (404, "assistant.conversation_not_found"),
    (404, "assistant.message_not_found"),
    (409, "assistant.cancel_not_allowed"),
    (428, "idempotency.required"),
    (401, "auth.invalid_credentials"),
    (401, "auth.unauthenticated"),
    (403, "auth.csrf_invalid"),
    (401, "auth.mfa_required"),
    (422, "auth.mfa_invalid"),
    (403, "auth.forbidden"),
    (409, "auth.last_admin"),
    (409, "auth.totp_already_enabled"),
    (409, "auth.totp_not_enrolled"),
    (404, "auth.reset_invalid"),
    (404, "invitation.invalid"),
    (409, "user.email_taken"),
    (503, "not_ready"),
    (500, "internal"),
]

# Sent only as an SSE `error` event mid-stream, never as problem+json (spec Appendix C,
# "Stream event codes (EX3)").
STREAM_CODES: frozenset[str] = frozenset(
    {
        "assistant.turn_limit",
        "assistant.model_unavailable",
        "assistant.busy",
        "assistant.model_mismatch",
    }
)


def spec_appendix_c() -> set[tuple[int, str]]:
    """(status, code) pairs parsed from the spec's Appendix C table (codes split on `·`)."""
    text = SPEC.read_text(encoding="utf-8")
    section = text.split("## Appendix C")[1].split("## Appendix D")[0]
    return {
        (int(status), code)
        for status, cell in re.findall(r"^\| (\d{3}) \| (.+?) \|", section, re.MULTILINE)
        for code in re.findall(r"`([a-z_.]+)`", cell)
    }


def asserted_stream_codes(path: Path) -> set[str]:
    """Code of every `assert_stream_error(events, "<code>")` call with a literal code."""
    found: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "assert_stream_error"
            and len(node.args) >= 2  # (events, code)
            and isinstance(code := node.args[1], ast.Constant)
            and isinstance(code.value, str)
        ):
            found.add(code.value)
    return found


def asserted_problem_codes(path: Path) -> set[tuple[int, str]]:
    """(status, code) of every `assert_problem(r, <int>, "<code>")` call with literal args."""
    found: set[tuple[int, str]] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "assert_problem"
            and len(node.args) >= 3  # (response, status, code)
            and isinstance(status := node.args[1], ast.Constant)
            and isinstance(code := node.args[2], ast.Constant)
            and isinstance(status.value, int)
            and isinstance(code.value, str)
        ):
            found.add((status.value, code.value))
    return found


def test_appendix_c_matches_spec() -> None:
    assert len(APPENDIX_C) == len(set(APPENDIX_C)) == 74
    assert spec_appendix_c() == set(APPENDIX_C)


def test_every_appendix_c_code_has_he_and_en_message() -> None:
    for code in [c for _, c in APPENDIX_C] + sorted(STREAM_CODES):
        he, en = MESSAGES[code]
        assert HEBREW.search(he), code
        assert en.strip() and not HEBREW.search(en), code


def test_error_item_codes_are_not_problem_codes() -> None:
    codes = {code for _, code in APPENDIX_C}
    assert ERROR_ITEM_CODES.isdisjoint(codes)
    assert set(MESSAGES) == codes | ERROR_ITEM_CODES | STREAM_CODES
    assert STREAM_CODES.isdisjoint(codes)


def test_every_appendix_c_code_is_asserted_through_the_api() -> None:
    """tests/integration/test_appendix_c.py triggers each code once (status included)."""
    module = TESTS_ROOT / "integration" / "test_appendix_c.py"
    assert asserted_problem_codes(module) == set(APPENDIX_C)
    assert asserted_stream_codes(module) == STREAM_CODES


def test_stream_codes_are_in_the_spec() -> None:
    text = SPEC.read_text(encoding="utf-8")
    section = text.split("Stream event codes (EX3)")[1].split("## Appendix D")[0]
    assert set(re.findall(r"`(assistant\.[a-z_]+)`", section)) == STREAM_CODES


async def test_problem_has_hebrew_message(client_nodb: httpx.AsyncClient) -> None:
    body = assert_problem(await client_nodb.get("/api/v1/nope"), 404, "not_found")
    assert body["message_he"] == MESSAGES["not_found"][0]
