"""Feedback fixtures: practice transcripts, each with a hand-written model classification."""

import json
from pathlib import Path

from ave_engine.feedback import Turn, parse_turns

FIXTURES = Path(__file__).parent / "fixtures" / "feedback"


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


def fixture_turns(fixture: dict) -> list[Turn]:
    return parse_turns(fixture["turns"])
