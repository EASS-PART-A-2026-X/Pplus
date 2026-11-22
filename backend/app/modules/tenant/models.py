from __future__ import annotations

from pydantic import TypeAdapter
from sqlalchemy import CheckConstraint, Text, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from app.modules.tenant.rules import Rules
from app.modules.tenant.schemas import BusinessHours
from app.platform.json_type import PydanticJSON
from app.platform.orm import Base, IdMixin, TimestampMixin


class Tenant(Base, IdMixin, TimestampMixin):
    """Spec §5.1. RLS: a row is visible only when `app.tenant_id` equals its id."""

    __tablename__ = "tenant"
    __table_args__ = (
        CheckConstraint("profile IN ('basic', 'business', 'advanced')", name="profile"),
        CheckConstraint("tax_id ~ '^[0-9]{9}$'", name="tax_id"),
        CheckConstraint("char_length(address) BETWEEN 1 AND 300", name="address"),
    )

    slug: Mapped[str] = mapped_column(Text, unique=True)
    name_he: Mapped[str] = mapped_column(Text)
    name_en: Mapped[str | None] = mapped_column(Text)
    profile: Mapped[str] = mapped_column(Text)
    capabilities_on: Mapped[list[str]] = mapped_column(
        ARRAY(Text), default=list, server_default=text("'{}'")
    )
    capabilities_off: Mapped[list[str]] = mapped_column(
        ARRAY(Text), default=list, server_default=text("'{}'")
    )
    # JSONB columns (no schema change) validated on the way in and out.
    rules: Mapped[Rules] = mapped_column(PydanticJSON(Rules))
    business_hours: Mapped[BusinessHours] = mapped_column(PydanticJSON(BusinessHours))
    terminology: Mapped[dict[str, str]] = mapped_column(PydanticJSON(TypeAdapter(dict[str, str])))
    # Business profile printed on documents (migration 0008); the logo waits for a file store.
    tax_id: Mapped[str | None] = mapped_column(Text)
    address: Mapped[str | None] = mapped_column(Text)
