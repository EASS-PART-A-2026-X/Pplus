"""Imports every model module so `Base.metadata` is complete before mappers configure.

ORM foreign keys are string references (``ForeignKey("tenant.id")``): flushing a `User`
needs the `tenant` table registered even when no code path imported the tenant module.
Import this from every entry point (the app factory, the seed command). It is the one
place allowed to import several modules' `models.py`; it is not itself a module.
"""

from __future__ import annotations

import app.modules.assistant.models
import app.modules.audit.models
import app.modules.catalog.models
import app.modules.documents.models
import app.modules.fleet.docks
import app.modules.fleet.models
import app.modules.idempotency.models
import app.modules.identity.models
import app.modules.ledger.models
import app.modules.outbox.models
import app.modules.partners.models
import app.modules.tenant.models
import app.modules.warehouse.models  # noqa: F401  # imported for its side effect only
