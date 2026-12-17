# ruff: noqa: RUF001, RUF002, RUF003, E501  (Hebrew copy and the multiplication sign are intentional)
"""Resolve what the model says (SKU, name, unit word, reason word) to real backend entities.

The model supplies short human references instead of 36-character ids, and every ambiguity ends
in an explicit "found N candidates" error that tells it to ask the user, never to guess. The same
planning code serves the write tools and the approval previews, so a card shows exactly what the
tool will do.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Final
from uuid import UUID

from fastmcp.exceptions import ToolError

from app.backend import BackendClient, BackendError
from app.validation import dec_str, fail, validate_reorder_point

MAX_FETCH: Final = 200
MAX_CANDIDATES: Final = 6
_PREFIXES: Final = "הוכלבמש"  # Hebrew one-letter prefixes: the, and, like, to, in, from, that
MIN_PREFIXED: Final = 4
MIN_STEM: Final = 3
_NUMERIC: Final = re.compile(r"\d+(?:x\d+)*")
_TOKEN: Final = re.compile(r"\d+(?:x\d+)+|\d+|[^\W\d_]+")
MIN_WORD: Final = 2  # shorter words are noise in a search
MIN_WORDS: Final = 2  # one word has nothing to intersect
_MARKS = re.compile("[\u0591-\u05c7\u200e\u200f\u202a-\u202e\u2066-\u2069]")  # niqqud, bidi
_QUOTES = re.compile("[\"'\u05f3\u05f4`\u00b4\u2018\u2019\u201c\u201d]")
_SPACES = re.compile(r"\s+")
_X = re.compile(r"(?<=\d)\s*[x×*✕]\s*(?=\d)", re.IGNORECASE)
_FINALS = str.maketrans("ךםןףץ", "כמנפצ")
_PLURAL = re.compile(r"(ים|ות)$")
_PLURAL_NORM = re.compile(r"(ימ|ות)$")  # the same on text already folded by `norm`

# Words people use for the standard units (the stored names are abbreviations such as "יח׳").
_UNIT_WORDS: Final[dict[str, tuple[str, ...]]] = {
    "unit": ("יחידה", "יחידות", "יח", "יחי", "units", "unit", "pcs", "pc", "piece", "pieces"),
    "roll": ("גליל", "גלילים", "גלילי", "rolls", "roll"),
    "carton": ("קרטון", "קרטונים", "קרטוני", "cartons", "carton", "ctn", "box", "boxes"),
    "pallet": ("משטח", "משטחים", "פלטה", "פלטות", "pallets", "pallet"),
    "kg": ("קג", "קילו", "קילוגרם", "קילוגרמים", "kg", "kilo", "kilogram"),
}
_REASON_WORDS: Final[dict[str, tuple[str, ...]]] = {
    "shrinkage": ("פחת", "shrinkage", "loss"),
    "damage": ("נזק", "פגום", "שבור", "פגימה", "damage", "damaged", "broken"),
    "count_error": ("טעות ספירה", "ספירה", "ספירה שגויה", "count error", "miscount", "count"),
    "typing_error": ("טעות הקלדה", "הקלדה", "typing error", "typo"),
    "samples": ("דוגמאות", "דוגמה", "דוגמאות ללקוח", "samples", "sample"),
    "other": ("אחר", "other"),
}


_COLOURS: Final = [
    "שחור",
    "שחורה",
    "לבן",
    "לבנה",
    "שקוף",
    "שקופה",
    "כחול",
    "כחולה",
    "אדום",
    "אדומה",
    "ירוק",
    "ירוקה",
    "צהוב",
    "צהובה",
    "כתום",
    "כתומה",
    "black",
    "white",
    "clear",
    "transparent",
    "blue",
    "red",
    "green",
    "yellow",
    "orange",
]


PLAN_KEY: Final = "plan"


def fingerprint(**parts: Any) -> int:
    """A 52-bit digest of what a card shows (resolved ids, units, factors, base quantities).

    The preview binds it next to the entity versions; the tool recomputes it when the user has
    approved and refuses to run if anything it would do differs from what the card said.
    """
    blob = json.dumps(parts, sort_keys=True, default=str, ensure_ascii=False)
    return int(hashlib.sha256(blob.encode()).hexdigest()[:13], 16)


def lines_fingerprint(planned: list[PlannedLine]) -> list[list[str]]:
    return [
        [str(p.item["id"]), p.unit.code, str(p.unit.factor_to_base), str(p.qty)] for p in planned
    ]


def norm(text: str) -> str:
    """Case-, bidi-, niqqud-, quote- and final-letter-insensitive form used for comparisons."""
    out = unicodedata.normalize("NFC", text)
    out = _MARKS.sub("", out)
    out = _QUOTES.sub("", out).lower().translate(_FINALS)
    out = _X.sub("x", out.replace("×", "x"))
    return _SPACES.sub(" ", out).strip()


def x_variants(query: str) -> list[str]:
    """The query as typed, then with the multiplication sign swapped for ``x`` and back."""
    base = _SPACES.sub(" ", unicodedata.normalize("NFC", _MARKS.sub("", query))).strip()
    forms = [base, _X.sub("×", base), _X.sub("x", base)]
    return list(dict.fromkeys(f for f in forms if f))


def is_uuid(text: str) -> bool:
    try:
        UUID(text.strip())
    except ValueError:
        return False
    return True


def _names(rows: list[dict[str, Any]], key: str, limit: int = MAX_CANDIDATES) -> str:
    shown = [str(r[key]) for r in rows[:limit]]
    more = f" (+{len(rows) - limit} more)" if len(rows) > limit else ""
    return "; ".join(shown) + more


def candidates_error(
    kind_he: str, kind_en: str, ref: str, rows: list[dict[str, Any]], label: Any
) -> ToolError:
    listing = "; ".join(label(r) for r in rows[:MAX_CANDIDATES])
    return fail(
        f"נמצאו {len(rows)} {kind_he} שמתאימים ל-{ref!r}: {listing}. שאל את המשתמש למי הכוונה.",
        f"found {len(rows)} {kind_en} matching {ref!r}: {listing}. Ask the user which one.",
    )


@dataclass(frozen=True)
class UnitInfo:
    code: str
    name_he: str
    factor_to_base: Decimal


@dataclass(frozen=True)
class PlannedLine:
    item: dict[str, Any]
    unit: UnitInfo
    qty: Decimal
    base_unit: str

    @property
    def qty_base(self) -> Decimal:
        return self.qty * self.unit.factor_to_base


@dataclass(frozen=True)
class AdjustPlan:
    item: dict[str, Any]
    unit: UnitInfo
    base_unit: str
    on_hand: Decimal
    delta_base: Decimal
    reason: dict[str, Any]
    action: str
    quantity: Decimal

    @property
    def after(self) -> Decimal:
        return self.on_hand + self.delta_base

    def fingerprint(self) -> int:
        """Everything the card shows; a ``set_to`` also pins the stock it was computed from."""
        return fingerprint(
            tool="adjust_stock",
            item=str(self.item["id"]),
            unit=self.unit.code,
            factor=str(self.unit.factor_to_base),
            delta=str(self.delta_base),
            reason=str(self.reason["code"]),
            on_hand=str(self.on_hand) if self.action == "set_to" else None,
        )


class Resolver:
    """Per-request lookups over the backend REST API (GET only), memoised."""

    def __init__(self, backend: BackendClient) -> None:
        self.backend = backend
        self._items: dict[str, dict[str, Any]] = {}
        self._units: dict[str, list[UnitInfo]] = {}
        self._uoms: list[dict[str, Any]] | None = None
        self.some_words_matched = False  # of the last find_items: partial, but on real words

    # --- items ---------------------------------------------------------------------------

    async def _items_q(self, q: str) -> tuple[list[dict[str, Any]], bool]:
        page = await self.backend.get("/api/v1/items", {"q": q[:100], "limit": MAX_FETCH})
        return list(page["items"]), page.get("next_cursor") is not None

    @staticmethod
    def _word_in(word: str, text: str) -> bool:
        """The word is in the text, also without a Hebrew one-letter prefix (ה, ו, ב, ל, מ, ש...).

        A number matches only as a whole token (40 is not in 140 or 120x140); sizes such as
        75x90 are one token.
        """
        if _NUMERIC.fullmatch(word):
            return word in set(_TOKEN.findall(text))
        if word in text:
            return True
        bare = word[1:] if len(word) >= MIN_PREFIXED and word[0] in _PREFIXES else word
        forms = {word, bare}
        # שקיות -> שקי (שקית), מתקנימ -> מתקנ (מתקן)
        forms |= {_PLURAL_NORM.sub("", f) for f in (word, bare)}
        forms = {f for f in forms if len(f) >= MIN_STEM}
        return any(f in text for f in forms)

    @staticmethod
    def _strong(rows: list[dict[str, Any]], query: str) -> list[dict[str, Any]]:
        """Rows whose name/SKU contain every word of the query (the backend also returns fuzzy hits)."""
        words = [w for w in norm(query).split(" ") if w]
        if not words:
            return []
        out = []
        for r in rows:
            text = norm(f"{r['sku']} {r['name_he']} {r.get('name_en') or ''}")
            if all(Resolver._word_in(w, text) for w in words):
                out.append(r)
        return out

    @staticmethod
    def distinguishing_misses(row: dict[str, Any], query: str) -> list[str]:
        """Numbers and colours the user gave that the item does not have: a different item."""
        text = norm(f"{row['sku']} {row['name_he']} {row.get('name_en') or ''}")
        colours = {norm(c) for c in _COLOURS}
        out = []
        for word in (w for w in norm(query.replace("_", " ")).split(" ") if w):
            if Resolver._word_in(word, text):
                continue
            if _NUMERIC.fullmatch(word) or word in colours or word[1:] in colours:
                out.append(word)
        return out

    async def find_items(self, query: str) -> tuple[list[dict[str, Any]], bool, bool]:
        """Tolerant search: (rows, more_exist, partial).

        Tries the query as typed (and with x/× swapped); rows containing every word beat fuzzy
        hits. Then each word on its own, keeping the items that match the most words (``partial``).
        """
        query = query.replace(
            "_", " "
        )  # a made-up identifier such as bag_90x110 still carries words
        self.some_words_matched = False
        fuzzy: list[dict[str, Any]] = []
        for variant in x_variants(query):
            rows, more = await self._items_q(variant)
            strong = self._strong(rows, query)
            if strong:
                return strong, more, False
            fuzzy = fuzzy or rows
        words = [w for w in x_variants(query)[0].split(" ") if len(w) >= MIN_WORD or w.isdigit()]
        if len(words) >= MIN_WORDS:
            hits: dict[str, int] = {}
            by_id: dict[str, dict[str, Any]] = {}
            for word in words:
                seen: set[str] = set()
                bare = word[1:] if len(word) >= MIN_PREFIXED and word[0] in _PREFIXES else word
                stem = _PLURAL.sub("", bare)  # שקיות -> שקי: what the backend can find in שקית
                extra = [v for v in (bare, stem) if v != word and len(v) >= MIN_STEM]
                for variant in [*x_variants(word), *extra]:
                    rows, _ = await self._items_q(variant)
                    for row in self._strong(rows, word) or []:
                        if row["id"] not in seen:
                            seen.add(row["id"])
                            hits[row["id"]] = hits.get(row["id"], 0) + 1
                            by_id[row["id"]] = row
            if hits:
                self.some_words_matched = True
                best = max(hits.values())
                rows = [by_id[i] for i, n in hits.items() if n == best]
                return rows, False, best < len(words)
        return fuzzy, False, bool(fuzzy)

    async def item(self, ref: str) -> dict[str, Any]:
        """One item by id, exact SKU, or words that match exactly one item."""
        ref = ref.strip()
        if not ref:
            raise fail("חסר פריט", "item is missing")
        if is_uuid(ref):
            if ref not in self._items:
                try:
                    self._items[ref] = await self.backend.get(f"/api/v1/items/{ref}")
                except BackendError as exc:
                    if exc.status == 404:  # noqa: PLR2004
                        raise fail(
                            "מזהה הפריט לא קיים. חפש עם search_items והשתמש במק״ט.",
                            "unknown item id; use search_items and pass the sku",
                        ) from exc
                    raise
            return self._items[ref]
        rows, _more, partial = await self.find_items(ref)
        exact = [r for r in rows if norm(str(r["sku"])) == norm(ref)]
        lone_close = (
            partial
            and len(rows) == 1
            and self.some_words_matched
            and not self.distinguishing_misses(rows[0], ref)
        )
        chosen = exact or (rows if lone_close or not partial else [])
        if len(chosen) == 1:  # an exact SKU, words that single out one item, or one close match
            return await self.item(str(chosen[0]["id"]))
        if not rows:
            raise fail(
                f"{ref!r} אינו מק״ט ולא נמצא פריט כזה. קרא ל-search_items עם המילים של המשתמש "
                "והשתמש במק״ט שהוחזר.",
                f"{ref!r} is not a sku and matches no item. Call search_items with the user's "
                "words and pass the sku it returns.",
            )
        listing = "; ".join(f"{r['sku']} ({r['name_he']})" for r in rows[:MAX_CANDIDATES])
        if len(rows) == 1:
            raise fail(
                f"{ref!r} אינו מק״ט. הפריט הקרוב ביותר: {listing}. אם הוא מה שהמשתמש התכוון אליו, "
                "קרא שוב עם המק״ט שלו.",
                f"{ref!r} is not a sku. The closest item is {listing}. If the user's words match "
                "it, call again with its sku.",
            )
        raise fail(
            f"{ref!r} מתאים ליותר מפריט אחד או לא במדויק: {listing}. אם המשתמש לא ציין איזה, "
            "שאל אותו; אחרת השתמש במק״ט המדויק.",
            f"{ref!r} matches several items or none exactly: {listing}. If the user did not say "
            "which, ask; otherwise pass the exact sku.",
        )

    # --- units ---------------------------------------------------------------------------

    async def uoms(self) -> list[dict[str, Any]]:
        if self._uoms is None:
            self._uoms = list((await self.backend.get("/api/v1/uoms"))["items"])
        return self._uoms

    async def units(self, item: dict[str, Any]) -> list[UnitInfo]:
        key = str(item["id"])
        if key not in self._units:
            nodes = await self.backend.get(f"/api/v1/items/{key}/units")
            names = {str(u["code"]): str(u["name_he"]) for u in await self.uoms()}
            out = [
                UnitInfo(
                    str(n["uom_code"]),
                    names.get(str(n["uom_code"]), str(n["uom_code"])),
                    Decimal(str(n["factor_to_base"])),
                )
                for n in nodes
            ]
            base = str(item["base_uom_code"])
            if not any(u.code == base for u in out):
                out.insert(0, UnitInfo(base, names.get(base, base), Decimal(1)))
            self._units[key] = out
        return self._units[key]

    @staticmethod
    def describe_units(units: list[UnitInfo], base: str) -> str:
        return ", ".join(
            f"{u.code} ({u.name_he}"
            + ("" if u.code == base else f" = {dec_str(u.factor_to_base)} {base}")
            + ")"
            for u in units
        )

    async def unit(self, item: dict[str, Any], ref: str | None) -> UnitInfo:
        """The item's unit named by ``ref`` (code, Hebrew/English name or a common word)."""
        units = await self.units(item)
        base = str(item["base_uom_code"])
        if ref is None or not ref.strip():
            return next(u for u in units if u.code == base)
        wanted = norm(ref)
        stem = _PLURAL_NORM.sub("", wanted)
        for u in units:
            words = {norm(u.code), norm(u.name_he), *(norm(w) for w in _UNIT_WORDS.get(u.code, ()))}
            if wanted in words or (
                len(stem) >= MIN_STEM and stem in {_PLURAL_NORM.sub("", w) for w in words}
            ):
                return u
        raise fail(
            f"היחידה {ref!r} אינה מוגדרת בפריט {item['sku']}. היחידות: "
            f"{self.describe_units(units, base)}",
            f"unit {ref!r} is not defined for {item['sku']}. Units: "
            f"{self.describe_units(units, base)}",
        )

    # --- adjustment reasons --------------------------------------------------------------

    async def reason(self, ref: str) -> dict[str, Any]:
        page = await self.backend.get("/api/v1/adjustment-reasons")
        rows = [r for r in page["items"] if r.get("is_active", True)]
        wanted = norm(ref)
        for r in rows:
            words = {
                norm(str(r["code"])),
                norm(str(r["name_he"])),
                norm(str(r.get("name_en") or "")),
                *(norm(w) for w in _REASON_WORDS.get(str(r["code"]), ())),
            }
            if wanted in words:
                return r  # type: ignore[no-any-return]
        valid = ", ".join(f"{r['code']} ({r['name_he']})" for r in rows)
        raise fail(
            f"סיבת ההתאמה {ref!r} אינה קיימת. הסיבות: {valid}",
            f"unknown reason_code {ref!r}. Valid: {valid}",
        )

    async def category(self, ref: str) -> dict[str, Any]:
        rows = list((await self.backend.get("/api/v1/categories"))["items"])
        wanted = norm(ref)
        for r in rows:
            if wanted in {norm(str(r["id"])), norm(str(r["slug"])), norm(str(r["name_he"]))}:
                return r  # type: ignore[no-any-return]
        names = ", ".join(f"{r['slug']} ({r['name_he']})" for r in rows)
        raise fail(
            f"הקטגוריה {ref!r} לא נמצאה. הקטגוריות: {names}",
            f"category {ref!r} not found. Categories: {names}",
        )

    async def base_uom(self, ref: str) -> dict[str, Any]:
        """A global unit of measure by code, Hebrew name or common word."""
        wanted = norm(ref)
        for u in await self.uoms():
            code = str(u["code"])
            words = {
                norm(code),
                norm(str(u["name_he"])),
                *(norm(w) for w in _UNIT_WORDS.get(code, ())),
            }
            if wanted in words or _PLURAL_NORM.sub("", wanted) in {
                _PLURAL_NORM.sub("", w) for w in words
            }:
                return u
        names = ", ".join(f"{u['code']} ({u['name_he']})" for u in await self.uoms())
        raise fail(
            f"יחידת המידה {ref!r} לא נמצאה. היחידות: {names}",
            f"unit {ref!r} not found. Units: {names}",
        )

    # --- partners ------------------------------------------------------------------------

    async def _partners_q(self, kind: str, q: str) -> list[dict[str, Any]]:
        path = "/api/v1/customers" if kind == "customer" else "/api/v1/suppliers"
        page = await self.backend.get(path, {"q": q[:100], "limit": MAX_FETCH})
        return list(page["items"])

    async def find_partners(self, kind: str, query: str) -> tuple[list[dict[str, Any]], bool]:
        """(rows, partial): the name as typed, else the rows matching the most words."""
        query = query.replace("_", " ")
        rows = await self._partners_q(kind, query.strip())
        if rows:
            return rows, False
        words = [w for w in query.split() if len(w) >= 2]  # noqa: PLR2004
        if len(words) < 2:  # noqa: PLR2004
            return [], False
        hits: dict[str, int] = {}
        by_id: dict[str, dict[str, Any]] = {}
        for word in words:
            for row in await self._partners_q(kind, word):
                hits[row["id"]] = hits.get(row["id"], 0) + 1
                by_id[row["id"]] = row
        if not hits:
            return [], False
        best = max(hits.values())
        return [by_id[i] for i, n in hits.items() if n == best], best < len(words)

    async def partner(self, kind: str, ref: str) -> dict[str, Any]:
        """One customer/supplier by id, exact name, or words that match exactly one."""
        ref = ref.strip()
        kind_he, kind_en = ("לקוח", "customer") if kind == "customer" else ("ספק", "supplier")
        base = "/api/v1/customers" if kind == "customer" else "/api/v1/suppliers"
        if not ref:
            raise fail(f"חסר {kind_he}", f"{kind_en} is missing")
        if is_uuid(ref):
            try:
                return await self.backend.get(f"{base}/{ref.strip()}")  # type: ignore[no-any-return]
            except BackendError as exc:
                if exc.status == 404:  # noqa: PLR2004
                    raise fail(
                        f"מזהה ה{kind_he} לא קיים. חפש עם search_partners.",
                        f"unknown {kind_en} id; use search_partners",
                    ) from exc
                raise
        rows, partial = await self.find_partners(kind, ref)
        exact = [r for r in rows if norm(str(r["name"])) == norm(ref)]
        chosen = exact or ([] if partial else rows)
        if len(chosen) == 1:
            return chosen[0]
        if not rows:
            raise fail(
                f"אין {kind_he} בשם {ref!r}. קרא ל-search_partners עם השם כפי שהמשתמש כתב. "
                "אל תיצור חדש אלא אם המשתמש ביקש במפורש.",
                f"no {kind_en} is named {ref!r}. Call search_partners with the name as the user "
                "wrote it. Do not create a new one unless the user explicitly asked to add one.",
            )
        names = "; ".join(str(r["name"]) for r in rows[:MAX_CANDIDATES])
        raise fail(
            f"{ref!r} מתאים ליותר מ{kind_he} אחד או לא במדויק: {names}. אם המשתמש לא ציין איזה, "
            "שאל אותו; אחרת השתמש בשם המדויק.",
            f"{ref!r} matches several {kind_en}s or none exactly: {names}. If the user did not say "
            "which, ask; otherwise use the exact name.",
        )

    async def location(self, ref: str) -> dict[str, Any]:
        ref = ref.strip()
        if is_uuid(ref):
            return await self.backend.get(f"/api/v1/locations/{ref}")  # type: ignore[no-any-return]
        rows = list((await self.backend.get("/api/v1/locations"))["items"])
        wanted = norm(ref)
        exact = [
            r for r in rows if wanted in {norm(str(r["name"])), norm(str(r.get("code") or ""))}
        ]
        if len(exact) == 1:
            return dict(exact[0])
        names = _names(rows, "name")
        raise fail(
            f"המיקום {ref!r} לא נמצא או אינו חד-משמעי. המיקומים: {names}",
            f"location {ref!r} not found or ambiguous. Locations: {names}",
        )

    # --- shared plans (tool and preview) -------------------------------------------------

    async def plan_lines(self, lines: list[Any]) -> list[PlannedLine]:
        if not lines:
            raise fail("חובה לפחות שורה אחת", "at least one line is required")
        out = []
        for index, line in enumerate(lines, start=1):
            item = await self.item(line.item)
            unit = await self.unit(item, line.unit)
            if not line.quantity.is_finite() or line.quantity <= 0:
                raise fail(
                    f"כמות בשורה {index} חייבת להיות גדולה מאפס",
                    f"line {index}: quantity must be > 0",
                )
            out.append(PlannedLine(item, unit, line.quantity, str(item["base_uom_code"])))
        return out

    async def plan_adjustment(
        self,
        item_ref: str,
        action: str,
        quantity: Decimal,
        unit_ref: str | None,
        reason_ref: str,
        note: str | None,
    ) -> AdjustPlan:
        if not quantity.is_finite() or quantity < 0 or (quantity == 0 and action != "set_to"):
            raise fail("הכמות חייבת להיות גדולה מאפס", "quantity must be greater than zero")
        item = await self.item(item_ref)
        unit = await self.unit(item, unit_ref)
        reason = await self.reason(reason_ref)
        if reason.get("requires_note") and not (note and note.strip()):
            raise fail("סיבת ההתאמה הזו דורשת הערה", "this reason requires a note")
        on_hand = Decimal(str((item.get("stat") or {}).get("on_hand", "0")))
        amount = quantity * unit.factor_to_base
        delta = {"add": amount, "remove": -amount, "set_to": amount - on_hand}[action]
        if delta == 0:
            raise fail(
                f"המלאי כבר {dec_str(on_hand)}; אין שינוי לבצע",
                f"on hand is already {dec_str(on_hand)}; nothing to change",
            )
        return AdjustPlan(
            item, unit, str(item["base_uom_code"]), on_hand, delta, reason, action, quantity
        )

    async def plan_item_changes(
        self,
        found: dict[str, Any],
        reorder_point: Decimal | None,
        safety_stock: Decimal | None,
        unit: str | None,
        name_he: str | None,
        name_en: str | None,
        sku: str | None,
        barcode: str | None,
        lead_time_days: int | None,
        is_active: bool | None,
    ) -> dict[str, Any]:
        """The PATCH body (without version) for the fields the model gave; shared with the preview."""
        body: dict[str, Any] = {}
        given = {
            "name_he": name_he,
            "name_en": name_en,
            "sku": sku,
            "barcode": barcode,
            "lead_time_days": lead_time_days,
            "is_active": is_active,
        }
        body.update({k: v for k, v in given.items() if v is not None})
        for name, qty in (("reorder_point", reorder_point), ("safety_stock", safety_stock)):
            if qty is not None:
                validate_reorder_point(qty, name)
                factor = (await self.unit(found, unit)).factor_to_base
                body[name] = dec_str(qty * factor)
        if not body:
            raise fail("לא צוינו שדות לעדכון", "no fields to change were given")
        return body

    async def ensure_not_duplicate(self, kind: str, name: str, *, allow_similar: bool) -> None:
        """Block a new customer/supplier that already exists, or that is similar unless confirmed."""
        rows, partial = await self.find_partners(kind, name)
        exact = [x for x in rows if norm(str(x["name"])) == norm(name)]
        if exact:
            raise fail(
                f"{name!r} כבר קיים ({exact[0]['name']}). השתמש בו; אל תיצור כפילות.",
                f"{name!r} already exists. Use the existing {kind}; do not create a duplicate.",
            )
        if rows and not partial and not allow_similar:
            listing = "; ".join(str(x["name"]) for x in rows[:5])
            raise fail(
                f"קיים {kind} דומה: {listing}. אם הכוונה לאחד מהם השתמש בו. "
                "אם המשתמש אישר שזה חדש, הוסף allow_similar=true.",
                f"a similar {kind} exists: {listing}. Use it if that is who the user means; "
                "only if the user confirmed a new one, retry with allow_similar=true.",
            )
