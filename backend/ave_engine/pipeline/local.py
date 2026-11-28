"""Steps 1-2: extraction and anonymization, run locally (no OpenAI).
This is the only place that mints AnonymizedText."""

from __future__ import annotations

from dataclasses import dataclass
import os
from typing import Any, Callable

from ..llm.config import BACKEND_DIR
from ..llm.safe_input import ANONYMIZER_MINT, AnonymizedText
from .anonymizer import PipelineError, extract_and_anonymize_file

SALT_FILE = BACKEND_DIR / "data" / ".anonymizer_salt"


@dataclass(frozen=True)
class LocalResult:
    anonymized: AnonymizedText
    language: str
    report: dict[str, Any]


def _salt() -> bytes:
    """Per-installation secret: the date offset is stable per document but not guessable."""
    if not SALT_FILE.exists():
        SALT_FILE.parent.mkdir(parents=True, exist_ok=True)
        SALT_FILE.write_bytes(os.urandom(32))
        SALT_FILE.chmod(0o600)
    return SALT_FILE.read_bytes()


def extract_and_anonymize(path: str, on_step: Callable[[str], None] = lambda step: None) -> LocalResult:
    language, text, report = extract_and_anonymize_file(path, _salt(), on_step)
    return LocalResult(anonymized=AnonymizedText.mint(ANONYMIZER_MINT, text), language=language, report=report)


__all__ = ["LocalResult", "PipelineError", "extract_and_anonymize"]
