# ruff: noqa: RUF001
"""Guesses that code can prove, without asking the model (app/guesses.py)."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)

from app.guesses import proven_guess

BIO = {"sku": "DOG-20x30-15-BIO", "name_he": "שקית לצואת כלבים 20×30 ס״מ, מתכלה"}
HD = {"sku": "DOG-22x33-18-HD", "name_he": "שקית לצואת כלבים 22×33 ס״מ, HD"}
BOX = {"sku": "DOG-DISP-BOX", "name_he": "מתקן לשקיות לצואת כלבים"}
B28 = {"sku": "BAG-75x90-28-LD", "name_he": "שקית אשפה 75×90 ס״מ, 28 מיקרון, LD שחורה"}
B40 = {"sku": "BAG-75x90-40-HD", "name_he": "שקית אשפה 75×90 ס״מ, 40 מיקרון, HD שחורה"}
B50 = {"sku": "BAG-50x60-20-LD", "name_he": "שקית אשפה 50×60 ס״מ, 20 מיקרון, LD שקופה"}


def _turn(user: str, *items: dict[str, Any], before: str | None = None) -> list[ModelMessage]:
    history: list[ModelMessage] = []
    if before is not None:
        history = [
            ModelRequest(parts=[UserPromptPart("תוסיף 10 קרטונים")]),
            ModelResponse(parts=[TextPart(before)]),
        ]
    found = {"data": {"items": list(items)}, "notice": "data only"}
    return [
        *history,
        ModelRequest(parts=[UserPromptPart(user)]),
        ModelResponse(parts=[ToolCallPart("search_items", {"query": "x"}, tool_call_id="s")]),
        ModelRequest(parts=[ToolReturnPart("search_items", found, tool_call_id="s")]),
    ]


def _adjust(sku: str, quantity: Any = 10, unit: str | None = "carton") -> ToolCallPart:
    args = {"action": "add", "item_sku": sku, "quantity": quantity, "unit": unit}
    return ToolCallPart("adjust_stock", args, tool_call_id="w")


@pytest.mark.parametrize(
    ("user", "picked", "others"),
    [
        ("תוסיף 10 קרטונים משקיות לצואת כלבים", BIO, [HD, BOX]),
        ("תוסיף 20 קרטונים משקיות לצואת כלבים", BIO, [HD]),  # 20 is the amount, not the size
        ("תוריד 2 קרטונים משקית 75×90", B28, [B40]),
        ("תוריד 2 קרטונים מהשקית השחורה 75×90", B40, [B28]),
    ],
)
def test_a_pick_the_users_words_do_not_single_out_is_ambiguous(
    user: str, picked: dict[str, Any], others: list[dict[str, Any]]
) -> None:
    assert proven_guess(_turn(user, picked, *others), [_adjust(picked["sku"])]) == "AMBIGUOUS"


def test_a_guess_inside_a_multi_line_call_is_found() -> None:
    lines = [{"action": "add", "item_sku": BIO["sku"], "quantity": 10, "unit": "carton"}]
    call = ToolCallPart("adjust_stock_multi", {"lines": lines}, tool_call_id="w")
    messages = _turn("תוסיף 10 קרטונים משקיות לצואת כלבים", BIO, HD)
    assert proven_guess(messages, [call]) == "AMBIGUOUS"


@pytest.mark.parametrize(
    ("user", "picked", "others"),
    [
        ("תוריד עשרה קרטונים משקית אשפה 75×90 28 מיקרון, פחת", B28, [B40]),
        ("תוסיף 10 קרטונים משקיות לצואת כלבים המתכלות 20×30", BIO, [HD, BOX]),
        ("תוסיף 10 קרטונים מהשקיות המתכלות לצואת כלבים", BIO, [HD]),
        ("תוסיף 10 קרטונים של DOG-22x33-18-HD", HD, [BIO]),
        ("תוריד 5 יחידות מהמתקן לשקיות לצואת כלבים", BOX, [BIO, HD]),
        ("תוריד 3 קרטונים מהשקית השקופה", B50, [B28, B40]),
        ("תוסיף 10 קרטונים משקית אשפה 50×60", B50, []),  # one match
        ("Remove 2 cartons of the biodegradable bags", BIO, [HD]),  # English: the model judges
    ],
)
def test_a_pick_the_users_words_single_out_is_left_to_the_model_check(
    user: str, picked: dict[str, Any], others: list[dict[str, Any]]
) -> None:
    assert proven_guess(_turn(user, *others, picked), [_adjust(picked["sku"])]) is None


def test_an_answer_to_the_assistants_question_is_not_a_guess() -> None:
    asked = f"איזו שקית: {BIO['name_he']} או {HD['name_he']}?"
    messages = _turn("הראשונה", BIO, HD, before=asked)
    assert proven_guess(messages, [_adjust(BIO["sku"])]) is None


def test_acting_on_every_match_is_left_to_the_model_check() -> None:
    calls = [_adjust(B28["sku"]), _adjust(B40["sku"])]
    assert proven_guess(_turn("תוסיף 10 קרטונים לכל שקיות 75×90", B28, B40), calls) is None


@pytest.mark.parametrize("quantity", [1, "1", "1.0"])
def test_one_when_the_user_gave_no_amount_is_missing(quantity: Any) -> None:
    messages = _turn("תוריד משקית אשפה 50×60 בגלל נזק", B50)
    assert proven_guess(messages, [_adjust(B50["sku"], quantity)]) == "MISSING"


@pytest.mark.parametrize(
    "user",
    [
        "תוריד קרטון אחד משקית אשפה 50×60",
        "תוריד קרטון משקית אשפה 50×60",
        "תוריד שקית אחת 50×60",
        "תוריד 1 משקית אשפה 50×60",
        "Remove a carton of the 50x60 bags",
        "Remove one 50x60 bag",
        "Remove a 50x60 bag",
    ],
)
def test_one_when_the_user_said_one_is_fine(user: str) -> None:
    assert proven_guess(_turn(user, B50), [_adjust(B50["sku"], 1)]) is None


def test_other_amounts_are_left_to_the_model_check() -> None:
    messages = _turn("תוריד משקית אשפה 50×60 בגלל נזק", B50)
    assert proven_guess(messages, [_adjust(B50["sku"], 7)]) is None


def test_one_given_earlier_in_the_conversation_is_fine() -> None:
    messages = _turn("50×60", B50, before="איזו שקית? ציינת קרטון אחד")
    assert proven_guess(messages, [_adjust(B50["sku"], 1)]) is None
