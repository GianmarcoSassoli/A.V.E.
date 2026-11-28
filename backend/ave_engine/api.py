"""REST endpoints for the patient engine."""

from typing import Any

from flask import Blueprint, jsonify, request

from .cases import CaseRepository
from .engine import PatientEngine

api = Blueprint("api", __name__)
cases = CaseRepository()
engine = PatientEngine(cases)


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
