# ruff: noqa: RUF001
from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal

import httpx
import pytest
from fastmcp.exceptions import ToolError

from app.backend import BackendClient
from app.resolve import Resolver, norm, x_variants
from tests.conftest import Responses
from tests.world import BAG28, BAG40, ROLL, world

Factory = Callable[[Responses], httpx.AsyncClient]


@pytest.fixture
def resolver(make_http: Factory) -> Resolver:
    return Resolver(BackendClient(make_http(world()), "t", None))


def test_norm_ignores_case_bidi_quotes_final_letters_and_the_multiplication_sign() -> None:
    assert norm("  75×90  ") == norm("75x90") == "75x90"
    assert norm("‏שקית") == norm("שקית")
    assert norm("ס״מ") == norm("סמ")
    assert norm("שלום ךםןףץ") == norm("שלומ כמנפצ")
    assert norm("Hello   World") == "hello world"


def test_x_variants_swap_the_sign_both_ways() -> None:
    assert x_variants("75×90") == ["75×90", "75x90"]
    assert x_variants("75x90 שחור") == ["75x90 שחור", "75×90 שחור"]
    assert x_variants("שקית") == ["שקית"]


@pytest.mark.parametrize(
    ("ref", "unit"),
    [
        ("carton", "carton"),
        ("קרטון", "carton"),
        ("קרטונים", "carton"),
        ("CARTONS", "carton"),
        ("גליל", "roll"),
        ("גלילים", "roll"),
        ("משטח", "pallet"),
        ("משטחים", "pallet"),
        ("יחידות", "unit"),
        ("יח׳", "unit"),
        ("pcs", "unit"),
        (None, "unit"),
        ("", "unit"),
    ],
)
async def test_unit_words(resolver: Resolver, ref: str | None, unit: str) -> None:
    item = await resolver.item(BAG28)
    assert (await resolver.unit(item, ref)).code == unit


async def test_unit_the_item_lacks_lists_the_ones_it_has(resolver: Resolver) -> None:
    roll = await resolver.item(ROLL)
    with pytest.raises(ToolError, match=r"carton.*not defined for NYL-200x100-100.*pallet"):
        await resolver.unit(roll, "carton")


async def test_unit_factors_come_from_the_item_not_from_the_name(resolver: Resolver) -> None:
    assert (await resolver.unit(await resolver.item(BAG28), "carton")).factor_to_base == 250
    assert (await resolver.unit(await resolver.item(BAG40), "carton")).factor_to_base == 200


async def test_item_by_id_sku_unique_name_or_candidates(resolver: Resolver) -> None:
    assert (await resolver.item(BAG40))["sku"] == "BAG-75x90-40-HD"
    assert (await resolver.item("bag-75x90-40-hd"))["id"] == BAG40  # SKU, any case
    assert (await resolver.item("גליל ניילון"))["id"] == ROLL  # one match by name
    with pytest.raises(ToolError, match="found 2 items"):
        await resolver.item("שקית אשפה")
    with pytest.raises(ToolError, match="no item matches"):
        await resolver.item("קופסה")
    with pytest.raises(ToolError, match="item is missing"):
        await resolver.item("  ")


async def test_partial_word_matches_are_never_taken_for_the_item(resolver: Resolver) -> None:
    with pytest.raises(ToolError, match="closest"):
        await resolver.item("שקית אשפה 75×90 ירוק")


async def test_set_to_equal_to_on_hand_is_refused(resolver: Resolver) -> None:
    with pytest.raises(ToolError, match="nothing to change"):
        await resolver.plan_adjustment(BAG28, "set_to", Decimal(30), "carton", "damage", None)


async def test_set_to_computes_the_difference(resolver: Resolver) -> None:
    plan = await resolver.plan_adjustment(
        BAG28, "set_to", Decimal(28), "carton", "count_error", None
    )
    assert plan.delta_base == Decimal(-500)
    assert plan.after == Decimal(7000)


async def test_partner_by_exact_or_unique_name_or_id(resolver: Resolver) -> None:
    assert (await resolver.partner("supplier", "פלסטופק"))["name"] == "פלסטופק"
    assert (await resolver.partner("customer", "חולון"))["name"] == "עיריית חולון"
    with pytest.raises(ToolError, match="found 2 customers"):
        await resolver.partner("customer", "ית")  # matches both customers
    with pytest.raises(ToolError, match="no supplier named"):
        await resolver.partner("supplier", "אחר")


async def test_location_by_name_code_or_error(resolver: Resolver) -> None:
    assert (await resolver.location("WH2"))["name"] == "מחסן צפון"
    with pytest.raises(ToolError, match="not found or ambiguous"):
        await resolver.location("מחסן")  # both names start with it, neither is exact


async def test_reason_synonyms(resolver: Resolver) -> None:
    assert (await resolver.reason("פחת"))["code"] == "shrinkage"
    assert (await resolver.reason("Damaged"))["code"] == "damage"
    assert (await resolver.reason("count error"))["code"] == "count_error"
    with pytest.raises(ToolError, match="Valid: shrinkage"):
        await resolver.reason("אחרת")
