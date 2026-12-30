from __future__ import annotations

# ruff: noqa: RUF001
# code -> (Hebrew, English). Every code in spec Appendix C must be present.
MESSAGES: dict[str, tuple[str, str]] = {
    "request.malformed": ("הבקשה אינה תקינה", "The request is malformed."),
    "not_found": ("הפריט המבוקש לא נמצא", "The requested resource was not found."),
    "capability.off": ("היכולת אינה פעילה עבור הדייר", "This capability is not active."),
    "version.conflict": (
        "הרשומה שונתה בינתיים על ידי משתמש אחר",
        "The record was changed by someone else; reload and retry.",
    ),
    "stock.busy": (
        "יתרת המלאי נעולה כרגע, נסו שוב",
        "The stock balance is busy; please retry.",
    ),
    "idempotency.in_progress": (
        "בקשה עם אותו מפתח עדיין מתבצעת",
        "A request with the same idempotency key is still running.",
    ),
    "document.not_draft": ("המסמך אינו במצב טיוטה", "The document is not a draft."),
    "document.immutable": ("לא ניתן לשנות מסמך שנרשם", "A posted document cannot be changed."),
    "document.already_reversed": ("המסמך כבר בוטל", "The document has already been reversed."),
    "document.already_posted": ("המסמך כבר נרשם", "The document has already been posted."),
    "receipt.duplicate_external_ref": (
        "קבלה עם אותה אסמכתא חיצונית כבר קיימת",
        "A receipt with this external reference already exists.",
    ),
    "item.in_use": ("הפריט בשימוש ולא ניתן למחיקה", "The item is in use and cannot be deleted."),
    "item.sku_locked": (
        "לא ניתן לשנות מק״ט של פריט שיש לו תנועות",
        "The SKU cannot be changed once the item has activity.",
    ),
    "category.in_use": (
        "הקטגוריה בשימוש ולא ניתנת למחיקה",
        "The category is in use and cannot be deleted.",
    ),
    "uom.in_use": (
        "יחידת המידה בשימוש ולא ניתנת למחיקה",
        "The unit of measure is in use and cannot be deleted.",
    ),
    "customer.in_use": (
        "הלקוח בשימוש ולא ניתן למחיקה",
        "The customer is in use and cannot be deleted.",
    ),
    "supplier.in_use": (
        "הספק בשימוש ולא ניתן למחיקה",
        "The supplier is in use and cannot be deleted.",
    ),
    "adjustment_reason.in_use": (
        "סיבת ההתאמה בשימוש ולא ניתנת למחיקה",
        "The adjustment reason is in use and cannot be deleted.",
    ),
    "location.not_empty": (
        "במיקום יש עדיין מלאי ולא ניתן להוציא אותו משימוש",
        "The location still holds stock and cannot be retired.",
    ),
    "location.protected": (
        "לא ניתן לשנות מיקום מערכת, מיקום ברירת מחדל או תא מדף ישירות",
        "System, default and rack-slot locations cannot be changed directly.",
    ),
    "validation.failed": ("הנתונים שנשלחו אינם תקינים", "Request validation failed."),
    "location.not_internal": (
        "המיקום אינו מיקום פנימי במחסן",
        "The location is not an internal warehouse location.",
    ),
    "location.inactive": ("המיקום הוצא משימוש", "The location has been retired."),
    "location.not_warehouse": (
        "המיקום אינו מחסן פעיל (מיקום פנימי ברמה העליונה)",
        "The location is not an active warehouse (an internal root location).",
    ),
    "stock.negative": (
        "הפעולה תגרום ליתרת מלאי שלילית",
        "The operation would make the stock balance negative.",
    ),
    "uom.not_defined_for_item": (
        "יחידת המידה אינה מוגדרת עבור הפריט",
        "The unit of measure is not defined for this item.",
    ),
    "uom.cycle": ("היררכיית יחידות המידה יוצרת מעגל", "The unit hierarchy contains a cycle."),
    "uom.parent_missing": (
        "יחידת האב של יחידת המידה חסרה",
        "The parent unit of measure is missing.",
    ),
    "uom.base_missing": (
        "יחידת הבסיס של הפריט חסרה",
        "The item has no base unit of measure.",
    ),
    "uom.weight_not_countable": (
        "יחידת משקל אינה ניתנת לספירה",
        "A weight unit cannot be used as a countable unit.",
    ),
    "uom.factor_invalid": (
        "מקדם ההמרה של יחידת המידה אינו תקין",
        "The unit conversion factor is invalid.",
    ),
    "document.no_lines": ("למסמך אין שורות", "The document has no lines."),
    "document.item_inactive": (
        "המסמך מכיל פריט שאינו פעיל",
        "The document contains an inactive item.",
    ),
    "document.partner_mismatch": (
        "הלקוח או הספק אינם מתאימים לסוג המסמך",
        "The partner does not match the document type.",
    ),
    "adjustment.reason_note_required": (
        "סיבת ההתאמה דורשת הערה",
        "This adjustment reason requires a note.",
    ),
    "adjustment.reason_unknown": ("סיבת ההתאמה אינה מוכרת", "The adjustment reason is unknown."),
    "document.approval_required": (
        "המסמך דורש אישור לפני רישום",
        "The document requires approval before posting.",
    ),
    "capability.dependency_missing": (
        "חסרה יכולת נדרשת שהיכולת תלויה בה",
        "A required capability dependency is missing.",
    ),
    "capability.unknown": ("היכולת אינה מוכרת", "The capability is unknown."),
    "idempotency.mismatch": (
        "אותו מפתח שימש עם גוף בקשה שונה",
        "The idempotency key was already used with a different request body.",
    ),
    "idempotency.required": (
        "חסר מפתח אידמפוטנטיות תקין",
        "A valid Idempotency-Key header is required.",
    ),
    "vehicle.in_use": (
        "המשאית רשומה במשלוחים ולא ניתן למחוק אותה; אפשר להוציא אותה משימוש",
        "The vehicle carries shipments and cannot be deleted; retire it instead.",
    ),
    "vehicle.inactive": (
        "המשאית אינה בשימוש",
        "The vehicle is retired.",
    ),
    "dock.taken": (
        "הרמפה כבר תפוסה על ידי משאית אחרת",
        "The dock is already taken by another truck.",
    ),
    "dock.unknown": (
        "הרמפה אינה קיימת במחסן",
        "The warehouse has no such dock.",
    ),
    "document.kind_mismatch": (
        "הפעולה מתאימה למשלוח בלבד",
        "This only applies to a shipment.",
    ),
    "shipment.overweight": (
        "המטען כבד מהמשקל המותר למשאית",
        "The load is heavier than the vehicle's payload.",
    ),
    "shipment.over_capacity": (
        "אין במשאית מקום לכל המשטחים",
        "The vehicle has no room for all the pallets.",
    ),
    "auth.invalid_credentials": (
        "האימייל או הסיסמה שגויים",
        "The email or password is wrong.",
    ),
    "auth.unauthenticated": (
        "יש להתחבר כדי להמשיך",
        "Sign in to continue.",
    ),
    "auth.csrf_invalid": (
        "אסימון האבטחה של הבקשה חסר או שגוי, רעננו את הדף ונסו שוב",
        "The CSRF token is missing or wrong; reload the page and try again.",
    ),
    "auth.mfa_required": (
        "יש להשלים אימות דו-שלבי כדי להמשיך",
        "Two-step verification is required to continue.",
    ),
    "auth.mfa_invalid": (
        "קוד האימות שגוי",
        "The verification code is wrong.",
    ),
    "auth.forbidden": (
        "אין לך הרשאה לבצע פעולה זו",
        "You are not allowed to do this.",
    ),
    "auth.last_admin": (
        "אי אפשר להסיר או להשבית את המנהל הפעיל האחרון",
        "The last active admin cannot be demoted or deactivated.",
    ),
    "auth.totp_already_enabled": (
        "אימות דו-שלבי כבר פעיל",
        "Two-step verification is already on.",
    ),
    "auth.totp_not_enrolled": (
        "יש להתחיל הרשמה לאימות דו-שלבי תחילה",
        "Start two-step enrolment first.",
    ),
    "auth.reset_invalid": (
        "קישור האיפוס אינו תקף או שפג תוקפו",
        "The reset link is invalid, used or expired.",
    ),
    "invitation.invalid": (
        "ההזמנה אינה תקפה, נוצלה או שפג תוקפה",
        "The invitation is invalid, used or expired.",
    ),
    "user.email_taken": (
        "כבר קיים משתמש עם כתובת האימייל הזו",
        "A user with this email already exists.",
    ),
    "assistant.token_invalid": (
        "אסימון העוזר אינו תקף או שפג תוקפו",
        "The assistant token is invalid or has expired.",
    ),
    "assistant.scope_denied": (
        "העוזר אינו מורשה לבצע פעולה זו",
        "The assistant is not allowed to perform this action.",
    ),
    "assistant.unavailable": (
        "העוזר אינו זמין כרגע, נסו שוב בעוד רגע",
        "The assistant is unavailable right now; try again shortly.",
    ),
    "assistant.model_unavailable": (
        "מודל השפה אינו זמין כרגע",
        "The language model is unavailable right now.",
    ),
    "assistant.busy": (
        "העוזר עסוק כרגע בבקשות אחרות, נסו שוב בעוד רגע",
        "The assistant is busy with other requests; try again in a moment.",
    ),
    "assistant.model_mismatch": (
        "מודל השפה אינו הגרסה המאושרת, והעוזר מושבת",
        "The language model is not the approved version; the assistant is disabled.",
    ),
    "assistant.action_expired": (
        "תוקף הפעולה שהוצעה פג, בקשו מהעוזר להציע אותה שוב",
        "The proposed action has expired; ask the assistant to propose it again.",
    ),
    "assistant.action_not_pending": (
        "הפעולה כבר טופלה ואינה ממתינה לאישור",
        "The action has already been handled and is no longer pending.",
    ),
    "assistant.batch_incomplete": (
        "יש להחליט על כל הפעולות הממתינות יחד",
        "Every pending action in the batch must be decided together.",
    ),
    "assistant.turn_in_progress": (
        "העוזר עדיין עונה להודעה הקודמת",
        "The assistant is still answering the previous message.",
    ),
    "assistant.turn_limit": (
        "העוזר הגיע למגבלת הפעולות בתשובה אחת",
        "The assistant reached its limit of steps for one answer.",
    ),
    "rate_limit.exceeded": (
        "יותר מדי בקשות, נסו שוב בעוד רגע",
        "Too many requests; try again shortly.",
    ),
    "assistant.daily_limit": (
        "הושגה מגבלת ההודעות היומית לעוזר",
        "The daily assistant message limit has been reached.",
    ),
    "assistant.conversation_not_found": (
        "השיחה לא נמצאה",
        "The conversation was not found.",
    ),
    "assistant.cancel_not_allowed": (
        "לא ניתן לעצור פעולה שאושרה וכבר מתבצעת",
        "An approved action that is already executing cannot be stopped.",
    ),
    "assistant.message_not_found": (
        "התשובה לא נמצאה",
        "The answer was not found.",
    ),
    "duplicate": ("הערך כבר קיים", "This value already exists."),
    "unknown": ("הערך אינו מוכר", "This value is not known."),
    "not_ready": ("השירות אינו מוכן", "The service is not ready."),
    "internal": ("אירעה שגיאה פנימית", "An internal error occurred."),
}

