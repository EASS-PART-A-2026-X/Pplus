# ruff: noqa: RUF001, E501
"""Plans for the WS5b write tools: what a call would do, resolved once, shared by tool and card.

A plan holds the request body (without a version), the card lines with before and after, and a
digest of everything resolved. The preview binds the digest; the tool recomputes the plan after
approval and refuses with ``version.conflict`` if it differs. Plans only read (``GET``).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Any, Final, Literal

from fastmcp.exceptions import ToolError

from app.resolve import AdjustPlan, PlannedLine, Resolver, fingerprint, lines_fingerprint, norm
from app.validation import (
    AdjustLineArg,
    LineArg,
    SearchFirstError,
    dec_str,
    doc_meta,
    fail,
    fence,
    search_first,
    validate_lines,
)

VehicleKind = Literal["light", "medium", "heavy"]
PaymentTerms = Literal["immediate", "net30", "net45", "net60", "net90"]
CustomerKind = Literal["municipality", "healthcare", "landscaping", "institution", "other"]

PLATE: Final = re.compile(r"[0-9]{2,3}-[0-9]{2,3}-[0-9]{2,3}")
PHONE: Final = re.compile(r"\+?[0-9\- ]{7,20}")
EMAIL: Final = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")
SLUG: Final = re.compile(r"[a-z0-9-]{1,64}")
DOCK_ID: Final = re.compile(r"[^/\s]{1,64}")
MAX_NAME: Final = 200
MAX_CODE: Final = 64

KIND_HE: Final = {"customer": "לקוח", "supplier": "ספק"}
CUSTOMER_KIND_HE: Final = {
    "municipality": "רשות מקומית",
    "healthcare": "בריאות",
    "landscaping": "גינון",
    "institution": "מוסד",
    "other": "אחר",
}
TERMS_HE: Final = {
    "immediate": "מיידי",
    "net30": "שוטף + 30",
    "net45": "שוטף + 45",
    "net60": "שוטף + 60",
    "net90": "שוטף + 90",
}
VEHICLE_KIND_HE: Final = {"light": "קל", "medium": "בינוני", "heavy": "כבד"}
YES_NO: Final = {True: "כן", False: "לא"}
DIMENSION_KEYS: Final = ("payload_kg", "cargo_length_m", "cargo_width_m", "cargo_height_m")


@dataclass(frozen=True)
class Line:
    """One card line (kept free of the preview module so plans stay import-light)."""

    label_he: str
    before: str | None = None
    after: str | None = None


@dataclass(frozen=True)
class Plan:
    title_he: str
    title_en: str
    lines: list[Line]
    body: dict[str, Any]
    fp: int
    invalidates: list[str]
    entity_id: str | None = None
    version: int | None = None  # bound entity version (the tool sends it, never the model)
    danger: tuple[str, str] | None = None
    extra: dict[str, Any] = field(default_factory=dict)


def _q(value: Any) -> str:
    return f'"{value}"'


def _need_changes(body: dict[str, Any]) -> None:
    if not body:
        raise fail("לא צוינו שדות לעדכון", "no fields to change were given")


def _text(name: str, value: str, limit: int, he: str) -> str:
    out = value.strip()
    if not 1 <= len(out) <= limit:
        raise fail(f"{he} חייב להיות בין 1 ל-{limit} תווים", f"{name} must be 1-{limit} characters")
    return out


def _positive(name: str, value: Decimal) -> Decimal:
    if not value.is_finite() or value <= 0:
        raise fail(f"{name} חייב להיות גדול מאפס", f"{name} must be greater than zero")
    return value


# --- partners ------------------------------------------------------------------------------


def _primary(contacts: list[dict[str, Any]]) -> int | None:
    for index, contact in enumerate(contacts):
        if contact.get("is_primary"):
            return index
    return 0 if contacts else None


def _contact_text(contact: dict[str, Any] | None) -> str | None:
    if not contact:
        return None
    return " / ".join(str(contact[k]) for k in ("name", "phone", "email") if contact.get(k)) or None


def _contacts_change(
    partner: dict[str, Any],
    name: str,
    contact_name: str | None,
    phone: str | None,
    email: str | None,
) -> tuple[list[dict[str, Any]], Line] | None:
    """The partner's contacts with the primary one updated (the others kept), and its card line."""
    if phone is not None and not PHONE.fullmatch(phone):
        raise fail("מספר הטלפון אינו תקין", "the phone number is not valid")
    if email is not None and not EMAIL.fullmatch(email):
        raise fail("כתובת האימייל אינה תקינה", "the email address is not valid")
    contacts = [dict(c) for c in partner.get("contacts", [])]
    idx = _primary(contacts)
    current = contacts[idx] if idx is not None else None
    merged = dict(current) if current else {"name": contact_name or name}
    for key, value in (("name", contact_name), ("phone", phone), ("email", email)):
        if value is not None:
            merged[key] = value
    merged["is_primary"] = True
    if idx is None:
        contacts.append(merged)
    else:
        contacts[idx] = merged
    if merged == current:
        return None
    return contacts, Line("איש קשר ראשי", _contact_text(current), _contact_text(merged))


