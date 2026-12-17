"""Health and model-digest probing of the Ollama endpoints (`GET /api/tags`)."""

from __future__ import annotations

import asyncio
from typing import Any, Final

import httpx2
import structlog

from app import metrics
from app.admission import Admission, ModelEndpoint

log = structlog.get_logger()

PROBE_TIMEOUT_SECONDS: Final = 3.0
_SHORT_DIGEST: Final = 12


def tag_name(model: str) -> str:
    """Ollama lists `name:tag`; a bare name means `:latest`."""
    return model if ":" in model else f"{model}:latest"


def find_digest(tags: dict[str, Any], model: str) -> str | None:
    """The digest `/api/tags` reports for `model`, or None when it is not listed."""
    wanted = tag_name(model)
    for entry in tags.get("models") or []:
        if isinstance(entry, dict) and wanted in (entry.get("name"), entry.get("model")):
            digest = entry.get("digest")
            return str(digest).removeprefix("sha256:").lower() if digest else ""
    return None


class Prober:
    """Probes every endpoint with a URL; updates their health, digest and the metrics."""

    def __init__(
        self,
        admission: Admission,
        client: httpx2.AsyncClient,
        *,
        model: str,
        pin: str,
        interval: int,
    ) -> None:
        self._admission = admission
        self._client = client
        self._model = model
        self._pin = pin
        # How long a failed probe keeps an endpoint out; without a loop it retries after this.
        self._cooldown = max(2 * interval, 30) if interval else 15

    async def probe_all(self) -> None:
        targets = [ep for ep in self._admission.endpoints if ep.url is not None]
        await asyncio.gather(*(self.probe(ep) for ep in targets))

    async def probe(self, ep: ModelEndpoint) -> None:
        down = self._admission.mark_down
        try:
            resp = await self._client.get(
                f"{ep.url}/api/tags", timeout=httpx2.Timeout(PROBE_TIMEOUT_SECONDS)
            )
            resp.raise_for_status()
            tags = resp.json()
        except (httpx2.HTTPError, ValueError) as exc:
            log.warning("model_endpoint_down", endpoint=ep.name, error=type(exc).__name__)
            down(ep, self._cooldown, "unreachable")
            return
        digest = find_digest(tags if isinstance(tags, dict) else {}, self._model)
        if digest is None:
            log.warning("model_not_found", endpoint=ep.name, model=self._model)
            down(ep, self._cooldown, "model not found")
            return
        ep.digest = digest[:_SHORT_DIGEST] or None
        if self._pin:
            ep.digest_ok = bool(digest) and digest.startswith(self._pin)
            if not ep.digest_ok:
                log.error(
                    "model_digest_mismatch", endpoint=ep.name, model=self._model, seen=ep.digest
                )
        metrics.DIGEST_MISMATCH.labels(ep.name).set(1 if ep.digest_ok is False else 0)
        self._admission.mark_up(ep)

    async def run(self, interval: int) -> None:
        while True:
            await asyncio.sleep(interval)
            try:
                await self.probe_all()
            except Exception:
                log.exception("model_probe_crashed")
