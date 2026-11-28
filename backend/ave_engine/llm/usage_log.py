"""Append-only JSONL log of every OpenAI call, also read by the budget guard."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import threading
from typing import Any

_lock = threading.Lock()


def append_usage(path: Path, entry: dict[str, Any]) -> None:
    record = {"ts": datetime.now(timezone.utc).isoformat(timespec="milliseconds"), **entry}
    path.parent.mkdir(parents=True, exist_ok=True)
    with _lock, path.open("a", encoding="utf-8") as log:
        log.write(json.dumps(record) + "\n")


def read_usage(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    entries = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            entries.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return entries


def total_spend_usd(path: Path) -> float:
    return sum(entry.get("cost_usd") or 0 for entry in read_usage(path))