async def plan_update_partner(  # noqa: PLR0912
    r: Resolver,
    kind: str,
    partner_id: str,
    *,
    name: str | None,
    phone: str | None,
    email: str | None,
    contact_name: str | None,
    tax_id: str | None,
    customer_kind: str | None,
    payment_terms: str | None,
    lead_time_days: int | None,
    is_active: bool | None,
) -> Plan:
    partner = await r.partner(kind, partner_id)
    if kind == "supplier" and (tax_id, customer_kind, payment_terms) != (None, None, None):
        raise fail(
            "מס' עוסק, סוג לקוח ותנאי תשלום שייכים ללקוחות בלבד",
            "tax_id, customer_kind and payment_terms apply to customers only",
        )
    if kind == "customer" and lead_time_days is not None:
        raise fail("זמן אספקה שייך לספקים בלבד", "lead_time_days applies to suppliers only")
    body: dict[str, Any] = {}
    lines: list[Line] = []
    old_name = str(partner["name"])
    if name is not None and norm(name) != norm(old_name):
        new_name = _text("name", name, MAX_NAME, "השם")
        rows, _partial = await r.find_partners(kind, new_name)
        if any(
            norm(str(x["name"])) == norm(new_name) and str(x["id"]) != str(partner["id"])
            for x in rows
        ):
            raise fail(f"{new_name!r} כבר קיים; לא יוצרים כפילות", f"{new_name!r} already exists")
        body["name"] = new_name
        lines.append(Line("שם", _q(old_name), _q(new_name)))
    if tax_id is not None and tax_id != partner.get("tax_id"):
        body["tax_id"] = tax_id
        lines.append(
            Line("ח.פ./ע.מ.", _q(partner["tax_id"]) if partner.get("tax_id") else None, _q(tax_id))
        )
    if customer_kind is not None and customer_kind != partner.get("kind"):
        body["kind"] = customer_kind
        old_kind = str(partner.get("kind"))
        lines.append(
            Line(
                "סוג לקוח",
                CUSTOMER_KIND_HE.get(old_kind, old_kind),
                CUSTOMER_KIND_HE[customer_kind],
            )
        )
    if payment_terms is not None and payment_terms != partner.get("payment_terms"):
        body["payment_terms"] = payment_terms
        old_terms = partner.get("payment_terms")
        lines.append(
            Line(
                "תנאי תשלום",
                TERMS_HE.get(str(old_terms)) if old_terms else None,
                TERMS_HE[payment_terms],
            )
        )
    if lead_time_days is not None:
        if lead_time_days < 0:
            raise fail("זמן אספקה אינו יכול להיות שלילי", "lead_time_days must be >= 0")
        if lead_time_days != partner.get("lead_time_days"):
            body["lead_time_days"] = lead_time_days
            lines.append(
                Line("זמן אספקה (ימים)", str(partner.get("lead_time_days")), str(lead_time_days))
            )
    if any(v is not None for v in (phone, email, contact_name)) and (
        change := _contacts_change(partner, old_name, contact_name, phone, email)
    ):
        body["contacts"] = change[0]
        lines.append(change[1])
    danger = None
    if is_active is not None and is_active != partner.get("is_active"):
        body["is_active"] = is_active
        lines.append(Line("פעיל", YES_NO[bool(partner.get("is_active"))], YES_NO[is_active]))
        if not is_active:
            danger = (
                f"ה{KIND_HE[kind]} יוסתר מבחירה במסמכים חדשים; בצ׳אט זו פעולה שלא מבטלים",
                f"The {kind} will be hidden from new documents; treat this as irreversible from chat",
            )
    _need_changes(body)
    return Plan(
        f"עדכון {KIND_HE[kind]}: {_q(old_name)}",
        f"Update {kind}: {_q(old_name)}",
        lines,
        body,
        fingerprint(
            tool="update_partner",
            kind=kind,
            id=str(partner["id"]),
            updated=str(partner.get("updated_at")),
            body=body,
        ),
        ["partners"],
        entity_id=str(partner["id"]),
        danger=danger,
        extra={"kind": kind},
    )


# --- draft documents -----------------------------------------------------------------------

_PARTNER_KIND = {"receipt": "supplier", "shipment": "customer"}


def _qty_text(qty: Any, uom: Any) -> str:
    return f"{dec_str(Decimal(str(qty)))} {uom}"


_KEPT_FIELDS = ("note", "vehicle_id", "weight_kg", "location_from_id", "location_to_id")


_SIX_PLACES = Decimal("0.000001")


def _merged_line(
    p: PlannedLine, unused: list[dict[str, Any]], default_locs: dict[str, str]
) -> tuple[dict[str, Any], list[Line], dict[str, Any] | None]:
    """The line to send, the card lines for what was dropped on the way, and the exact old line
    it was paired with (None for a new line): the card is built from that pairing.

    The old line is sent verbatim when nothing changed. Otherwise only qty/unit are replaced:
    ``expected_qty`` (stored in base units) is converted to the new unit only when that is exact at
    six decimals, else cleared; ``weight_kg`` described the old quantity, so it is cleared. Both
    are said on the card, never dropped silently.
    """
    item_id = str(p.item["id"])
    name = str(p.item["name_he"])
    old = next((x for x in unused if str(x["item_id"]) == item_id), None)
    if old is None:
        return (
            {
                "item_id": item_id,
                "qty": dec_str(p.qty),
                "uom_code": p.unit.code,
                **default_locs,
            },
            [],
            None,
        )
    unused.remove(old)
    same = Decimal(str(old["qty"])) == p.qty and old["uom_code"] == p.unit.code
    out: dict[str, Any] = {
        "item_id": item_id,
        "qty": str(old["qty"]) if same else dec_str(p.qty),
        "uom_code": old["uom_code"] if same else p.unit.code,
    }
    notes: list[Line] = []
    for key in _KEPT_FIELDS:
        if old.get(key) is None:
            continue
        if key == "weight_kg" and not same:
            notes.append(
                Line(
                    f"משקל / weight: {name}",
                    f"{old[key]} ק״ג",
                    "נמחק: הזינו מחדש במסך המסמך / cleared: re-enter it in the document",
                )
            )
            continue
        out[key] = str(old[key])
    if old.get("expected_qty_base") is not None:
        base = Decimal(str(old["expected_qty_base"]))
        converted = base / p.unit.factor_to_base
        if converted == converted.quantize(_SIX_PLACES):
            out["expected_qty"] = dec_str(converted.quantize(_SIX_PLACES).normalize())
        else:
            notes.append(
                Line(
                    f"כמות צפויה / expected quantity: {name}",
                    f"{dec_str(base)} {p.base_unit}".strip(),
                    "נמחקה: אינה מתחלקת ביחידה החדשה / cleared: not a whole number of the new unit",
                )
            )
    for key, value in default_locs.items():
        out.setdefault(key, value)
    return out, notes, old


