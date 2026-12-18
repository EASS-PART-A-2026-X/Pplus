"""The router across turns through the runner: what a paused turn and a follow-up are offered."""

from __future__ import annotations

from app.runner import resume_turn, run_turn
from app.schemas import ApprovalRequired, ChatRequest, Done, PageContext
from tests.stubs import make_services, mcp_transport
from tests.test_router_agent import Recorder, grouped_server
from tests.test_runner import chat, collect, decision, resume_req


async def test_a_default_routed_proposal_is_still_offered_create_receipt_after_resume() -> None:
    """Review I2: nothing matched the message ("שלום"), so `documents` came from the default pair;
    the resume has no message keywords and no page, yet must see the same tools."""
    rec = Recorder([("adjust_stock", {"q": "x"})], [("create_receipt", {"q": "y"})])
    async with mcp_transport(grouped_server()) as t:
        services = make_services(t, rec.model())
        paused = (await collect(run_turn(chat("שלום"), services)))[0]
        assert isinstance(paused, ApprovalRequired)
        proposing = rec.offered[0]
        assert "create_receipt" in proposing
        cid = paused.actions[0].tool_call_id
        events = await collect(
            resume_turn(resume_req(paused.new_messages, [decision(cid)]), services)
        )
    assert rec.offered[1] == proposing  # the resume's first model call
    assert isinstance(events[-1], ApprovalRequired)  # the model proposed create_receipt next


async def test_a_page_only_group_is_kept_on_resume() -> None:
    rec = Recorder([("adjust_stock", {"q": "x"})])
    async with mcp_transport(grouped_server()) as t:
        services = make_services(t, rec.model())
        req = ChatRequest(
            history=[], message="שלום", token="tok", page=PageContext(route="/customers")
        )
        paused = (await collect(run_turn(req, services)))[0]
        assert isinstance(paused, ApprovalRequired)
        assert "create_customer" in rec.offered[0]
        cid = paused.actions[0].tool_call_id
        await collect(resume_turn(resume_req(paused.new_messages, [decision(cid)]), services))
    assert rec.offered[1] == rec.offered[0]


async def test_a_short_answer_to_a_clarifying_question_keeps_the_previous_group() -> None:
    """Review I4: "STR-50-23, ל-100" matches no keyword; `items` came from the turn before."""
    rec = Recorder()  # answers with text on every call
    async with mcp_transport(grouped_server()) as t:
        services = make_services(t, rec.model())
        first = (await collect(run_turn(chat("תעדכן את נקודת ההזמנה"), services)))[-1]
        assert isinstance(first, Done)
        assert "create_item" in rec.offered[0]
        history = first.new_messages
        second = ChatRequest(history=history, message="STR-50-23, ל-100", token="tok")
        await collect(run_turn(second, services))
    assert "create_item" in rec.offered[1]


async def test_without_a_previous_turn_a_bare_answer_gets_core_and_the_default_pair() -> None:
    rec = Recorder()
    async with mcp_transport(grouped_server()) as t:
        services = make_services(t, rec.model())
        await collect(run_turn(chat("STR-50-23, ל-100"), services))
    assert "create_item" not in rec.offered[0]
    assert "adjust_stock" in rec.offered[0]