# Sub-codes that appear only as `errors[].code`, never as a top-level problem `code` (D15).
ERROR_ITEM_CODES: frozenset[str] = frozenset({"duplicate", "unknown"})


# Stored in conversation history (ai-service contract); must equal ai-service/app/schemas.py.
ASSISTANT_SUPERSEDED_TEXT = "הפעולה בוטלה: נשלחה הודעה חדשה"
ASSISTANT_UNKNOWN_TEXT = "הסטטוס לא ידוע: ייתכן שהפעולה בוצעה. בדקו בכלי קריאה לפני שחוזרים עליה."
ASSISTANT_SEAL_TEXT = "לא הצלחתי לענות הפעם."
# Backend-only history texts (the ai-service treats stored history as opaque).
ASSISTANT_CANCELLED_TEXT = "המשתמש עצר את התשובה."
ASSISTANT_DENIED_TEXT = "המשתמש דחה את הפעולה"

DEFAULT_TERMINOLOGY: dict[str, str] = {
    "item": "מוצר",
    "sku": "מק״ט",
    "receipt": "קבלה",
    "shipment": "משלוח",
    "adjustment": "התאמה",
    "customer": "לקוח",
    "supplier": "ספק",
}

# Row labels of `GET /items/{id}/explain` (spec 6.3).
EXPLAIN_LABELS: dict[str, str] = {"on_hand": "במלאי", "reserved": "שמור", "available": "זמין"}

