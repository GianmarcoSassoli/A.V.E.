"""REST endpoints for the patient engine."""

from datetime import datetime, timezone
import json
import logging
import os
from pathlib import Path
import secrets
import tempfile
from typing import Any

from flask import Blueprint, Response, jsonify, request, stream_with_context
from pydantic import ValidationError

from .cases import CaseRepository
from .did import DidClient, DidProvisioningError
from .engine import PatientEngine
from .llm import BudgetExceededError, OpenAICallError
from .pipeline.anonymizer import PipelineError
from .pipeline.run import run_pipeline_events
from .pipeline.schema import DIFFICULTIES, CaseContent, format_issues

UPLOAD_EXTENSIONS = {".pdf", ".txt"}
log = logging.getLogger(__name__)

api = Blueprint("api", __name__)
cases = CaseRepository()
engine = PatientEngine(cases)
did = DidClient()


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


@api.get("/cases/<string:scenario_id>/avatar")
def get_case_avatar(scenario_id: str):
    scenario = cases.get_scenario(scenario_id)
    if scenario is None:
        return error_response("Case not found.", 404)
    if not scenario.get("uploaded"):
        return error_response("This built-in case uses the configured fallback avatar.", 404)
    avatar = cases.uploads.get_avatar(scenario["caseId"])
    if not avatar or avatar.get("status") != "ready":
        return error_response("This case does not have a ready avatar.", 404)
    response = jsonify({
        "data": {
            "agentId": avatar["agent_id"],
            "clientKey": avatar["client_key"],
        }
    })
    response.headers["Cache-Control"] = "no-store"
    return response


@api.post("/respond")
def respond():
    if not request.is_json:
        return error_response("Content-Type must be application/json.", 415)

    payload: Any = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return error_response("Request body must be a JSON object.", 400)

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
        result = engine.respond(
            scenario_id=scenario_id.strip(),
            message=message.strip(),
        )
    except KeyError:
        return error_response("Case not found.", 404)

    return jsonify(
        {
            "scenario_id": scenario_id.strip(),
            "response": result.text,
            "meta": {"engine": result.engine},
        }
    )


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
            "anonymizedText": anonymized_text,
            "report": report,
        }
    })


@api.put("/authoring/cases/<string:case_id>")
def save_uploaded_case(case_id: str):
    """Body: {"content": "<case JSON as text>", "difficulty": "easy|medium|hard|null", "approve": bool}.
    Saving keeps the status; approving makes the case playable. No OpenAI call."""
    existing = cases.uploads.get(case_id)
    if existing is None:
        return jsonify({"errors": ["Case not found."]}), 404
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict) or not isinstance(payload.get("content"), str):
        return jsonify({"errors": ["Missing case JSON."]}), 400

    try:
        raw = json.loads(payload["content"])
    except json.JSONDecodeError as error:
        return jsonify({"errors": [f"Invalid JSON: {error}"]}), 400
    try:
        content = CaseContent.model_validate(raw)
    except ValidationError as error:
        return jsonify({"errors": format_issues(error)}), 400

    difficulty = payload.get("difficulty") if payload.get("difficulty") in DIFFICULTIES else None
    approve = payload.get("approve") is True
    if approve and difficulty is None:
        return jsonify({"errors": ["Choose a difficulty level before approving."]}), 400

    updated = existing.model_copy(update={
        "case": content,
        "difficulty": difficulty,
        "status": "approved" if approve else "pending",
        "approved_at": datetime.now(timezone.utc).isoformat() if approve else None,
    })

    if approve:
        existing_avatar = cases.uploads.get_avatar(case_id)
        creating_avatar = not (
            existing_avatar and isinstance(existing_avatar.get("agent_id"), str)
        )
        if creating_avatar:
            cases.uploads.save_avatar(case_id, {"status": "provisioning"})
        try:
            if not creating_avatar and existing_avatar is not None:
                avatar_selection = did.update(
                    existing_avatar["agent_id"], content, difficulty
                )
                cases.uploads.save_avatar(case_id, {
                    **existing_avatar,
                    **avatar_selection.as_dict(),
                    "status": "ready",
                })
            else:
                provisioned = did.provision(case_id, content, difficulty)
                cases.uploads.save_avatar(case_id, provisioned.as_dict())
        except DidProvisioningError as error:
            log.warning("D-ID provisioning failed for %s: %s", case_id, error)
            if creating_avatar:
                cases.uploads.save_avatar(case_id, {
                    "status": "failed",
                    "error": str(error),
                })
            return jsonify({"errors": [str(error)]}), 502

    cases.uploads.save(updated)
    return jsonify({
        "ok": True,
        "status": updated.status,
        "avatarReady": bool(cases.uploads.get_avatar(case_id)) if approve else False,
    })
