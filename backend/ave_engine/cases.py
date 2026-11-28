"""Load clinical cases and expose student-safe scenario summaries."""

from copy import deepcopy
import json
from pathlib import Path
from typing import Any

from .pipeline.store import CaseStore

DEFAULT_CASES_FILE = Path(__file__).resolve().parent.parent / "cases" / "cases.json"

# Playable cases are created through the authoring pipeline and provisioned
# with their own D-ID agent when approved. No manually configured global agent
# is included in the catalogue.
SCENARIO_SELECTION: tuple[dict[str, str], ...] = ()


class CaseRepository:
    def __init__(self, cases_file: Path = DEFAULT_CASES_FILE, uploads: CaseStore | None = None):
        with cases_file.open(encoding="utf-8") as source:
            self._case_file: dict[str, Any] = json.load(source)

        self._scenarios = self._build_scenarios()
        self.uploads = uploads or CaseStore()

    def list_scenarios(self) -> list[dict[str, Any]]:
        """Return only information a student may see before an interview:
        the built-in selection plus uploaded cases a teacher approved."""
        return deepcopy(self._scenarios) + self._uploaded_scenarios()

    def get_scenario(self, scenario_id: str) -> dict[str, Any] | None:
        scenario = next(
            (item for item in self.list_scenarios() if item["id"] == scenario_id),
            None,
        )
        return deepcopy(scenario) if scenario else None

    def _uploaded_scenarios(self) -> list[dict[str, Any]]:
        """Approved uploads only; pending cases are never playable."""
        scenarios = []
        for case_file in self.uploads.list():
            avatar = self.uploads.get_avatar(case_file.case_id)
            if (
                case_file.status != "approved"
                or case_file.difficulty is None
                or not avatar
                or avatar.get("status") != "ready"
            ):
                continue
            content = case_file.case
            age_band = content.demographics.age_band
            scenarios.append(
                {
                    "id": case_file.case_id,
                    "caseId": case_file.case_id,
                    "personaId": None,
                    "difficulty": case_file.difficulty,
                    "patientName": content.persona.name,
                    "age": None,
                    "ageLabel": "Age unknown" if age_band == "unknown" else f"{age_band} years",
                    "sex": content.demographics.sex,
                    "task": content.student_task,
                    "uploaded": True,
                }
            )
        return scenarios

    def get_case(self, case_id: str) -> dict[str, Any] | None:
        """Return a complete case for server-side engine use only."""
        case = next(
            (item for item in self._case_file["cases"] if item["case_id"] == case_id),
            None,
        )
        return deepcopy(case) if case else None

    def get_patient_context(self, scenario_id: str) -> dict[str, Any] | None:
        """Return complete case and persona data for the server-side engine."""
        scenario = self.get_scenario(scenario_id)
        if scenario is None:
            return None

        case = self.get_case(scenario["caseId"])
        if case is None:
            return None

        persona = next(
            (
                item
                for item in case["personas"]
                if item["persona_id"] == scenario["personaId"]
            ),
            None,
        )
        if persona is None:
            return None

        return {
            "scenario": scenario,
            "case": case,
            "persona": deepcopy(persona),
        }

    def _build_scenarios(self) -> list[dict[str, Any]]:
        scenarios: list[dict[str, Any]] = []

        for selection in SCENARIO_SELECTION:
            persona_id = selection["persona_id"]
            difficulty = selection["difficulty"]

            for case in self._case_file["cases"]:
                persona = next(
                    (
                        candidate
                        for candidate in case["personas"]
                        if candidate["persona_id"] == persona_id
                    ),
                    None,
                )
                if not persona:
                    continue

                scenarios.append(
                    {
                        "id": f"{persona_id}-{difficulty}",
                        "caseId": case["case_id"],
                        "personaId": persona_id,
                        "difficulty": difficulty,
                        "patientName": persona["name"],
                        "age": case["demographics"]["age"],
                        "ageLabel": f'{case["demographics"]["age"]} years',
                        "sex": case["demographics"]["sex"],
                        "task": case["student_task"],
                        "uploaded": False,
                    }
                )
                break
            else:
                raise ValueError(f"Persona {persona_id} was not found in the case file")

        return scenarios
