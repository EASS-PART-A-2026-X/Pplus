"""The chat assistant: conversations (JSON) and message turns (server-sent events)."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any
from uuid import UUID

from anyio.streams.memory import MemoryObjectReceiveStream
from fastapi import APIRouter, Depends, Request, Response
from sse_starlette import EventSourceResponse

from app.api.deps import (
    ActorDep,
    IdempotencyDep,
    IdempotencyKeyDep,
    SessionsDep,
    SettingsDep,
    TurnRunnerDep,
    UowDep,
    get_principal,
)
from app.api.v1.docs import KEYED, problems
from app.modules.assistant.schemas import (
    CancelOut,
    ConversationDetailOut,
    ConversationOut,
    DecisionsIn,
    FeedbackIn,
    FeedbackOut,
    MessageIn,
    RelayEvent,
    Replay,
)
from app.modules.assistant.service import AssistantService
from app.platform.db import UnitOfWork
from app.platform.ratelimit import require_rate_limit

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

router = APIRouter(prefix="/assistant", tags=["assistant"])


async def _user_key(request: Request) -> str:
    principal = await get_principal(request, request.app.state.settings)
    return f"{principal.tenant_id}:{principal.user_id}"


_turn_limit = Depends(
    require_rate_limit(
        "assistant.turn", capacity_attr="rate_limit_assistant_per_minute", key_builder=_user_key
    )
)

_STREAM_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}


@router.post(
    "/conversations",
    status_code=201,
    response_model=ConversationOut,
    summary="Start a conversation",
    description="Creates an empty conversation of the calling user. Requires `Idempotency-Key`.",
    responses=problems(*KEYED),
)
async def create_conversation(uow: UowDep, actor: ActorDep, idem: IdempotencyDep) -> Response:
    out = await AssistantService.create_conversation(uow, actor)
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"/api/v1/assistant/conversations/{out.id}"}
    )


@router.get(
    "/conversations",
    response_model=list[ConversationOut],
    summary="List recent conversations",
    description="The calling user's 20 most recently active conversations, newest first.",
)
async def list_conversations(uow: UowDep, actor: ActorDep) -> list[ConversationOut]:
    return await AssistantService.list_conversations(uow, actor)


@router.get(
    "/conversations/{conversation_id}",
    response_model=ConversationDetailOut,
    summary="Get a conversation",
    description=(
        "The text of the conversation's messages (never raw tool payloads) and its approval "
        "cards that are still pending."
    ),
    responses=problems(404),
)
async def get_conversation(
    conversation_id: UUID, uow: UowDep, actor: ActorDep, settings: SettingsDep
) -> ConversationDetailOut:
    out = await AssistantService.get_conversation(uow, actor, conversation_id)
    return out.model_copy(update={"mode": settings.ai_mode})


def _frame(event: RelayEvent) -> dict[str, str]:
    return {"event": event.event, "data": json.dumps(event.data, ensure_ascii=False)}


async def _relay(receive: MemoryObjectReceiveStream[RelayEvent]) -> AsyncIterator[dict[str, str]]:
    """The producer's events as SSE frames; leaving (a closed tab) just drops the receive end."""
    async with receive:
        async for event in receive:
            yield _frame(event)


async def _replay(final_event: dict[str, Any]) -> AsyncIterator[dict[str, str]]:
    yield _frame(RelayEvent(event=str(final_event["type"]), data=final_event))


_STREAM_RESPONSE: dict[int | str, dict[str, Any]] = {
    200: {
        "description": (
            "A `text/event-stream`. Events: `tool_start {tool, label_he}`, `tool_end {tool, ok}`, "
            "`text_delta {text}` (live answer text, not stored) and `queued {position}` (waiting "
            "for the model), then exactly one of `done {text, invalidates}`, "
            "`approval_required {actions}`, `cancelled {}` (the user stopped the turn) or "
            "`error {code, message_he, message_en}`. A repeated "
            "`Idempotency-Key` of a finished turn replays that last event alone."
        ),
        "content": {"text/event-stream": {"schema": {"type": "string"}}},
    }
}


@router.post(
    "/conversations/{conversation_id}/messages",
    response_class=EventSourceResponse,
    dependencies=[_turn_limit],
    summary="Send a message and stream the answer",
    description=(
        "Stores the message as a new turn and streams the assistant's progress and answer. "
        "The turn keeps running on the server if the client disconnects. Requires "
        "`Idempotency-Key`; one turn per conversation at a time (409 "
        "`assistant.turn_in_progress`); the daily message cap is 429 `assistant.daily_limit`. "
        "Send `Accept: text/event-stream`: the stream is then not gzip-compressed."
    ),
    responses={**_STREAM_RESPONSE, **problems(404, 409, 422, 428, 429)},
)
async def send_message(
    conversation_id: UUID,
    body: MessageIn,
    *,
    actor: ActorDep,
    key: IdempotencyKeyDep,
    sessions: SessionsDep,
    settings: SettingsDep,
    runner: TurnRunnerDep,
) -> EventSourceResponse:
    # A short transaction commits before the stream starts: no connection is held while the
    # model works.
    async with UnitOfWork(sessions, actor.principal.tenant_id) as uow:
        start = await AssistantService.start_turn(
            uow, actor, conversation_id, key, body, settings=settings
        )
    if isinstance(start, Replay):
        return EventSourceResponse(_replay(start.final_event), headers=_STREAM_HEADERS)
    return EventSourceResponse(_relay(runner.start(start)), headers=_STREAM_HEADERS)


