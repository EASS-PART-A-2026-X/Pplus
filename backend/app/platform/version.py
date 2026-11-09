from __future__ import annotations

import os
from importlib import metadata

from app import __version__


def app_version() -> str:
    """Resolve the running version: GIT_SHA, else package metadata, else app.__version__."""
    git_sha = os.environ.get("GIT_SHA")
    if git_sha:
        return git_sha
    try:
        return metadata.version("pplus-backend")
    except metadata.PackageNotFoundError:
        return __version__