async def _refuse_ambiguous_duplicates(
    r: Resolver, planned: list[PlannedLine], old_lines: list[dict[str, Any]]
) -> None:
    """A draft with two lines of one item is edited only by naming every one of them (or none:
    dropping the item is unambiguous)."""
    for item_id in {str(x["item_id"]) for x in old_lines}:
        before = sum(1 for x in old_lines if str(x["item_id"]) == item_id)
        after = sum(1 for p in planned if str(p.item["id"]) == item_id)
        if before > 1 and after not in (0, before):
            name = str((await r.item(item_id))["name_he"])
            raise fail(
                f"בטיוטה יש {before} שורות של {name}: לאיזו שורה הכוונה? ציינו את כל השורות של הפריט",
                f"the draft has {before} lines of this item ({name}): which line do you mean? "
                "give every line of the item",
            )


async def _lines_change(
    r: Resolver, doc: dict[str, Any], lines: list[LineArg]
) -> tuple[list[dict[str, Any]], dict[str, Any], list[Line]]:
    kind = str(doc["kind"])
    if kind == "adjustment":
        raise fail(
            "אי אפשר להחליף שורות של התאמה; בטל וצור התאמה חדשה",
            "the lines of an adjustment cannot be replaced; cancel it and create a new one",
        )
    validate_lines(lines)
    planned = await r.plan_lines(lines)
    old_lines = list(doc.get("lines") or [])
    default_locs: dict[str, str] = {}
    if kind == "transfer":
        first = (old_lines or [{}])[0]
        if not first.get("location_from_id") or not first.get("location_to_id"):
            raise fail("בהעברה חסרים מיקומים", "the transfer has no locations to keep")
        default_locs = {
            "location_from_id": str(first["location_from_id"]),
            "location_to_id": str(first["location_to_id"]),
        }
    await _refuse_ambiguous_duplicates(r, planned, old_lines)
    unused = list(old_lines)
    merged = [_merged_line(p, unused, default_locs) for p in planned]
    new_lines = [line for line, _, _ in merged]
    card: list[Line] = []
    for p, (_, notes, old) in zip(planned, merged, strict=True):
        before = _qty_text(old["qty"], old["uom_code"]) if old else None
        if before != _qty_text(p.qty, p.unit.code):
            card.append(Line(str(p.item["name_he"]), before, f"{dec_str(p.qty)} {p.unit.name_he}"))
        card.extend(notes)
    for left in unused:  # old lines nothing was paired with are removed
        name = str((await r.item(str(left["item_id"])))["name_he"])
        card.append(Line(name, _qty_text(left["qty"], left["uom_code"]), "הוסר"))
    parts = {"lines": lines_fingerprint(planned), "full_lines": new_lines}
    return new_lines, parts, card


async def _partner_change(r: Resolver, kind: str, partner_id: str) -> tuple[str, Line]:
    if kind not in _PARTNER_KIND:
        raise fail("למסמך הזה אין לקוח או ספק", f"a {kind} has no partner")
    pkind = _PARTNER_KIND[kind]
    partner = await r.partner(pkind, partner_id)
    return str(partner["id"]), Line(KIND_HE[pkind], None, str(partner["name"]))


def _meta_card(doc: dict[str, Any], meta: dict[str, Any]) -> list[Line]:
    card = []
    for key, label in (
        ("external_ref", "מספר תעודה"),
        ("occurred_at", "תאריך"),
        ("notes", "הערות"),
    ):
        if key not in meta:
            continue
        old_value = doc.get(key)
        if key == "occurred_at":
            card.append(
                Line(label, str(old_value)[:10] if old_value else None, str(meta[key])[:10])
            )
        else:
            card.append(Line(label, _q(old_value) if old_value else None, _q(meta[key])))
    return card


def one_partner(
    partner_id: str | None, customer_id: str | None, supplier_id: str | None
) -> str | None:
    """The one partner a draft edit names: `customer_id` / `supplier_id` are aliases of `partner_id`
    (the create tools use them, so the model reaches for them here too)."""
    given = {p for p in (partner_id, customer_id, supplier_id) if p}
    if len(given) > 1:
        raise fail("ציינו לקוח או ספק אחד בלבד", "name one partner only (they differ)")
    return next(iter(given), None)


async def plan_update_draft(
    r: Resolver,
    document_id: str,
    *,
    lines: list[LineArg] | None,
    partner_id: str | None,
    notes: str | None,
    external_ref: str | None,
    occurred_on: date | None,
    reason_code: str | None,
) -> Plan:
    doc = await r.backend.get(f"/api/v1/documents/{document_id}")
    if doc["status"] != "draft":
        raise fail(
            f"אפשר לערוך רק טיוטה; המסמך במצב {doc['status']}. אפשר לבטל אותו או ליצור חדש.",
            f"only a draft can be edited; this document is {doc['status']}",
        )
    kind = str(doc["kind"])
    body: dict[str, Any] = {}
    card: list[Line] = []
    parts: dict[str, Any] = {}
    if lines is not None:
        body["lines"], parts, card = await _lines_change(r, doc, lines)
    if partner_id is not None:
        partner_id_new, partner_line = await _partner_change(r, kind, partner_id)
        body["partner_id"] = parts["partner"] = partner_id_new
        card.append(partner_line)
    if external_ref is not None and kind not in _PARTNER_KIND:
        raise fail("למסמך הזה אין מספר תעודה", f"a {kind} has no external reference")
    meta = doc_meta(notes, external_ref, occurred_on)
    body.update(meta)
    card.extend(_meta_card(doc, meta))
    if reason_code is not None:
        if kind != "adjustment":
            raise fail("סיבה קיימת רק בהתאמה", "a reason applies to adjustments only")
        reason = await r.reason(reason_code)
        body["reason_code"] = str(reason["code"])
        card.append(Line("סיבה", after=str(reason["name_he"])))
    _need_changes(body)
    number = doc.get("display_number") or "טיוטה"
    return Plan(
        f"עריכת טיוטה {number}",
        f"Edit draft {number}",
        card,
        body,
        fingerprint(
            tool="update_draft_document",
            doc=str(document_id),
            meta=meta,
            reason=body.get("reason_code"),
            **parts,
        ),
        ["documents"],
        entity_id=str(document_id),
        version=int(doc["version"]),
    )


