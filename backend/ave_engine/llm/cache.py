"""Disk cache for deterministic (temperature 0) calls: same model and request
give the stored answer at no cost."""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from typing import Any


def cache_key(request: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(request, sort_keys=True).encode("utf-8")).hexdigest()


def read_cache(directory: Path, key: str) -> dict[str, Any] | None:
    path = directory / f"{key}.json"
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return None


def write_cache(directory: Path, key: str, text: str, model: str) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    payload = {"text": text, "model": model, "created_at": datetime.now(timezone.utc).isoformat()}
    (directory / f"{key}.json").write_text(json.dumps(payload), encoding="utf-8")
