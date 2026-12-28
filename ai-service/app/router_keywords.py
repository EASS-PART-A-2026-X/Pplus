# ruff: noqa: RUF001
"""Keyword rules of the tool router: which tool groups a message points at, and how strongly.

Every rule has a weight:

* ``ACTION`` (3): an operation verb for the group (a stock change, create, post, transfer, send,
  receive ...) or a phrase that can only mean that operation;
* ``NOUN`` (2): a noun that names the group's subject (a location, a vehicle, a receipt ...);
* ``WEAK`` (1): a generic word several groups share ("why", "today", "adjustment").

Within one rank the router orders the groups by (strongest rule, number of rules matched), so a
group an action verb asked for outranks one that was only mentioned, and the budget drops the
mentioned-only groups first. Companion groups (reason codes for a stock change, locations for a
transfer) are listed with their own, lower weight.

Hebrew stems take the one-letter prefixes and any ending; final letters are folded before matching
(``ם`` is ``מ``), so stems are written with the medial form. Weak and hollow verb roots lose a
letter in their future and infinitive forms (הוריד/תוריד, העביר/תעביר, הזיז/תזיז, הוסיף/תוסיף,
הגדיר/תגדיר, לקבוע): each such stem is written for the form that survives.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final

ACTION: Final = 3
NOUN: Final = 2
WEAK: Final = 1

_FINAL_LETTERS = str.maketrans("םןךףץ", "מנכפצ")
_PREFIX = "והבלמשכתינ"
_PREFIX_STRICT = "והבלתי"  # no kaf / mem / shin: "כאשר" is not "אשר"


def he(*stems: str, strict: bool = False) -> list[str]:
    """Hebrew stems with the usual one-letter prefixes (two at most) and any ending."""
    prefix = _PREFIX_STRICT if strict else _PREFIX
    return [rf"(?<![א-ת])[{prefix}]{{0,2}}{s}" for s in stems]


def he_word(*stems: str) -> list[str]:
    """Hebrew stems that must end the word (``אחר`` but not ``האחרונה``)."""
    return [rf"(?<![א-ת])[{_PREFIX}]{{0,2}}{s}(?![א-ת])" for s in stems]


def en(*stems: str) -> list[str]:
    return [rf"\b{s}" for s in stems]


@dataclass(frozen=True)
class Rule:
    weight: int
    groups: Mapping[str, int]  # group -> weight it gets (a companion gets a lower one)
    pattern: re.Pattern[str]


def rule(weight: int, groups: str | Mapping[str, int], *alts: list[str] | str) -> Rule:
    flat: list[str] = []
    for alt in alts:
        flat.extend([alt] if isinstance(alt, str) else alt)
    mapping = {groups: weight} if isinstance(groups, str) else dict(groups)
    text = "|".join(flat).translate(_FINAL_LETTERS)
    return Rule(weight, mapping, re.compile(text, re.IGNORECASE))


_CREATE = (
    r"(?<![א-ת])[" + _PREFIX + r"]{0,2}"
    r"(?:צור|יצור|יצירת|הוסף|הוסיף|הוספת|פתח|פתוח|פתיחת|הקם)"
)
_ADD = r"(?<![א-ת])[" + _PREFIX + r"]{0,2}(?:הוסף|הוסיף|הוספת|הוספנ|הוספתי)"
_EDIT = (
    r"(?<![א-ת])[" + _PREFIX + r"]{0,2}"
    r"(?:עדכ|עודכ|שנ|שיני|ערוך|עריכ|תקן|תקנ|עלה|העל|הורד|וריד|גדי?ר|קבע|קבוע|הגדר)"
)
# a word that is not "stock" or "מלאי" and carries no quantity or unit: "3 קרטונים מהפריט" is stock
_STOCK_OPEN = r"(?:(?!\S*(?:מלאי|stock|\d|קרטונ|גליל|משטח|יחיד))\S+\s+)"
_UPDATE_EN = r"(?:update|edit|rename|change|set|raise|lower|increase|decrease)"
# the noun may carry the article or a one-letter prefix: הפריט, לפריט, המוצר, הברקוד
_ITEM_NOUN_HE = (
    r"(?:[והבלמש]{0,2}(?:פריט|מוצר|ברקוד|מקט|מק.ט)|נקודת"
    r"|זמן ה?אספקה(?!\s+של\s+\S{0,2}(?:ספק|לקוח))|מלאי ה?ביטחון)"
)

KEYWORDS: Final[list[Rule]] = [
    # --- items -----------------------------------------------------------------------------
    rule(
        ACTION,
        "items",
        rf"{_CREATE}\s+(?:\S+\s+)?(?:פריט|מוצר|מק)",
        he(r"פריט\S* חדש", "פרסם", "פרסו"),
        # No rule removes a group because another one matched: an edit that also names a stock
        # change selects both items and stock, and the model picks the tool.
        rf"{_EDIT}\S*\s+{_STOCK_OPEN}{{0,3}}{_ITEM_NOUN_HE}",
        # "change the name of <long description> in item X", "update the lead time of the item"
        r"(?:עדכ|שנ|שיני)\S*\s+(?:\S+\s+){0,2}\S{0,2}שם\s+(?:\S+\s+){0,6}\S{0,2}(?:פריט|מוצר)",
        r"(?:עדכ|שנ|שיני)\S*\s+(?:\S+\s+){0,2}זמן ה?אספקה\s+של\s+\S{0,2}(?:פריט|מוצר)",
        r"(?<![א-ת])["
        + _PREFIX
        + r"]{0,2}(?:הסר|תסיר|הוצא|תוציא)\S*\s+(?:\S+\s+){0,2}\S{0,2}קטלוג",
        r"עביר\S*\s+(?:\S+\s+){0,5}\S{0,2}קטגורי",
        rf"(?<![א-ת])[{_PREFIX}]{{0,2}}(?:השבת|הפעל|תשבית|שבית|ארכב)\S*\s+(?:\S+\s+){{0,2}}ה?(?:פריט|מוצר)",
        en(r"(?:create|add|new)\s+(?:an?\s+)?(?:item|product)", "publish", "unpublish"),
        rf"\b{_UPDATE_EN}\s+{_STOCK_OPEN}{{0,3}}(?:item|product|sku|barcode|reorder|safety)(?!\s+(?:\S+\s+){{0,2}}stock)",
        r"\b(?:move|put|assign)\s+(?:\S+\s+){0,5}(?:to|into)\s+(?:the\s+)?categor",
        r"\b(?:deactivat|activat|disabl|archiv)\w*\s+(?:\S+\s+){0,2}(?:item|product)",
    ),
    rule(
        ACTION,
        "item_units",
        he("פקטור", "מכיל"),
        he(r"כמה .{0,12}בקרטון"),
        en("units? factor", "pack size"),
        r"\b(?:holds?|contains?)\s+\d+\s+units?",
    ),
    # --- stock -----------------------------------------------------------------------------
    rule(
        ACTION,
        {"stock": ACTION, "reasons": WEAK},
        r"(?:רשו|רשמ)\S*\s+(?:\S+\s+){0,2}(?:פחת|דוגמ|נזק|ספירה)",
        he(
            "ספרתי",
            "ספור",
            "סיפר",
            "ספירה",
            "גרע",
            "הפחת",
            "תפחית",
            "שבור",
            "נשבר",
            "נפגמ",
            "אבד",
            "נזק",
        ),
        he("תאימ", strict=True),
        he(r"התאמ(?![א-ת])"),
        rf"{_ADD}\S*\s+(?:\S+\s+)?(?:\d|יחיד|קרטון|גליל|משטח|אחד|אחת)",
        r"(?<![א-ת])["
        + _PREFIX
        + r"]{0,2}(?:הורד|וריד)\S*\s+(?:\S+\s+){0,3}(?:\d|מה?מלאי|יחיד|קרטון)",
        r"\d\S*\s+(?:\S+\s+){0,3}(?:מ|ל|ב)?ה?מלאי",
        r"(?:עדכ|שנ|שיני|קבע|קבוע|גדי?ר|תקנ|תקן)\S*\s+(?:\S+\s+){0,2}מלאי",
        r"מלאי\S*\s+(?:\S+\s+){0,3}(?:ל-?\d|עדכ|שנ)",
        r"מלאי\S*\s+(?:הוא|יהיה|הנוכחי)\s+-?\d",  # "המלאי הוא 30"
        r"(?:גדי?ר|קבע|קבוע)\S*\s+-?\d\S*\s+(?:יחיד|קרטונ|גליל|משטח)",  # "set 30 units"
        en(
            "adjust",
            "stocktak",
            r"write.?off",
            "damag",
            r"remove\s+\d",
            "set to",
            r"add \d",
            "broke",
            "lost",
            r"count(?:ed|ing)?\b",
        ),
        r"\b(?:update|set|change|correct|fix)\s+(?:\S+\s+){0,3}stock",
        r"\bstock\s+(?:\S+\s+){0,3}(?:to|=)\s*\d",
    ),
    rule(
        NOUN,
        "stock",
        he("הסבר", r"זמין(?![א-ת])", "שמור", r"דוגמאות"),
        en("explain", "why", "available", "reserved", r"samples?"),
    ),
    rule(WEAK, {"stock": WEAK}, he("התאמ", "למה")),
    # --- reasons ---------------------------------------------------------------------------
    rule(NOUN, "reasons", he("סיבו", "סיבת"), en("reason")),
    # --- receipts --------------------------------------------------------------------------
    rule(
        ACTION,
        "receipts",
        he(
            "קיבל",
            "קבלנ",
            "קבלתי",
            "קליט",
            "קלוט",
            "נקלט",
            "התקבל",
            "הגיע",
            "סיפק",
        ),
        en("received?", r"got\b", "arriv"),
        # "we bought" or "bought ... from X": from a supplier; a customer buying is a sale
        r"\bwe (?:bought|purchased)\b",
        r"\b(?:bought|purchased)\b[^.?!]{0,40}\bfrom\b",
        r"\b(?:supplier|vendor)\b[^.?!]{0,60}\bdeliver",
        r"\bdeliver\w*\b[^.?!]{0,30}\b(?:to us|from|by)\b",
        he(r"פתח(?:\S*)\s+(?:\S+\s+){0,1}קבלה"),
    ),
    rule(NOUN, "receipts", he("קבלה", "קבלות", "קליטה", "סחורה"), en("receipt")),
    # --- shipments -------------------------------------------------------------------------
    rule(
        ACTION,
        "shipments",
        he("שלוח", strict=True),
        he("שלח", "שלחנ", "נשלח", "מכר", "מכור", "מכיר", "נמכר", "שיגר"),
        rf"{_CREATE}\S*\s+(?:\S+\s+){{0,2}}ה?משלוח",
        r"(?<![א-ת])[" + _PREFIX + r"]{0,2}יצא\S*\s+(?:\S+\s+){0,2}\d",
        en("ship", "send", "sent", "sell", "sold", "dispatch"),
        r"\b(?:customer|client|municipality|buyer)\b[^.?!]{0,30}\b(?:bought|purchased|ordered)\b",
        r"\b(?:bought|purchased)\s+(?:by|from us)\b",
        r"\bdeliver\w*\b[^.?!]{0,40}\bto\s+(?:the\s+|our\s+)?(?:customer|client)",
    ),
    rule(NOUN, "shipments", he("משלוח"), en("shipment")),
    rule(WEAK, {"shipments": WEAK, "receipts": WEAK}, en("deliver")),
    # --- transfers -------------------------------------------------------------------------
    rule(
        ACTION,
        {"transfers": ACTION, "locations": WEAK},
        he("העבר", "עביר", "הזז", "זיז", "הזזה"),
        en("transfer", r"move\b", "moved", "relocat"),
    ),
    # --- doc_admin -------------------------------------------------------------------------
    rule(
        ACTION,
        "doc_admin",
        he("אשר", "אישר", "הפוך", "הפכ", "היפוך", strict=True),
        r"(?<![א-ת])[והבלתי]{0,2}(?:רשו|רשמ|בטל|ביטל)\S*\s+(?:\S+\s+){0,3}ה?(?:מסמך|קבלה|משלוח|העברה|טיוטה)",
        en("approv", r"post\b", "cancel", "revers", "void"),
    ),
    rule(
        NOUN,
        "doc_admin",
        he("אישור", "ביטול", "רישום", "רשו", strict=True),
        r"(?<![א-ת])[והבלתי]{0,2}(?:עדכ|שנ|ערוך|עריכ|תקן|חלי?ף)\S*\s+(?:\S+\s+){0,3}[הב]?טיוט",
        r"\b(?:update|edit|change|fix)\s+(?:\S+\s+){0,3}draft",
    ),
    # A bare "draft" or "cancel" selects nothing: a question about drafts is a read, and the posting
    # tools must not be on offer to text that only mentions them (hostile draft notes).
    # --- partners --------------------------------------------------------------------------
    rule(NOUN, "partner_info", he("הערה", "הערות", "הערת"), en("notes?")),
    rule(
        ACTION,
        {"partner_info": ACTION, "partners": NOUN},
        r"מצב\s+(?:\S+\s+){0,2}\S{0,2}(?:ספק|לקוח)",
        r"סיכום\s+(?:\S+\s+){0,2}\S{0,2}(?:ספק|לקוח)",
        en(r"summary\s+(?:\S+\s+){0,3}(?:customer|supplier)"),
    ),
    rule(
        NOUN,
        "partners",
        he(
            "לקוח",
            "ספק",
            "איש קשר",
            "טלפון",
            "אימייל",
            "מייל",
            "תנאי ה?תשלום",
            "זמן ה?אספקה",
        ),
        en("customer", "supplier", "vendor", "contact", "phone", "email"),
    ),
    # --- locations -------------------------------------------------------------------------
    rule(
        NOUN,
        "locations",
        he("מיקום", "מחסן", "מדף", "אזור", "סגור", "תסגור"),
        en("location", "warehouse", "rack", "shelf", "zone"),
    ),
    # --- fleet -----------------------------------------------------------------------------
    rule(
        NOUN,
        "fleet",
        he("רכב", "משאי", "נהג", "לוחית", "טנדר"),
        en("vehicle", "truck", "plate", "driver", "fleet"),
        r"out of service|מחוץ לשירות|מהכביש",
    ),
    rule(
        NOUN,
        {"docks": NOUN, "fleet": WEAK},
        he("רציף", "מזח", "עמיד", "שבץ"),
        en("dock"),
    ),
    # putting a truck at a dock, or taking it off: the action the docks group exists for
    rule(
        ACTION,
        {"docks": ACTION, "fleet": WEAK},
        r"(?:עמיד|העמד|שבץ|הסר|תסיר|הוצא|תוציא)\S*\s+(?:\S+\s+){0,5}\S{0,2}(?:מזח|רציף)",
        r"(?<![א-ת])[מה]{1}(?:מזח|רציף)",
        r"(?<![א-ת])[בל]{1}(?:מזח|רציף)\s*\S{0,3}\s*\d",  # "at dock 2": the number follows
        r"\b(?:put|assign|place|park|move|take|remove)\b[^.?!]{0,60}\b(?:dock|bay)\b",
        r"\b(?:off|at|to|from)\s+(?:the\s+|a\s+)?dock\b",
    ),
    # --- catalog ---------------------------------------------------------------------------
    rule(
        ACTION,
        "catalog",
        he(r"חוקי ה?עסק", r"כללי ה?עסק"),
        en("business rules"),
        rf"(?<![א-ת])[{_PREFIX}]{{0,2}}(?:שנ|שיני)\S*\s+(?:\S+\s+){{0,3}}(?:קטגוריה|קטגורית|יחידת)",
        rf"{_CREATE}\s+(?:\S+\s+){{0,2}}(?:יחידת מידה|קטגוריה)",
        r"(?<![א-ת])[והבלמש]{0,2}יחיד(?:ה|ת מידה)\s+חדש",  # "a new unit" (create_uom)
        r"\b(?:rename|change|create|add|new)\s+(?:\S+\s+){0,3}(?:categor|units?\b)",
    ),
    rule(
        NOUN,
        "catalog",
        he(
            "יחידות מידה", "יחידת מידה", "יחידת המידה", "קטגורי", "חוקי", "כללי", "הגדרות", r'מע"?מ'
        ),
        en("units? of measure", "uom", "categor", "rules?", "vat", "settings"),
    ),
    # "how many products are there?": list_categories returns the count
    rule(
        NOUN,
        "catalog",
        r"כמה\s+(?:סוגי\s+)?(?:מוצרים|פריטים)",
        r"\bhow many (?:different )?(?:products|items)\b",
    ),
    rule(WEAK, "catalog", he_word("אחר"), en(r"units?\b")),
    # --- reports ---------------------------------------------------------------------------
    rule(
        ACTION,
        "reports",
        r"כמה\s+(?:\S+\s+){0,6}(?:במחסן|במיקום|במדף)",
        r"\bhow many\b[^.?!]{0,40}\bin the (?:main )?warehouse",
        he("מה יש ב"),
        en("what is in"),
    ),
    rule(
        NOUN,
        "reports",
        he(
            "נגמר",
            "נגמל",
            "חסר",
            "מתחת",
            "נמוכ",
            "מעט",
            "תנועות",
            "תנועה",
            "היסטורי",
            "שינויים",
            "ספר המלאי",
            r"אי-?התאמות",
            "תקינות",
            "אצווה",
            "אצוות",
            "ביקורת",
            "מי שינה",
            "יומן",
            "ספר ראשי",
            "מי אני",
            "ההרשאות",
        ),
        en(
            "low stock",
            r"low\b",
            "shortage",
            "out of stock",
            "running out",
            "reorder",
            r"moves?\b",
            "movement",
            "history",
            "ledger",
            "audit",
            "who changed",
            "who am i",
            r"lots?\b",
            "below",
            "integrity",
            "drift",
        ),
    ),
    rule(
        WEAK,
        "reports",
        he("סיכום", "דוח", r'דו"ח', "מגמה", "היום"),
        en("report", "summar", "trend", "today"),
    ),
]


def keyword_scores(message: str) -> dict[str, tuple[int, int]]:
    """Group -> (strongest rule weight, number of distinct matches) for `message`."""
    text = message.translate(_FINAL_LETTERS)
    scores: dict[str, tuple[int, int]] = {}
    for r in KEYWORDS:
        found = {m.group(0).lower() for m in r.pattern.finditer(text)}
        if found:
            for group, weight in r.groups.items():
                best, count = scores.get(group, (0, 0))
                scores[group] = (max(best, weight), count + len(found))
    return scores


def keyword_groups(message: str) -> list[str]:
    """Groups the message points at: strongest first (then most rules matched, then table order)."""
    scores = keyword_scores(message)
    order = {g: i for i, g in enumerate(dict.fromkeys(g for r in KEYWORDS for g in r.groups))}
    return sorted(scores, key=lambda g: (-scores[g][0], -scores[g][1], order[g]))
