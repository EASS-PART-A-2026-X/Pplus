"""The router across turns through the runner: what a paused turn and a follow-up are offered."""

from __future__ import annotations

from app import metrics
from app.runner import resume_turn, run_turn
from app.schemas import ApprovalRequired, ChatRequest, Done, PageContext
from tests.stubs import make_services, mcp_transport
from tests.test_router_agent import Recorder, grouped_server
from tests.test_runner import chat, collect, decision, resume_req


async def test_a_group_that_came_from_the_page_is_still_offered_after_resume() -> None:
    """Review I2: the resume has no message keywords and no page, yet must see the same tools."""
    rec = Recorder([("adjust_stock", {"q": "x"})], [("post_document", {"q": "y"})])
    async with mcp_transport(grouped_server()) as t:
        services = make_services(t, rec.model())
        req = ChatRequest(
            history=[], message="שלום", token="tok", page=PageContext(route="/receipts")
        )
        paused = (await collect(run_turn(req, services)))[0]
        assert isinstance(paused, ApprovalRequired)
        proposing = rec.offered[0]
        assert {"post_document", "create_receipt", "adjust_stock"} <= set(proposing)
        cid = paused.actions[0].tool_call_id
        events = await collect(
            resume_turn(resume_req(paused.new_messages, [decision(cid)]), services)
        )
    assert rec.offered[1] == proposing  # the resume's first model call
    assert isinstance(events[-1], ApprovalRequired)  # the model proposed post_document next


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


async def test_a_bare_stock_request_after_a_receipt_conversation_is_offered_adjust_stock() -> None:
    """Review R1: the receipt turn's groups are carried one turn, but must not crowd out the
    default pair for a message with its own stock words ("תוריד 5 שקיות מהמלאי")."""
    rec = Recorder()
    async with mcp_transport(grouped_server()) as t:
        services = make_services(t, rec.model())
        first = (await collect(run_turn(chat("פתח קבלה מהספק"), services)))[-1]
        assert isinstance(first, Done)
        second = ChatRequest(
            history=first.new_messages, message="תוריד 5 שקיות מהמלאי", token="tok"
        )
        await collect(run_turn(second, services))
    assert "adjust_stock" in rec.offered[1]


async def test_an_unused_topic_is_carried_for_one_turn_only() -> None:
    rec = Recorder()
    async with mcp_transport(grouped_server()) as t:
        services = make_services(t, rec.model())
        history: list[dict[str, object]] = []
        for message in ("הוסף לקוח חדש", "תודה", "תודה רבה"):
            done = (
                await collect(
                    run_turn(ChatRequest(history=history, message=message, token="t"), services)
                )
            )[-1]
            assert isinstance(done, Done)
            history = [*history, *done.new_messages]
    assert "create_customer" in rec.offered[0]  # the keyword
    assert "create_customer" in rec.offered[1]  # carried one turn (a short follow-up)
    assert "create_customer" not in rec.offered[2]  # then gone: never used, never re-carried


async def test_a_resume_hands_on_what_the_paused_turn_picked_for_itself() -> None:
    """Review R3: the default pair of the proposing turn must not turn into a carried topic."""
    rec = Recorder([("adjust_stock", {"q": "x"})])
    async with mcp_transport(grouped_server()) as t:
        services = make_services(t, rec.model())
        paused = (await collect(run_turn(chat("שלום"), services)))[0]
        assert isinstance(paused, ApprovalRequired)
        cid = paused.actions[0].tool_call_id
        events = await collect(
            resume_turn(resume_req(paused.new_messages, [decision(cid)]), services)
        )
        done = events[-1]
        assert isinstance(done, Done)
        follow = ChatRequest(
            history=[*paused.new_messages, *done.new_messages], message="תודה", token="t"
        )
        await collect(run_turn(follow, services))
    # "שלום" matched nothing, so nothing was carried; only the default pair is offered again
    assert "create_customer" not in rec.offered[-1]


async def test_a_resume_without_a_stamp_is_counted_and_still_offers_the_proposed_tool() -> None:
    rec = Recorder([("adjust_stock", {"q": "x"})])
    async with mcp_transport(grouped_server()) as t:
        services = make_services(t, rec.model())
        paused = (await collect(run_turn(chat("שלום"), services)))[0]
        assert isinstance(paused, ApprovalRequired)
        for message in paused.new_messages:
            message.pop("metadata", None)  # a backend that lost the field
        before = metrics.TOOL_RESUME_UNSTAMPED._value.get()
        cid = paused.actions[0].tool_call_id
        await collect(resume_turn(resume_req(paused.new_messages, [decision(cid)]), services))
    assert metrics.TOOL_RESUME_UNSTAMPED._value.get() == before + 1
    assert "adjust_stock" in rec.offered[1]
