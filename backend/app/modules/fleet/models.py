from __future__ import annotations

from decimal import Decimal
from uuid import UUID

from sqlalchemy import Boolean, CheckConstraint, ForeignKey, Numeric, Text, UniqueConstraint, true
from sqlalchemy.orm import Mapped, mapped_column

from app.platform.orm import Base, IdMixin, TimestampMixin

VEHICLE_KINDS = ("light", "medium", "heavy")


class Vehicle(Base, IdMixin, TimestampMixin):
    """A truck that carries shipments (backlog F1). RLS by tenant_id.

    Payload is the legal load in kilograms (gross vehicle weight minus kerb weight); the cargo
    box is measured inside, in metres. Vehicles are retired (`is_active = false`) once a
    document line names them; an unused vehicle can be deleted.
    """

    __tablename__ = "vehicle"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_vehicle_tenant_id_id"),
        UniqueConstraint("tenant_id", "plate", name="uq_vehicle_tenant_id_plate"),
        CheckConstraint("kind IN ('light', 'medium', 'heavy')", name="kind"),
        CheckConstraint(r"plate ~ '^[0-9]{2,3}-[0-9]{2,3}-[0-9]{2,3}$'", name="plate"),
        CheckConstraint("payload_kg > 0", name="payload"),
        CheckConstraint(
            "cargo_length_m > 0 AND cargo_width_m > 0 AND cargo_height_m > 0", name="cargo"
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    name: Mapped[str] = mapped_column(Text)
    plate: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text)
    payload_kg: Mapped[Decimal] = mapped_column(Numeric(10, 1))
    cargo_length_m: Mapped[Decimal] = mapped_column(Numeric(5, 2))
    cargo_width_m: Mapped[Decimal] = mapped_column(Numeric(5, 2))
    cargo_height_m: Mapped[Decimal] = mapped_column(Numeric(5, 2))
    driver_name: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    created_by: Mapped[UUID | None] = mapped_column()
