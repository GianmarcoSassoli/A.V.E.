"""REST endpoints for the patient engine."""

from datetime import datetime, timezone
import json
import logging
import os
from pathlib import Path
import secrets
import tempfile
import time
from typing import Any

from flask import Blueprint, Response, jsonify, request, stream_with_context
from pydantic import ValidationError

from .avatars import AvatarError, apply_temperament_voice, delete_agent_quietly, ensure_avatar, patient_age
from .cases import CaseRepository
from .conversation import ConversationError, PatientConversation, parse_history
from .feedback import FeedbackCoach, FeedbackError, FeedbackModelError, parse_turns
from .llm import BudgetExceededError, OpenAICallError
from .pipeline.anonymizer import PipelineError
from .pipeline.markdown import MarkdownCaseError, case_to_markdown, describe_issues, markdown_to_case
from .pipeline.run import run_pipeline_events
from .pipeline.schema import DIFFICULTIES, CaseContent, format_issues
from .sessions import SessionStore, progress as session_progress, public as public_session
from .temperaments import TEMPERAMENTS

UPLOAD_EXTENSIONS = {".pdf", ".txt"}
log = logging.getLogger(__name__)

api = Blueprint("api", __name__)
cases = CaseRepository()
conversation = PatientConversation(cases)
feedback_coach = FeedbackCoach(cases)
sessions = SessionStore()


def error_response(message: str, status: int):
    return jsonify({"error": {"message": message}}), status


@api.get("/health")
def health():
    return jsonify({"service": "ave-engine", "status": "ok"})


@api.get("/cases")
def list_cases():
    return jsonify({"data": cases.list_scenarios()})


@api.get("/cases/<string:scenario_id>")
def get_case(scenario_id: str):
    scenario = cases.get_scenario(scenario_id)
    if scenario is None:
        return error_response("Case not found.", 404)
    return jsonify({"data": scenario})


@api.post("/respond")
def respond():
    if not request.is_json:
        return error_response("Content-Type must be application/json.", 415)

    payload: Any = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return error_response("Request body must be a JSON object.", 400)

    started = time.perf_counter()
    scenario_id = payload.get("scenario_id")
    message = payload.get("message")

    if not isinstance(scenario_id, str) or not scenario_id.strip():
        return error_response("scenario_id must be a non-empty string.", 400)
    if not isinstance(message, str) or not message.strip():
        return error_response("message must be a non-empty string.", 400)
    if len(scenario_id) > 100:
        return error_response("scenario_id must not exceed 100 characters.", 400)
    if len(message) > 2_000:
        return error_response("message must not exceed 2000 characters.", 400)

    try:
        history = parse_history(payload.get("history"))
        raw_session_id = payload.get("interview_session_id")
        if raw_session_id is not None and not isinstance(raw_session_id, str):
            raise ConversationError("interview_session_id must be a string.")
        result = conversation.reply(
            scenario_id.strip(), history, message.strip(),
            session_id=raw_session_id.strip() if isinstance(raw_session_id, str) else None,
        )
    except ConversationError as error:
        return error_response(str(error), 400)
    except KeyError:
        return error_response("Case not found.", 404)
    except BudgetExceededError as error:
        return error_response(str(error), 429)
    except OpenAICallError as error:
        return error_response(f"The patient could not answer: {error}", 502)

    return jsonify(
        {
            "scenario_id": scenario_id.strip(),
            "interview_session_id": result.session_id,
            "response": result.text,
            "emotion": {"label": result.emotion, "intensity": result.intensity},
            "voice": result.voice,
            "meta": {
                "engine": "openai",
                "model": result.model,
                "source": result.source,
                "llm_ms": result.latency_ms,
                "server_ms": round((time.perf_counter() - started) * 1000),
            },
        }
    )