# (kind, name, is_default, is_system): the locations every tenant starts with (spec §5.3).
DEFAULT_LOCATIONS: tuple[tuple[str, str, bool, bool], ...] = (
    ("internal", "מחסן ראשי", True, False),
    ("supplier", "ספקים", False, True),
    ("customer", "לקוחות", False, True),
    ("adjustment", "התאמות", False, True),
)

# (code, name_he, requires_note, sort): the adjustment reasons every tenant starts with
# (spec §5.4; backfilled for existing tenants by 0006, D22).
DEFAULT_ADJUSTMENT_REASONS: tuple[tuple[str, str, bool, int], ...] = (
    ("shrinkage", "פחת", False, 1),
    ("damage", "נזק", False, 2),
    ("count_error", "טעות ספירה", False, 3),
    ("typing_error", "טעות הקלדה", False, 4),
    ("samples", "דוגמאות ללקוח", False, 5),
    ("other", "אחר", True, 6),
)


def message(code: str) -> tuple[str, str]:
    """Return (Hebrew, English) for an error code; unknown codes fall back to `internal`."""
    return MESSAGES.get(code, MESSAGES["internal"])


# Items list facets (backlog IF1): the admin's colour swatches in picker order (`None` = clear
# film), and the patterns for clear film and stretch film (catalog/facets.py).
FACET_CLEAR = "שקוף"
FACET_NEUTRAL = "אפור"  # the fallback paint `#8a9096` is this swatch
# The admin's swatches in picker order. `None` is clear film (never matched by hex or stem).
FACET_SWATCHES: tuple[tuple[str, str | None], ...] = (
    ("שחור", "#25282c"),
    (FACET_CLEAR, None),
    ("לבן", "#f1f0ea"),
    (FACET_NEUTRAL, "#8a9096"),
    ("כחול", "#1f5fa8"),
    ("תכלת", "#6fb1dc"),
    ("ירוק", "#3f7d2a"),
    ("צהוב", "#e2b42b"),
    ("כתום", "#d9772b"),
    ("אדום", "#b3332c"),
    ("סגול", "#6b4fa0"),
    ("חום", "#8a5a33"),
)
FACET_CLEAR_RE = "שקו?[ףפ]|clear|transparent"
FACET_FILM_RE = "מתיחה|stretch"