# --- stock count ---------------------------------------------------------------------------


async def plan_adjust_multi(
    r: Resolver,
    lines: list[AdjustLineArg],
    reason_code: str,
    note: str | None,
    *,
    max_lines: int,
) -> tuple[Plan, list[AdjustPlan]]:
    if not lines:
        raise fail("חובה לפחות שורה אחת", "at least one line is required")
    if len(lines) > max_lines:
        raise fail(
            f"עד {max_lines} שורות בכרטיס אחד; פצל לכמה בקשות",
            f"at most {max_lines} lines on one card; split the request",
        )
    plans: list[AdjustPlan] = []
    seen: set[str] = set()
    for index, line in enumerate(lines, start=1):
        try:
            one = await r.plan_adjustment(
                line.item_sku, line.action, line.quantity, line.unit, reason_code, note
            )
        except SearchFirstError:
            raise
        except ToolError as exc:
            text = str(exc).removeprefix("validation.failed:").strip()
            raise fail(f"שורה {index}: {text}", f"line {index}: {text}") from exc
        key = str(one.item["id"])
        if key in seen:
            raise fail(
                f"הפריט {one.item['sku']} מופיע פעמיים", f"item {one.item['sku']} appears twice"
            )
        seen.add(key)
        plans.append(one)
    body: dict[str, Any] = {
        "reason_code": plans[0].reason["code"],
        "lines": [
            {"item_id": str(p.item["id"]), "qty": dec_str(p.delta_base), "uom_code": p.base_unit}
            for p in plans
        ],
    }
    if note is not None:
        body["notes"] = note
    card = [
        Line(
            str(p.item["name_he"]),
            f"{dec_str(p.on_hand)} {p.base_unit}",
            f"{dec_str(p.after)} {p.base_unit}",
        )
        for p in plans
    ]
    card.append(Line("סיבה", after=str(plans[0].reason["name_he"])))
    if note is not None:
        card.append(Line("הערה", after=_q(note)))
    plan = Plan(
        f"התאמת מלאי: {len(plans)} פריטים",
        f"Adjust stock: {len(plans)} items",
        card,
        body,
        fingerprint(tool="adjust_stock_multi", plans=[p.fingerprint() for p in plans]),
        ["stock", "documents", "items"],
    )
    return plan, plans


# --- fleet ---------------------------------------------------------------------------------

_VEHICLE_LABELS: Final = {
    "name": "שם",
    "plate": "מספר רישוי",
    "kind": "סוג",
    "payload_kg": "משקל מרבי (ק״ג)",
    "cargo_length_m": "אורך תא מטען (מ׳)",
    "cargo_width_m": "רוחב תא מטען (מ׳)",
    "cargo_height_m": "גובה תא מטען (מ׳)",
    "driver_name": "נהג",
    "is_active": "פעיל",
}


def _vehicle_dims(values: dict[str, Decimal | None]) -> dict[str, str]:
    return {
        k: dec_str(_positive(_VEHICLE_LABELS[k], v)) for k, v in values.items() if v is not None
    }


def _vehicle_value(key: str, value: Any) -> str | None:
    if value is None:
        return None
    if key == "kind":
        return VEHICLE_KIND_HE.get(str(value), str(value))
    if key == "is_active":
        return YES_NO[bool(value)]
    if key in ("name", "plate", "driver_name"):
        return _q(value)
    return dec_str(Decimal(str(value)))


def _check_plate(plate: str) -> None:
    if not PLATE.fullmatch(plate):
        raise fail("מספר הרישוי בפורמט 12-345-67", "the plate must look like 12-345-67")


async def _plate_taken(r: Resolver, plate: str, own_id: str | None) -> bool:
    rows = list((await r.backend.get("/api/v1/vehicles", {"limit": 200}))["items"])
    return any(str(v["plate"]) == plate and str(v["id"]) != own_id for v in rows)


async def plan_create_vehicle(
    r: Resolver,
    *,
    name: str,
    plate: str,
    kind: str,
    payload_kg: Decimal,
    cargo_length_m: Decimal,
    cargo_width_m: Decimal,
    cargo_height_m: Decimal,
    driver_name: str | None,
) -> Plan:
    name = _text("name", name, 100, "השם")
    _check_plate(plate)
    dims = _vehicle_dims(
        dict(
            zip(
                DIMENSION_KEYS,
                (payload_kg, cargo_length_m, cargo_width_m, cargo_height_m),
                strict=True,
            )
        )
    )
    if await _plate_taken(r, plate, None):
        raise fail(
            f"רכב עם מספר הרישוי {plate} כבר קיים", f"a vehicle with plate {plate} already exists"
        )
    body: dict[str, Any] = {"name": name, "plate": plate, "kind": kind, **dims}
    if driver_name is not None:
        body["driver_name"] = _text("driver_name", driver_name, 100, "שם הנהג")
    card = [Line(_VEHICLE_LABELS[k], after=_vehicle_value(k, v)) for k, v in body.items()]
    return Plan(
        f"הוספת רכב: {_q(name)}",
        f"Add vehicle: {_q(name)}",
        card,
        body,
        fingerprint(tool="create_vehicle", body=body),
        ["documents"],
    )


