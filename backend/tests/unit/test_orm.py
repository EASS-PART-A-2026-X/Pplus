from __future__ import annotations

from sqlalchemy.orm import Mapped, mapped_column

from app.platform.orm import Base, IdMixin, TenantMixin, TimestampMixin, VersionMixin


class _Thing(Base, IdMixin, TenantMixin, TimestampMixin, VersionMixin):
    __tablename__ = "thing_orm_test"
    name: Mapped[str] = mapped_column()


def test_mixin_columns_and_naming_convention() -> None:
    t = _Thing.__table__
    assert {"id", "tenant_id", "created_at", "updated_at", "version", "name"} <= set(t.c.keys())
    assert t.c.id.primary_key
    assert t.c.updated_at.onupdate is not None
    assert t.c.version.default is not None
    assert t.primary_key.name == "pk_thing_orm_test"  # type: ignore[attr-defined]
