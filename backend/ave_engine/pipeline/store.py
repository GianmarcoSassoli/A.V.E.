"""Uploaded cases on disk (backend/data/cases, git-ignored). Each case has:
    <id>.json                       the case file (pending or approved)
    <id>.anonymization-report.json  what the local anonymizer replaced
    <id>.anonymized.txt             the anonymized record, for the teacher's review
The original upload is never stored."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import re
import secrets
from typing import Any

from pydantic import ValidationError

from ..llm.config import BACKEND_DIR
from .schema import CaseFile

DEFAULT_DIR = BACKEND_DIR / "data" / "cases"
ID_PATTERN = re.compile(r"^up-[a-z0-9-]+$")


class CaseStore:
    def __init__(self, directory: Path = DEFAULT_DIR):
        self.directory = directory

    def _path(self, case_id: str, suffix: str) -> Path:
        if not ID_PATTERN.match(case_id):
            raise ValueError("Invalid case id.")
        return self.directory / f"{case_id}{suffix}"

    @staticmethod
    def new_id() -> str:
        return f"up-{datetime.now(timezone.utc):%Y%m%d}-{secrets.token_hex(3)}"

    def save(self, case_file: CaseFile) -> None:
        self.directory.mkdir(parents=True, exist_ok=True)
        self._path(case_file.case_id, ".json").write_text(
            case_file.model_dump_json(indent=2) + "\n", encoding="utf-8"
        )

    def save_artifacts(self, case_id: str, anonymized_text: str, report: dict[str, Any]) -> None:
        self.directory.mkdir(parents=True, exist_ok=True)
        self._path(case_id, ".anonymized.txt").write_text(anonymized_text, encoding="utf-8")
        self._path(case_id, ".anonymization-report.json").write_text(
            json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )

    def get(self, case_id: str) -> CaseFile | None:
        if not ID_PATTERN.match(case_id):
            return None
        path = self._path(case_id, ".json")
        if not path.exists():
            return None
        try:
            return CaseFile.model_validate_json(path.read_text(encoding="utf-8"))
        except ValidationError:
            return None

    def artifacts(self, case_id: str) -> tuple[str | None, dict[str, Any] | None]:
        text_path = self._path(case_id, ".anonymized.txt")
        report_path = self._path(case_id, ".anonymization-report.json")
        text = text_path.read_text(encoding="utf-8") if text_path.exists() else None
        report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.exists() else None
        return text, report

    def delete(self, case_id: str) -> bool:
        """Remove the case file and everything stored next to it. False if there was no case."""
        if not ID_PATTERN.match(case_id) or not self._path(case_id, ".json").exists():
            return False
        for path in self.directory.glob(f"{case_id}.*"):
            path.unlink()
        return True

    def list(self) -> list[CaseFile]:
        if not self.directory.exists():
            return []
        cases = [self.get(path.stem) for path in self.directory.glob("up-*.json") if ID_PATTERN.match(path.stem)]
        return sorted((c for c in cases if c is not None), key=lambda c: c.created_at)