async def plan_update_vehicle(
    r: Resolver,
    vehicle_id: str,
    *,
    name: str | None,
    plate: str | None,
    kind: str | None,
    dims: dict[str, Decimal | None],
    driver_name: str | None,
    is_active: bool | None,
) -> Plan:
    vehicle = await r.vehicle(vehicle_id)
    if plate is not None:
        _check_plate(plate)
    given: dict[str, Any] = {
        "name": _text("name", name, 100, "השם") if name is not None else None,
        "plate": plate,
        "kind": kind,
        "driver_name": driver_name,
        "is_active": is_active,
        **_vehicle_dims(dims),
    }
    body: dict[str, Any] = {}
    card: list[Line] = []
    for key, value in given.items():
        if value is None:
            continue
        old = vehicle.get(key)
        same = old is not None and (
            Decimal(str(old)) == Decimal(str(value)) if key in DIMENSION_KEYS else old == value
        )
        if same:
            continue
        body[key] = value
        card.append(
            Line(_VEHICLE_LABELS[key], _vehicle_value(key, old), _vehicle_value(key, value))
        )
    _need_changes(body)
    if "plate" in body and await _plate_taken(r, str(body["plate"]), str(vehicle["id"])):
        raise fail(
            f"רכב עם מספר הרישוי {plate} כבר קיים", f"a vehicle with plate {plate} already exists"
        )
    title = _q(vehicle["name"])
    return Plan(
        f"עדכון רכב: {title}",
        f"Update vehicle: {title}",
        card,
        body,
        fingerprint(
            tool="update_vehicle",
            id=str(vehicle["id"]),
            updated=str(vehicle.get("updated_at")),
            body=body,
        ),
        ["documents"],
        entity_id=str(vehicle["id"]),
    )


# --- docks ---------------------------------------------------------------------------------


async def _truck_context(
    r: Resolver, document_id: str, vehicle_id: str
) -> tuple[dict[str, Any], dict[str, Any]]:
    doc = await r.backend.get(f"/api/v1/documents/{document_id}")
    if doc["kind"] != "shipment":
        raise fail("מזח שייך למשלוח בלבד", "a dock belongs to a shipment")
    return doc, await r.vehicle(vehicle_id)


async def plan_set_dock(
    r: Resolver, document_id: str, vehicle_id: str, location: str | None, dock_id: str | None
) -> Plan:
    doc, vehicle = await _truck_context(r, document_id, vehicle_id)
    loc = await r.warehouse(location)
    if dock_id is not None and not DOCK_ID.fullmatch(dock_id):
        raise fail("מזהה המזח אינו תקין", "the dock id is not valid")
    rows = await r.backend.get("/api/v1/docks", {"location_id": loc["id"]})
    current = next(
        (
            x
            for x in rows
            if str(x["document_id"]) == str(document_id)
            and str(x["vehicle_id"]) == str(vehicle["id"])
        ),
        None,
    )
    body: dict[str, Any] = {"location_id": str(loc["id"])}
    if dock_id is not None:
        body["dock_id"] = dock_id
    card = [
        Line("משלוח", after=str(doc.get("display_number") or "טיוטה")),
        Line("משאית", after=f"{vehicle['name']} ({vehicle['plate']})"),
        Line("מחסן", after=str(loc["name"])),
        Line(
            "מזח",
            str(current["dock_id"]) if current and current.get("dock_id") else None,
            dock_id or "ללא מזח מוגדר",
        ),
    ]
    return Plan(
        f"הצבת משאית במזח: {vehicle['name']}",
        f"Put truck at dock: {vehicle['name']}",
        card,
        body,
        fingerprint(
            tool="set_truck_dock",
            doc=str(document_id),
            vehicle=str(vehicle["id"]),
            location=str(loc["id"]),
            dock=dock_id,
            current=current.get("dock_id") if current else None,
        ),
        ["documents"],
        entity_id=str(document_id),
        extra={"vehicle_id": str(vehicle["id"])},
    )


async def plan_clear_dock(r: Resolver, document_id: str, vehicle_id: str) -> Plan:
    doc, vehicle = await _truck_context(r, document_id, vehicle_id)
    card = [
        Line("משלוח", after=str(doc.get("display_number") or "טיוטה")),
        Line("משאית", after=f"{vehicle['name']} ({vehicle['plate']})"),
        Line("מזח", after="יוסר"),
    ]
    return Plan(
        f"הסרת משאית מהמזח: {vehicle['name']}",
        f"Take truck off the dock: {vehicle['name']}",
        card,
        {},
        fingerprint(tool="clear_truck_dock", doc=str(document_id), vehicle=str(vehicle["id"])),
        ["documents"],
        entity_id=str(document_id),
        extra={"vehicle_id": str(vehicle["id"])},
    )


# --- units of one item ---------------------------------------------------------------------


@dataclass(frozen=True)
class UnitSet:
    code: str
    factor: Decimal


def chain(
    base: str, factors: dict[str, Decimal], parents: dict[str, str | None]
) -> list[tuple[str, str | None, Decimal | None]]:
    """(code, parent, factor_to_parent) per unit: keep the old parent when it divides evenly."""
    out: list[tuple[str, str | None, Decimal | None]] = [(base, None, None)]
    for code, factor in sorted(factors.items(), key=lambda kv: (kv[1], kv[0])):
        if code == base:
            continue
        parent = parents.get(code)
        parent_factor = factors.get(parent) if parent else None
        ratio = factor / parent_factor if parent_factor else None
        if (
            parent is None
            or ratio is None
            or parent_factor is None
            or parent_factor >= factor
            or ratio != ratio.to_integral_value()
        ):
            parent, ratio = base, factor
        out.append((code, parent, ratio))
    return out