@router.post(
    "/conversations/{conversation_id}/actions",
    response_class=EventSourceResponse,
    dependencies=[_turn_limit],
    summary="Decide the approval cards of a paused turn and stream the result",
    description=(
        "Applies the user's approve/deny decisions for **every** open action of one turn as a "
        "single batch: the actions are leased for 100 s and the assistant resumes, executing "
        "the approved writes. A partial batch is 422 `assistant.batch_incomplete`; a card "
        "older than its TTL is 409 `assistant.action_expired`; an action that is already "
        "decided or leased is 409 `assistant.action_not_pending`; a running turn is 409 "
        "`assistant.turn_in_progress`. After a failed resume the actions stay leased: retry "
        "with the same decisions and a new `Idempotency-Key` once the lease has lapsed (100 s "
        "after a timeout, about 120 s after a backend crash mid-resume). The same key replays the "
        "stored error, and with other decisions is 422 `idempotency.mismatch`. Requires "
        "`Idempotency-Key`; a repeated key of a finished batch replays its last event. "
        "Decision batches never count toward the daily cap. Send `Accept: text/event-stream`."
    ),
    responses={**_STREAM_RESPONSE, **problems(404, 409, 422, 428, 429)},
)
async def decide_actions(
    conversation_id: UUID,
    body: DecisionsIn,
    *,
    actor: ActorDep,
    key: IdempotencyKeyDep,
    sessions: SessionsDep,
    settings: SettingsDep,
    runner: TurnRunnerDep,
) -> EventSourceResponse:
    async with UnitOfWork(sessions, actor.principal.tenant_id) as uow:
        start = await AssistantService.start_decisions(
            uow, actor, conversation_id, key, body, settings=settings
        )
    if isinstance(start, Replay):
        return EventSourceResponse(_replay(start.final_event), headers=_STREAM_HEADERS)
    return EventSourceResponse(_relay(runner.start(start)), headers=_STREAM_HEADERS)


@router.post(
    "/conversations/{conversation_id}/cancel",
    response_model=CancelOut,
    summary="Stop the running answer",
    description=(
        "Stops the conversation's running message turn: its stream ends with a `cancelled` "
        "event and the turn is sealed, so the next message can be sent at once. Nothing is "
        "running: 200 `idle`. A decision batch (approved writes may be executing) is never "
        "stopped: 409 `assistant.cancel_not_allowed`. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def cancel_turn(
    conversation_id: UUID,
    *,
    uow: UowDep,
    actor: ActorDep,
    idem: IdempotencyDep,
    settings: SettingsDep,
    runner: TurnRunnerDep,
) -> Response:
    out, turn_ids = await AssistantService.cancel(uow, actor, conversation_id, settings=settings)

    async def stop_here() -> None:
        for turn_id in turn_ids:  # the producer of this process stops at once; others on their beat
            runner.cancel(turn_id)

    uow.after_commit(stop_here)
    return await idem.respond(uow, out, status_code=200)


@router.put(
    "/conversations/{conversation_id}/messages/{message_id}/feedback",
    response_model=FeedbackOut,
    summary="Rate an assistant answer",
    description=(
        "Stores the calling user's thumbs up/down (and an optional comment of up to 500 "
        "characters) on one assistant answer, replacing an earlier rating of the same answer. "
        "The answer's `prompt_version` and `model` are stored with it when known. "
        "404 `assistant.message_not_found` for anything that is not an answer of this "
        "conversation. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def put_feedback(
    conversation_id: UUID,
    message_id: UUID,
    body: FeedbackIn,
    *,
    uow: UowDep,
    actor: ActorDep,
    idem: IdempotencyDep,
) -> Response:
    out = await AssistantService.set_feedback(uow, actor, conversation_id, message_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.delete(
    "/conversations/{conversation_id}/messages/{message_id}/feedback",
    status_code=204,
    summary="Take back a rating",
    description="Removes the calling user's rating of the answer (204 also when there was none).",
    responses=problems(*KEYED, 404),
)
async def delete_feedback(
    conversation_id: UUID, message_id: UUID, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    await AssistantService.clear_feedback(uow, actor, conversation_id, message_id)
    return await idem.respond(uow, None, status_code=204)


@router.delete(
    "/conversations/{conversation_id}",
    status_code=204,
    summary="Delete a conversation",
    description=(
        "Permanently deletes the calling user's conversation with its messages, actions and "
        "feedback (an audit row records the deletion, without any text). 409 "
        "`assistant.turn_in_progress` while a turn streams or an approved action is executing. "
        "Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def delete_conversation(
    conversation_id: UUID,
    uow: UowDep,
    actor: ActorDep,
    idem: IdempotencyDep,
    settings: SettingsDep,
) -> Response:
    await AssistantService.delete_conversation(uow, actor, conversation_id, settings=settings)
    return await idem.respond(uow, None, status_code=204)