@api.post("/feedback")
def feedback():
    """Body: {"scenario_id", "turns": [{"role": "student"|"patient", "text"}]} -> feedback report.
    The report never contains a fact's clinical truth: covered facts carry the patient's own
    words from the transcript, missed facts only their topic and a suggested question."""
    if not request.is_json:
        return error_response("Content-Type must be application/json.", 415)
    payload: Any = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return error_response("Request body must be a JSON object.", 400)

    scenario_id = payload.get("scenario_id")
    if not isinstance(scenario_id, str) or not scenario_id.strip() or len(scenario_id) > 100:
        return error_response("scenario_id must be a non-empty string of at most 100 characters.", 400)

    try:
        turns = parse_turns(payload.get("turns"))
        report = feedback_coach.report(scenario_id.strip(), turns)
    except FeedbackError as error:
        return error_response(str(error), 400)
    except KeyError:
        return error_response("Case not found.", 404)
    except BudgetExceededError as error:
        return error_response(str(error), 429)
    except (OpenAICallError, FeedbackModelError) as error:
        return error_response(f"The feedback could not be generated: {error}", 502)

    # Keep the finished session so the student can look back at it later.
    session = sessions.save(
        scenario_id.strip(),
        [{"role": turn.role, "text": turn.text} for turn in turns],
        report,
    )
    return jsonify({"data": report, "sessionId": session["id"]})


@api.get("/sessions")
def list_sessions():
    """Past practice sessions, newest first; ?scenario_id= limits them to one case."""
    scenario_id = request.args.get("scenario_id") or None
    return jsonify({"data": sessions.list(scenario_id)})


@api.get("/progress")
def get_progress():
    """The student's progress over all finished sessions with patients that are still playable."""
    playable = {scenario["id"] for scenario in cases.list_scenarios()}
    return jsonify({"data": session_progress(sessions.all(), playable)})


@api.get("/sessions/<string:session_id>")
def get_session(session_id: str):
    session = sessions.get(session_id)
    if session is None:
        return error_response("Session not found.", 404)
    return jsonify({"data": public_session(session)})


# ---------------------------------------------------------------------------
# Clinical record upload -> pending case (teacher authoring)
#
# There is no login (out of scope): these endpoints return full case data, so
# they live under /authoring and must not be linked from student pages.