async def plan_item_units(r: Resolver, item_sku: str, units: list[UnitSet]) -> Plan:
    item = await r.item(item_sku)
    base = str(item["base_uom_code"])
    if not units:
        raise fail("לא צוינו יחידות", "no units were given")
    current = await r.backend.get(f"/api/v1/items/{item['id']}/units")
    old_factors = {str(n["uom_code"]): Decimal(str(n["factor_to_base"])) for n in current}
    parents = {str(n["uom_code"]): n.get("parent_uom_code") for n in current}
    rounding = {str(n["uom_code"]): n.get("rounding", "nearest") for n in current}
    # The admin's unit order is kept: a node without `sort` would reset every unit to 0.
    sorts = {str(n["uom_code"]): int(n.get("sort") or 0) for n in current}
    next_sort = max(sorts.values(), default=0) + 1
    new_factors = dict(old_factors) | {base: Decimal(1)}
    names = {str(u["code"]): str(u["name_he"]) for u in await r.uoms()}
    card: list[Line] = []
    changed: dict[str, str] = {}
    for u in units:
        code = str((await r.base_uom(u.code))["code"])
        if code == base:
            raise fail("יחידת הבסיס היא תמיד 1", "the base unit is always 1")
        factor = _positive("המקדם", u.factor)
        if old_factors.get(code) == factor:
            continue
        new_factors[code] = factor
        changed[code] = dec_str(factor)
        before = (
            f"{dec_str(old_factors[code])} {base}" if code in old_factors else "יחידה חדשה לפריט"
        )
        card.append(Line(f"1 {names.get(code, code)} =", before, f"{dec_str(factor)} {base}"))
    if not changed:
        raise fail("המקדמים כבר כך; אין מה לשנות", "the factors are already so; nothing to change")
    nodes: list[dict[str, Any]] = []
    for code, parent, ratio in chain(base, new_factors, parents):
        if code not in sorts:  # a unit the item did not have: after the existing ones
            sorts[code] = next_sort
            next_sort += 1
        nodes.append(
            {
                "uom_code": code,
                "parent_uom_code": parent,
                "factor_to_parent": dec_str(ratio) if ratio is not None else None,
                "rounding": rounding.get(code, "nearest"),
                "sort": sorts[code],
            }
        )
    card.append(Line("שים לב", after="המקדם משפיע על כל חישובי הקרטונים והמשטחים של הפריט"))
    name = _q(item["name_he"])
    return Plan(
        f"שינוי יחידות: {name}",
        f"Change units: {name}",
        card,
        {"units": nodes},
        fingerprint(
            tool="update_item_units",
            item=str(item["id"]),
            changed=changed,
            all={k: dec_str(v) for k, v in sorted(new_factors.items())},
        ),
        ["items"],
        entity_id=str(item["id"]),
        version=int(item["version"]),
    )


# --- locations, categories -----------------------------------------------------------------


async def plan_create_location(
    r: Resolver, name: str, code: str | None, parent: str | None
) -> Plan:
    name = _text("name", name, MAX_NAME, "השם")
    rows = list((await r.backend.get("/api/v1/locations", {"include_retired": True}))["items"])
    if any(norm(str(x["name"])) == norm(name) for x in rows) or (
        code and any(norm(str(x.get("code") or "")) == norm(code) for x in rows)
    ):
        raise fail(
            f"מיקום בשם {name!r} או בקוד הזה כבר קיים",
            f"location {name!r} or this code already exists",
        )
    body: dict[str, Any] = {"name": name}
    card = [Line("שם", after=_q(name))]
    if code is not None:
        body["code"] = _text("code", code, MAX_CODE, "הקוד")
        card.append(Line("קוד", after=_q(body["code"])))
    if parent is not None:
        parent_loc = await r.location(parent)
        body["parent_id"] = str(parent_loc["id"])
        card.append(Line("בתוך", after=str(parent_loc["name"])))
    return Plan(
        f"יצירת מיקום: {_q(name)}",
        f"Create location: {_q(name)}",
        card,
        body,
        fingerprint(tool="create_location", body=body),
        ["stock"],
    )


async def plan_update_location(
    r: Resolver, location: str, *, name: str | None, code: str | None, is_active: bool | None
) -> Plan:
    loc = await r.location(location, include_retired=True)
    if loc.get("is_system"):
        raise fail("מיקום מערכת אינו ניתן לשינוי", "a system location cannot be changed")
    body: dict[str, Any] = {}
    card: list[Line] = []
    held_count: int | None = None
    if name is not None and name.strip() != loc["name"]:
        body["name"] = _text("name", name, MAX_NAME, "השם")
        card.append(Line("שם", _q(loc["name"]), _q(body["name"])))
    if code is not None and code != loc.get("code"):
        body["code"] = _text("code", code, MAX_CODE, "הקוד")
        card.append(Line("קוד", _q(loc["code"]) if loc.get("code") else None, _q(body["code"])))
    if is_active is not None and is_active != loc.get("is_active"):
        body["is_active"] = is_active
        card.append(Line("פעיל", YES_NO[bool(loc.get("is_active"))], YES_NO[is_active]))
        if not is_active:
            if loc.get("is_default"):
                raise fail(
                    "אי אפשר לסגור את מיקום ברירת המחדל", "the default location cannot be retired"
                )
            held = await r.backend.get(
                "/api/v1/stock/balances", {"location_id": loc["id"], "include_children": True}
            )
            held_count = sum(1 for b in held["items"] if Decimal(str(b["on_hand"])) != 0)
            card.append(Line("פריטים עם מלאי במיקום", after=str(held_count)))
    _need_changes(body)
    return Plan(
        f"עדכון מיקום: {_q(loc['name'])}",
        f"Update location: {_q(loc['name'])}",
        card,
        body,
        fingerprint(
            tool="update_location",
            id=str(loc["id"]),
            updated=str(loc.get("updated_at")),
            held=held_count,
            body=body,
        ),
        ["stock"],
        entity_id=str(loc["id"]),
    )


