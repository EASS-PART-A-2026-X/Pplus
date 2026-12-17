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
    assert norm("\u200fשקית") == norm("שקית")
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


async def test_item_by_id_sku_or_words_that_single_one_out(resolver: Resolver) -> None:
    assert (await resolver.item(BAG40))["sku"] == "BAG-75x90-40-HD"
    assert (await resolver.item("bag-75x90-40-hd"))["id"] == BAG40  # SKU, any case
    assert (await resolver.item("גליל ניילון"))["id"] == ROLL  # one match by name
    with pytest.raises(ToolError, match=r"matches several items.*BAG-75x90-28-LD"):
        await resolver.item("שקית אשפה")
    with pytest.raises(ToolError, match=r"matches no item.*search_items"):
        await resolver.item("קופסה")
    with pytest.raises(ToolError, match="item is missing"):
        await resolver.item("  ")


async def test_set_to_equal_to_on_hand_is_refused(resolver: Resolver) -> None:
    with pytest.raises(ToolError, match="nothing to change"):
        await resolver.plan_adjustment(BAG28, "set_to", Decimal(30), "carton", "damage", None)


async def test_set_to_computes_the_difference(resolver: Resolver) -> None:
    plan = await resolver.plan_adjustment(
        BAG28, "set_to", Decimal(28), "carton", "count_error", None
    )
    assert plan.delta_base == Decimal(-500)
    assert plan.after == Decimal(7000)


async def test_partner_by_exact_name_unique_words_or_id(resolver: Resolver) -> None:
    assert (await resolver.partner("supplier", "פלסטופק"))["name"] == "פלסטופק"
    assert (await resolver.partner("customer", "חולון"))["name"] == "עיריית חולון"
    with pytest.raises(ToolError, match=r"matches several customers"):
        await resolver.partner("customer", "ית")
    with pytest.raises(ToolError, match=r"no supplier is named.*search_partners"):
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


async def test_a_made_up_identifier_still_resolves_when_its_words_single_out_one_item(
    resolver: Resolver,
) -> None:
    assert (await resolver.item("bag_75x90_28"))["id"] == BAG28
    with pytest.raises(ToolError, match=r"matches several items"):
        await resolver.item("bag_75x90")


def test_word_matching_tolerates_prefixes_and_plurals() -> None:
    text = norm("שקית לצואת כלבים, מתכלה מתקן")
    for word in ("שקיות", "מתכלות", "המתקן", "מתקנים", "לכלבים"):
        assert Resolver._word_in(norm(word), text), word
    assert not Resolver._word_in(norm("קשירות"), text)


async def test_one_close_match_on_real_words_is_accepted_but_a_fuzzy_guess_is_not(
    resolver: Resolver,
) -> None:
    assert (await resolver.item("nylon 200x100"))["id"] == ROLL  # one word fits, one candidate
    with pytest.raises(ToolError, match="is not a sku"):
        await resolver.item("zzz qqq")  # no word fits anything


def test_numbers_match_only_as_whole_tokens() -> None:
    text = norm("BAG-120x140-80-LD שקית אשפה 120×140 ס״מ, 80 מיקרון")
    assert not Resolver._word_in("40", text)  # not inside 140 / 120x140
    assert not Resolver._word_in("14", text)
    assert Resolver._word_in("80", text)
    assert Resolver._word_in("120x140", text)
    assert not Resolver._word_in("120", text)  # a size is one token


async def test_a_number_the_item_lacks_is_a_different_item_not_a_close_match(
    resolver: Resolver,
) -> None:
    # "שקית 40": only the 40-micron bag has a 40 token (140 / 120x140 do not count)
    assert (await resolver.item("שקית 40"))["id"] == BAG40
    # "ניילון 100" is the 100-micron roll (a 100 token of its SKU); "ניילון 150" is no item here
    assert (await resolver.item("ניילון 100"))["id"] == ROLL
    with pytest.raises(ToolError, match="is not a sku"):
        await resolver.item("ניילון 150")


async def test_a_colour_or_size_the_user_gave_must_match_for_a_lone_close_match(
    resolver: Resolver,
) -> None:
    roll = await resolver.item(ROLL)
    assert Resolver.distinguishing_misses(roll, "nylon 200x100") == []  # only noise is unmatched
    assert Resolver.distinguishing_misses(roll, "nylon 300") == ["300"]
    with pytest.raises(ToolError, match="is not a sku"):
        await resolver.item("nylon 300")


def test_a_colour_the_item_lacks_is_a_distinguishing_miss() -> None:
    blue = {"sku": "BAG-60x70-25-BLUE", "name_he": "שקית אשפה 60×70 ס״מ, 25 מיקרון, כחולה"}
    assert Resolver.distinguishing_misses(blue, "שקית 60×70 אדומה") == [norm("אדומה")]
    assert Resolver.distinguishing_misses(blue, "שקית 60×70 כחולה") == []
    assert Resolver.distinguishing_misses(blue, "שקית 60×70 25 מיקרון") == []
    assert Resolver.distinguishing_misses(blue, "שקית 60×70 40 מיקרון") == ["40"]


async def test_a_unit_word_in_the_plural_resolves_after_the_text_is_folded(
    resolver: Resolver,
) -> None:
    item = await resolver.item(BAG28)
    assert (await resolver.unit(item, "קרטונים")).code == "carton"
    assert (await resolver.unit(item, "משטחים")).code == "pallet"
