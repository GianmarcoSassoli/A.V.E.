"""Finished practice sessions: the transcript and the feedback report of each
interview a student ended, so the student can look back at past attempts.

Stored in backend/data/sessions (git-ignored), one JSON file per session; the
folder can be moved with AVE_SESSIONS_DIR (the tests do). There is no login (out
of scope), so this is one shared history for whoever uses this installation.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import secrets
from typing import Any

from .llm.config import BACKEND_DIR

ID_PATTERN = re.compile(r"^s-[0-9]{8}-[0-9]{6}-[a-f0-9]{6}$")
AREA_LABELS = {"history": "history taking", "communication": "communication", "structure": "structure"}


def default_dir() -> Path:
    configured = os.environ.get("AVE_SESSIONS_DIR", "").strip()
    return Path(configured) if configured else BACKEND_DIR / "data" / "sessions"


def one_line_summary(report: dict[str, Any]) -> str:
    """A short, deterministic line from the report's numbers (no extra model call)."""
    covered = len(report.get("facts_covered", []))
    total = covered + len(report.get("facts_missed", []))
    line = f"Uncovered {covered} of {total} case facts"
    areas = {key: value for key, value in (report.get("area_scores") or {}).items() if key in AREA_LABELS}
    if len(areas) >= 2:
        best = max(areas, key=areas.get)
        worst = min(areas, key=areas.get)
        if areas[best] != areas[worst]:
            line += f"; strongest in {AREA_LABELS[best]}, weakest in {AREA_LABELS[worst]}"
    return line + "."


class SessionStore:
    def __init__(self, directory: Path | None = None):
        self._directory = directory

    @property
    def directory(self) -> Path:
        return self._directory or default_dir()

    def save(self, scenario_id: str, turns: list[dict[str, str]], report: dict[str, Any]) -> dict[str, Any]:
        now = datetime.now(timezone.utc)
        session = {
            "id": f"s-{now:%Y%m%d-%H%M%S}-{secrets.token_hex(3)}",
            "scenario_id": scenario_id,
            "created_at": now.isoformat(),
            "total_score": report.get("total_score"),
            "summary": one_line_summary(report),
            "turns": turns,
            "report": report,
        }
        self.directory.mkdir(parents=True, exist_ok=True)
        path = self.directory / f"{session['id']}.json"
        path.write_text(json.dumps(session, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return session

    def get(self, session_id: str) -> dict[str, Any] | None:
        if not ID_PATTERN.match(session_id):
            return None
        path = self.directory / f"{session_id}.json"
        if not path.exists():
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return None

    def list(self, scenario_id: str | None = None) -> list[dict[str, Any]]:
        """Session summaries (no transcript or report), newest first."""
        if not self.directory.exists():
            return []
        summaries = []
        for path in self.directory.glob("s-*.json"):
            session = self.get(path.stem)
            if session is None or (scenario_id and session.get("scenario_id") != scenario_id):
                continue
            summaries.append(summary(session))
        return sorted(summaries, key=lambda item: item["createdAt"], reverse=True)


def summary(session: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": session["id"],
        "scenarioId": session["scenario_id"],
        "createdAt": session["created_at"],
        "totalScore": session.get("total_score"),
        "summary": session.get("summary", ""),
        "turnCount": len(session.get("turns", [])),
    }


def public(session: dict[str, Any]) -> dict[str, Any]:
    return {**summary(session), "turns": session.get("turns", []), "report": session.get("report")}