@api.post("/cases/uploads")
def upload_record():
    """Multipart field "file" (PDF or .txt). Streams newline-delimited JSON:
    {"type": "step", "step": ...}, then {"type": "done", "caseId": ...} or {"type": "error", "message": ...}."""
    upload = request.files.get("file")
    if upload is None or not upload.filename:
        return error_response("No file received.", 400)
    extension = Path(upload.filename).suffix.lower()
    if extension not in UPLOAD_EXTENSIONS:
        return error_response("Only PDF and .txt files are supported.", 400)

    # The original record only lives in a private temp folder for the duration of the run.
    temp_dir = tempfile.mkdtemp(prefix="ave-record-")
    temp_path = os.path.join(temp_dir, f"record-{secrets.token_hex(8)}{extension}")
    upload.save(temp_path)
    os.chmod(temp_path, 0o600)

    def events():
        try:
            for event in run_pipeline_events(temp_path, cases.uploads):
                yield json.dumps(event) + "\n"
        except (PipelineError, BudgetExceededError, OpenAICallError, ValueError) as error:
            yield json.dumps({"type": "error", "message": str(error)}) + "\n"
        except Exception as error:  # noqa: BLE001
            log.exception("Pipeline failed")
            yield json.dumps({"type": "error", "message": f"Unexpected error while building the case: {error}"}) + "\n"
        finally:
            for name in os.listdir(temp_dir):
                os.remove(os.path.join(temp_dir, name))
            os.rmdir(temp_dir)

    return Response(
        stream_with_context(events()),
        mimetype="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


def _summary(case_file) -> dict[str, Any]:
    return {
        "id": case_file.case_id,
        "title": case_file.case.title,
        "status": case_file.status,
        "difficulty": case_file.difficulty,
        "createdAt": case_file.created_at,
    }


@api.get("/authoring/cases")
def list_uploaded_cases():
    status = request.args.get("status")
    items = [c for c in cases.uploads.list() if status in (None, c.status)]
    return jsonify({"data": [_summary(c) for c in items]})


@api.get("/authoring/cases/<string:case_id>")
def get_uploaded_case(case_id: str):
    case_file = cases.uploads.get(case_id)
    if case_file is None:
        return error_response("Case not found.", 404)
    anonymized_text, report = cases.uploads.artifacts(case_id)
    return jsonify({
        "data": {
            "caseFile": case_file.model_dump(mode="json"),
            "markdown": case_to_markdown(case_file.case),
            "anonymizedText": anonymized_text,
            "report": report,
        }
    })


@api.put("/authoring/cases/<string:case_id>")
def save_uploaded_case(case_id: str):
    """Body: {"markdown": "<case as Markdown>" | "content": "<case JSON as text>",
    "difficulty": "easy|medium|hard|null", "temperament": "calm|anxious|angry|sad|dismissive|null",
    "approve": bool}.
    Saving keeps the status; approving makes the case playable. No OpenAI call."""
    existing = cases.uploads.get(case_id)
    if existing is None:
        return jsonify({"errors": ["Case not found."]}), 404
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"errors": ["Missing case content."]}), 400

    if isinstance(payload.get("markdown"), str):
        try:
            raw = markdown_to_case(payload["markdown"], existing.case)
        except MarkdownCaseError as error:
            return jsonify({"errors": error.problems}), 400
        try:
            content = CaseContent.model_validate(raw)
        except ValidationError as error:
            return jsonify({"errors": describe_issues(format_issues(error), raw)}), 400
    elif isinstance(payload.get("content"), str):
        try:
            raw = json.loads(payload["content"])
        except json.JSONDecodeError as error:
            return jsonify({"errors": [f"Invalid JSON: {error}"]}), 400
        try:
            content = CaseContent.model_validate(raw)
        except ValidationError as error:
            return jsonify({"errors": format_issues(error)}), 400
    else:
        return jsonify({"errors": ["Missing case content."]}), 400

    difficulty = payload.get("difficulty") if payload.get("difficulty") in DIFFICULTIES else None
    temperament = payload.get("temperament") if payload.get("temperament") in TEMPERAMENTS else None
    approve = payload.get("approve") is True
    if approve and difficulty is None:
        return jsonify({"errors": ["Choose a difficulty level before approving."]}), 400

    updated = existing.model_copy(update={
        "case": content,
        "difficulty": difficulty,
        "temperament": temperament,
        "status": "approved" if approve else "pending",
        "approved_at": datetime.now(timezone.utc).isoformat() if approve else None,
    })

    cases.uploads.save(updated)

    # New case, new face: an approved case gets its own D-ID agent. The case stays
    # approved if this fails (it then runs text-only); the teacher can retry.
    avatar_error = None
    if approve:
        avatar_error = _create_avatar(case_id)
    # The temperament (or, without one, the patient's sex and age) picks the ElevenLabs
    # voice; an avatar that exists already switches right away.
    apply_temperament_voice(
        cases.avatars, case_id, temperament, content.demographics.sex,
        patient_age(None, content.demographics.age_band),
    )
    return jsonify({"ok": True, "status": updated.status, "avatarError": avatar_error})


@api.delete("/authoring/cases/<string:case_id>")
def delete_uploaded_case(case_id: str):
    """Delete an uploaded case (pending or published) with its stored files and
    its D-ID agent. Built-in cases cannot be deleted."""
    if not cases.uploads.delete(case_id):
        return error_response("Case not found.", 404)
    avatar = cases.avatars.remove(case_id)
    if avatar and avatar.get("agent_id"):
        # Best effort: the case is gone either way; a leftover agent only uses D-ID storage.
        delete_agent_quietly(avatar["agent_id"])
    return jsonify({"ok": True})


def _create_avatar(scenario_id: str) -> str | None:
    scenario = cases.get_scenario(scenario_id)
    if scenario is None:
        return "The case is not playable yet."
    try:
        ensure_avatar(cases.avatars, scenario)
    except AvatarError as error:
        log.warning("Avatar for %s not created: %s", scenario_id, error)
        return str(error)
    return None


@api.post("/authoring/avatars/<string:scenario_id>")
def create_avatar(scenario_id: str):
    """Create the D-ID avatar for a playable case (built-in or approved upload) if it has none."""
    error = _create_avatar(scenario_id)
    if error:
        return error_response(error, 404 if error == "The case is not playable yet." else 502)
    return jsonify({"ok": True, "data": cases.avatars.public(scenario_id)})