def _check_slug(slug: str) -> None:
    if not SLUG.fullmatch(slug):
        raise fail(
            "המזהה באותיות לועזיות קטנות, ספרות ומקף",
            "the slug is lowercase latin letters, digits and dashes",
        )


async def plan_create_category(
    r: Resolver, slug: str, name_he: str, name_en: str | None, sort: int | None
) -> Plan:
    _check_slug(slug)
    name_he = _text("name_he", name_he, MAX_NAME, "השם")
    rows = list((await r.backend.get("/api/v1/categories"))["items"])
    if any(str(x["slug"]) == slug or norm(str(x["name_he"])) == norm(name_he) for x in rows):
        raise fail(
            f"קטגוריה {name_he!r} או המזהה {slug!r} כבר קיימים",
            f"category {name_he!r} or slug {slug!r} already exists",
        )
    body: dict[str, Any] = {"slug": slug, "name_he": name_he}
    card = [Line("שם", after=_q(name_he)), Line("מזהה", after=_q(slug))]
    if name_en is not None:
        body["name_en"] = _text("name_en", name_en, MAX_NAME, "השם באנגלית")
        card.append(Line("שם באנגלית", after=_q(body["name_en"])))
    if sort is not None:
        body["sort"] = sort
    return Plan(
        f"יצירת קטגוריה: {_q(name_he)}",
        f"Create category: {_q(name_he)}",
        card,
        body,
        fingerprint(tool="create_category", body=body),
        ["items"],
    )


async def plan_update_category(
    r: Resolver,
    category: str,
    *,
    slug: str | None,
    name_he: str | None,
    name_en: str | None,
    sort: int | None,
) -> Plan:
    cat = await r.category(category)
    body: dict[str, Any] = {}
    card: list[Line] = []
    if slug is not None and slug != cat["slug"]:
        _check_slug(slug)
        body["slug"] = slug
        card.append(Line("מזהה", _q(cat["slug"]), _q(slug)))
    if name_he is not None and name_he.strip() != cat["name_he"]:
        body["name_he"] = _text("name_he", name_he, MAX_NAME, "השם")
        card.append(Line("שם", _q(cat["name_he"]), _q(body["name_he"])))
    if name_en is not None and name_en != cat.get("name_en"):
        body["name_en"] = _text("name_en", name_en, MAX_NAME, "השם באנגלית")
        card.append(
            Line(
                "שם באנגלית",
                _q(cat["name_en"]) if cat.get("name_en") else None,
                _q(body["name_en"]),
            )
        )
    if sort is not None and sort != cat.get("sort"):
        body["sort"] = sort
        card.append(Line("סדר", str(cat.get("sort")), str(sort)))
    _need_changes(body)
    if "slug" in body or "name_he" in body:
        rows = list((await r.backend.get("/api/v1/categories"))["items"])
        for x in rows:
            if str(x["id"]) != str(cat["id"]) and (
                ("slug" in body and x["slug"] == body["slug"])
                or ("name_he" in body and norm(str(x["name_he"])) == norm(body["name_he"]))
            ):
                raise fail(
                    "קטגוריה עם השם או המזהה הזה כבר קיימת",
                    "a category with this name or slug already exists",
                )
    return Plan(
        f"עדכון קטגוריה: {_q(cat['name_he'])}",
        f"Update category: {_q(cat['name_he'])}",
        card,
        body,
        fingerprint(
            tool="update_category",
            id=str(cat["id"]),
            updated=str(cat.get("updated_at")),
            body=body,
        ),
        ["items"],
        entity_id=str(cat["id"]),
    )


# --- units of measure and adjustment reasons ------------------------------------------------

# The backend's own patterns (UomCode ^[a-z_]{1,16}$, ReasonCode ^[a-z_]{1,32}$): a code the card
# shows must be one the POST accepts, so no digits.
CODE: Final = re.compile(r"[a-z_]{1,16}")
REASON_CODE: Final = re.compile(r"[a-z_]{1,32}")
MAX_PRECISION: Final = 6


async def plan_create_uom(
    r: Resolver, code: str, name_he: str, name_en: str | None, precision: int, *, is_weight: bool
) -> Plan:
    if not CODE.fullmatch(code):
        raise fail(
            "הקוד באותיות לועזיות קטנות (עד 16)",
            "the code is lowercase latin letters and underscore only (max 16)",
        )
    if not 0 <= precision <= MAX_PRECISION:
        raise fail(f"דיוק בין 0 ל-{MAX_PRECISION}", f"precision must be 0-{MAX_PRECISION}")
    name_he = _text("name_he", name_he, MAX_NAME, "השם")
    rows = await r.uoms()
    if any(str(u["code"]) == code or norm(str(u["name_he"])) == norm(name_he) for u in rows):
        raise fail(
            f"יחידה בקוד {code!r} או בשם {name_he!r} כבר קיימת",
            f"a unit with code {code!r} or name {name_he!r} already exists",
        )
    body: dict[str, Any] = {
        "code": code,
        "name_he": name_he,
        "precision": precision,
        "is_weight": is_weight,
    }
    card = [
        Line("קוד", after=_q(code)),
        Line("שם", after=_q(name_he)),
        Line("מספר ספרות אחרי הנקודה", after=str(precision)),
        Line("יחידת משקל", after=YES_NO[is_weight]),
    ]
    if name_en is not None:
        body["name_en"] = _text("name_en", name_en, MAX_NAME, "השם באנגלית")
        card.append(Line("שם באנגלית", after=_q(body["name_en"])))
    return Plan(
        f"יצירת יחידת מידה: {_q(name_he)}",
        f"Create unit of measure: {_q(name_he)}",
        card,
        body,
        fingerprint(tool="create_uom", body=body),
        ["items"],
    )


