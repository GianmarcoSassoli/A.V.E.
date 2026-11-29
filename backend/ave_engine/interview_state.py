"""Ephemeral disclosure state for active patient interviews.

Cases are durable JSON files; this state only remembers what one patient has
already revealed. It deliberately lives in memory for the single-process demo.
A browser holds the opaque session id. Idle sessions expire automatically.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import secrets
import threading
import time
from typing import Literal

DisclosureLevel = Literal["hint", "partial", "full"]
_LEVEL_RANK = {"hint": 1, "partial": 2, "full": 3}
SESSION_TTL_SECONDS = 60 * 60


@dataclass
class InterviewState:
    id: str
    scenario_id: str
    difficulty: str
    disclosures: dict[str, DisclosureLevel] = field(default_factory=dict)
    emotion: str = ""
    # How strongly, 0-1, as last returned: the model moves from it, so feelings change
    # gradually and the coach hints (frontend/lib/coach.ts) can see the trend.
    intensity: float | None = None
    updated_at: float = field(default_factory=time.monotonic)

    def public_context(self) -> dict:
        # No session id: the model does not need it, and a random id in the prompt
        # would make every replayed test conversation a cache miss.
        return {
            "difficulty": self.difficulty,
            "facts_already_revealed": self.disclosures,
            "current_emotion": (
                {"label": self.emotion, "intensity": self.intensity}
                if self.emotion and self.intensity is not None
                else self.emotion or None
            ),
        }


class InterviewStateStore:
    def __init__(self, ttl_seconds: int = SESSION_TTL_SECONDS):
        self.ttl_seconds = ttl_seconds
        self._items: dict[str, InterviewState] = {}
        self._lock = threading.Lock()

    def get_or_create(self, session_id: str | None, scenario_id: str, difficulty: str) -> InterviewState:
        now = time.monotonic()
        with self._lock:
            self._prune(now)
            state = self._items.get(session_id or "")
            if state is None or state.scenario_id != scenario_id:
                state = InterviewState(
                    id=f"i-{secrets.token_urlsafe(18)}",
                    scenario_id=scenario_id,
                    difficulty=difficulty,
                )
                self._items[state.id] = state
            state.updated_at = now
            return state

    def apply(
        self,
        session_id: str,
        known_fact_ids: set[str],
        disclosures: list[tuple[str, str]],
        emotion: str,
        intensity: float | None = None,
    ) -> InterviewState | None:
        """Apply only known, monotonic disclosure updates from model output."""
        with self._lock:
            state = self._items.get(session_id)
            if state is None:
                return None
            for fact_id, level in disclosures:
                if fact_id not in known_fact_ids or level not in _LEVEL_RANK:
                    continue
                previous = state.disclosures.get(fact_id)
                if previous is None or _LEVEL_RANK[level] > _LEVEL_RANK[previous]:
                    state.disclosures[fact_id] = level  # type: ignore[assignment]
            if emotion.strip():
                state.emotion = emotion.strip()[:120]
                state.intensity = None if intensity is None else round(min(max(intensity, 0.0), 1.0), 2)
            state.updated_at = time.monotonic()
            return state

    def clear(self, session_id: str) -> None:
        with self._lock:
            self._items.pop(session_id, None)

    def _prune(self, now: float) -> None:
        expired = [key for key, value in self._items.items() if now - value.updated_at > self.ttl_seconds]
        for key in expired:
            del self._items[key]
