"""Clinical record -> pending case file. Used by the upload endpoint and the CLI.
    1-2. extract + anonymize locally (Presidio)            no OpenAI
    3.   structured extraction                              OpenAI (SMART, temperature 0)
    4.   persona enrichment                                 OpenAI (SMART, temperature 0)
    5.   save as pending; the teacher reviews and approves  no OpenAI
"""

from __future__ import annotations

from datetime import datetime, timezone
import queue
import threading
from typing import Any, Iterator

from .build_case import create_persona, extract_case
from .local import extract_and_anonymize
from .schema import CaseFile, CaseSource
from .store import CaseStore

STEP_LABELS = {
    "extracting": "Extracting text…",
    "anonymizing": "Anonymizing…",
    "building_case": "Building case…",
    "creating_persona": "Creating persona…",
    "saving": "Saving…",
}


def run_pipeline(path: str, store: CaseStore, on_step=lambda step: None) -> dict[str, Any]:
    local = extract_and_anonymize(path, on_step)

    on_step("building_case")
    extraction, extraction_output = extract_case(local.anonymized)

    on_step("creating_persona")
    content = create_persona(extraction, extraction_output)

    on_step("saving")
    case_id = store.new_id()
    store.save_artifacts(case_id, local.anonymized.text, local.report)
    store.save(CaseFile(
        case_id=case_id,
        status="pending",
        created_at=datetime.now(timezone.utc).isoformat(),
        approved_at=None,
        difficulty=None,
        source=CaseSource(language=local.language, model=extraction_output.model),
        case=content,
    ))
    return {"caseId": case_id, "language": local.language, "replacements": local.report["replacement_count"]}


def run_pipeline_events(path: str, store: CaseStore) -> Iterator[dict[str, Any]]:
    """Run the pipeline in a worker thread and yield progress events as they happen:
    {"type": "step", "step": ...}, then {"type": "done", ...} or the exception is raised."""
    events: queue.Queue = queue.Queue()

    def worker() -> None:
        try:
            result = run_pipeline(path, store, lambda step: events.put({"type": "step", "step": step}))
            events.put({"type": "done", **result})
        except BaseException as error:  # noqa: BLE001 - re-raised in the caller's thread
            events.put(error)

    threading.Thread(target=worker, daemon=True).start()
    while True:
        event = events.get()
        if isinstance(event, BaseException):
            raise event
        yield event
        if event["type"] == "done":
            return