async def plan_update_uom(
    r: Resolver, unit: str, *, name_he: str | None, name_en: str | None
) -> Plan:
    uom = await r.base_uom(unit)
    body: dict[str, Any] = {}
    card: list[Line] = []
    if name_he is not None and name_he.strip() != uom["name_he"]:
        body["name_he"] = _text("name_he", name_he, MAX_NAME, "השם")
        card.append(Line("שם", _q(uom["name_he"]), _q(body["name_he"])))
    if name_en is not None and name_en != uom.get("name_en"):
        body["name_en"] = _text("name_en", name_en, MAX_NAME, "השם באנגלית")
        card.append(
            Line(
                "שם באנגלית",
                _q(uom["name_en"]) if uom.get("name_en") else None,
                _q(body["name_en"]),
            )
        )
    _need_changes(body)
    return Plan(
        f"שינוי שם יחידת מידה: {_q(uom['name_he'])}",
        f"Rename unit of measure: {_q(uom['name_he'])}",
        card,
        body,
        fingerprint(tool="update_uom", code=str(uom["code"]), body=body),
        ["items"],
        entity_id=str(uom["code"]),
    )


async def plan_create_reason(
    r: Resolver, code: str, name_he: str, name_en: str | None, *, requires_note: bool
) -> Plan:
    if not REASON_CODE.fullmatch(code):
        raise fail(
            "הקוד באותיות לועזיות קטנות (עד 32)",
            "the code is lowercase latin letters and underscore only (max 32)",
        )
    name_he = _text("name_he", name_he, MAX_NAME, "השם")
    rows = list((await r.backend.get("/api/v1/adjustment-reasons"))["items"])
    if any(str(x["code"]) == code or norm(str(x["name_he"])) == norm(name_he) for x in rows):
        raise fail(
            f"סיבה בקוד {code!r} או בשם {name_he!r} כבר קיימת",
            f"a reason with code {code!r} or name {name_he!r} already exists",
        )
    body: dict[str, Any] = {"code": code, "name_he": name_he, "requires_note": requires_note}
    card = [
        Line("קוד", after=_q(code)),
        Line("שם", after=_q(name_he)),
        Line("דורשת הערה", after=YES_NO[requires_note]),
    ]
    if name_en is not None:
        body["name_en"] = _text("name_en", name_en, MAX_NAME, "השם באנגלית")
        card.append(Line("שם באנגלית", after=_q(body["name_en"])))
    return Plan(
        f"יצירת סיבת התאמה: {_q(name_he)}",
        f"Create adjustment reason: {_q(name_he)}",
        card,
        body,
        fingerprint(tool="create_adjustment_reason", body=body),
        ["stock"],
    )


async def plan_update_reason(
    r: Resolver,
    reason: str,
    *,
    name_he: str | None,
    name_en: str | None,
    requires_note: bool | None,
    is_active: bool | None,
) -> Plan:
    rows = list((await r.backend.get("/api/v1/adjustment-reasons"))["items"])
    wanted = norm(reason)
    found = next(
        (x for x in rows if wanted in {norm(str(x["code"])), norm(str(x["name_he"]))}), None
    )
    if found is None:  # a whole word of exactly one reason's name: offered, never picked
        partial = [x for x in rows if wanted and wanted in norm(str(x["name_he"])).split()]
        if len(partial) == 1:
            raise search_first(
                f"סיבת ההתאמה {reason!r} אינה קיימת במדויק. האם הכוונה ל-{partial[0]['code']} "
                f"({partial[0]['name_he']})? שאלו את המשתמש או השתמשו בקוד.",
                f"reason {reason!r} is not an exact code or name. Did you mean "
                f"{partial[0]['code']} ({partial[0]['name_he']})? Ask the user, or use the code.",
            )
    if found is None:
        valid = ", ".join(f"{x['code']} ({x['name_he']})" for x in rows)
        raise fail(
            f"סיבת ההתאמה {reason!r} אינה קיימת. הסיבות: {fence(valid)}",
            f"unknown reason {reason!r}. Valid: {fence(valid)}",
        )
    body: dict[str, Any] = {}
    card: list[Line] = []
    if name_he is not None and name_he.strip() != found["name_he"]:
        body["name_he"] = _text("name_he", name_he, MAX_NAME, "השם")
        card.append(Line("שם", _q(found["name_he"]), _q(body["name_he"])))
    if name_en is not None and name_en != found.get("name_en"):
        body["name_en"] = _text("name_en", name_en, MAX_NAME, "השם באנגלית")
        card.append(
            Line(
                "שם באנגלית",
                _q(found["name_en"]) if found.get("name_en") else None,
                _q(body["name_en"]),
            )
        )
    if requires_note is not None and requires_note != found.get("requires_note"):
        body["requires_note"] = requires_note
        card.append(
            Line("דורשת הערה", YES_NO[bool(found.get("requires_note"))], YES_NO[requires_note])
        )
    if is_active is not None and is_active != found.get("is_active", True):
        body["is_active"] = is_active
        card.append(Line("פעילה", YES_NO[bool(found.get("is_active", True))], YES_NO[is_active]))
    _need_changes(body)
    return Plan(
        f"עדכון סיבת התאמה: {_q(found['name_he'])}",
        f"Update adjustment reason: {_q(found['name_he'])}",
        card,
        body,
        fingerprint(tool="update_adjustment_reason", code=str(found["code"]), body=body),
        ["stock"],
        entity_id=str(found["code"]),
    )
