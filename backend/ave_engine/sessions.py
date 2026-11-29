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
    if report.get("kind") == "bad_news":
        line = f"Found out {covered} of {total} things about the patient's view"
    else:
        line = f"Uncovered {covered} of {total} case facts"
    # A breaking-bad-news report names its areas differently (feedback.RUBRICS).
    labels = {**AREA_LABELS, **{k: v.lower() for k, v in (report.get("area_labels") or {}).items() if k in AREA_LABELS}}
    areas = {key: value for key, value in (report.get("area_scores") or {}).items() if key in AREA_LABELS}
    if len(areas) >= 2:
        best = max(areas, key=areas.get)
        worst = min(areas, key=areas.get)
        if areas[best] != areas[worst]:
            line += f"; strongest in {labels[best]}, weakest in {labels[worst]}"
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

    def all(self, scenario_id: str | None = None) -> list[dict[str, Any]]:
        """Full sessions (transcript and report), oldest first."""
        if not self.directory.exists():
            return []
        found = []
        for path in self.directory.glob("s-*.json"):
            session = self.get(path.stem)
            if session is None or (scenario_id and session.get("scenario_id") != scenario_id):
                continue
            found.append(session)
        return sorted(found, key=lambda item: item["created_at"])

    def list(self, scenario_id: str | None = None) -> list[dict[str, Any]]:
        """Session summaries (no transcript or report), newest first."""
        return [summary(session) for session in reversed(self.all(scenario_id))]


def summary(session: dict[str, Any]) -> dict[str, Any]:
    report = session.get("report") or {}
    covered = len(report.get("facts_covered", []))
    return {
        "id": session["id"],
        "scenarioId": session["scenario_id"],
        "createdAt": session["created_at"],
        "totalScore": session.get("total_score"),
        "summary": session.get("summary", ""),
        "turnCount": len(session.get("turns", [])),
        "areaScores": _area_scores(report),
        "factsCovered": covered,
        "factsTotal": covered + len(report.get("facts_missed", [])),
    }


def _area_scores(report: dict[str, Any]) -> dict[str, int]:
    areas = report.get("area_scores") or {}
    return {key: areas[key] for key in AREA_LABELS if isinstance(areas.get(key), (int, float))}


def _mean(values: list[float]) -> int | None:
    return round(sum(values) / len(values)) if values else None


def progress(sessions: list[dict[str, Any]], playable_ids: set[str] | None = None) -> dict[str, Any]:
    """Progress across finished sessions (oldest first, as SessionStore.all returns them).

    Averages use each patient's latest session, so they show where the student stands
    now rather than every early attempt. `improvement` is the mean change from the
    first to the latest score over patients practised more than once. Missed topics
    count only topic names, which the feedback report already shows the student;
    never a fact's clinical truth. `playable_ids` drops sessions of removed cases.
    """
    if playable_ids is not None:
        sessions = [s for s in sessions if s.get("scenario_id") in playable_ids]
    by_patient: dict[str, list[dict[str, Any]]] = {}
    for session in sessions:
        by_patient.setdefault(session["scenario_id"], []).append(session)

    latest = [runs[-1] for runs in by_patient.values()]
    latest_scores = [s["total_score"] for s in latest if isinstance(s.get("total_score"), (int, float))]
    changes = [
        runs[-1]["total_score"] - runs[0]["total_score"]
        for runs in by_patient.values()
        if len(runs) > 1
        and isinstance(runs[0].get("total_score"), (int, float))
        and isinstance(runs[-1].get("total_score"), (int, float))
    ]
    first = [runs[0] for runs in by_patient.values()]
    first_scores = [s["total_score"] for s in first if isinstance(s.get("total_score"), (int, float))]

    topics: dict[str, dict[str, Any]] = {}
    for session in sessions:
        report = session.get("report") or {}
        seen: dict[str, bool] = {}
        for fact in report.get("facts_covered", []):
            seen.setdefault(_topic_key(fact), False)
        for fact in report.get("facts_missed", []):
            seen[_topic_key(fact)] = True
        for key, missed in seen.items():
            if not key:
                continue
            entry = topics.setdefault(key, {"topic": key, "missed": 0, "sessions": 0})
            entry["sessions"] += 1
            entry["missed"] += int(missed)
    missed_topics = sorted(
        (t for t in topics.values() if t["missed"]),
        key=lambda t: (-t["missed"] / t["sessions"], -t["missed"], t["topic"]),
    )

    return {
        "sessionCount": len(sessions),
        "patientsPractised": len(by_patient),
        "averageScore": _mean(latest_scores),
        "improvement": _mean(changes),
        "retriedPatients": len(changes),
        "firstAverageScore": _mean(first_scores),
        "areaAverages": _area_averages(latest),
        "firstAreaAverages": _area_averages(first),
        "trend": [
            {"sessionId": s["id"], "scenarioId": s["scenario_id"], "createdAt": s["created_at"], "totalScore": s.get("total_score")}
            for s in sessions
        ],
        "missedTopics": missed_topics[:8],
    }


def _area_averages(sessions: list[dict[str, Any]]) -> dict[str, int | None]:
    values: dict[str, list[float]] = {key: [] for key in AREA_LABELS}
    for session in sessions:
        for key, value in _area_scores(session.get("report") or {}).items():
            values[key].append(value)
    return {key: _mean(items) for key, items in values.items()}


def _topic_key(fact: dict[str, Any]) -> str:
    return str(fact.get("topic") or "").strip().lower()


def public(session: dict[str, Any]) -> dict[str, Any]:
    return {**summary(session), "turns": session.get("turns", []), "report": session.get("report")}
