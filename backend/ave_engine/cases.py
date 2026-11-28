"""Load clinical cases and expose student-safe scenario summaries."""

from copy import deepcopy
import json
from pathlib import Path
from typing import Any

DEFAULT_CASES_FILE = Path(__file__).resolve().parent.parent / "cases" / "cases.json"

# The catalogue intentionally chooses one persona and difficulty for each card.
# Full clinical facts remain in the backend case file.
SCENARIO_SELECTION = (
    {"persona_id": "cough-01-anxious", "difficulty": "easy"},
)


class CaseRepository:
    def __init__(self, cases_file: Path = DEFAULT_CASES_FILE):
        with cases_file.open(encoding="utf-8") as source:
            self._case_file: dict[str, Any] = json.load(source)

        self._scenarios = self._build_scenarios()

    def list_scenarios(self) -> list[dict[str, Any]]:
        """Return only information a student may see before an interview."""
        return deepcopy(self._scenarios)

    def get_scenario(self, scenario_id: str) -> dict[str, Any] | None:
        scenario = next(
            (item for item in self._scenarios if item["id"] == scenario_id),
            None,
        )
        return deepcopy(scenario) if scenario else None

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
                        "sex": case["demographics"]["sex"],
                        "task": case["student_task"],
                    }
                )
                break
            else:
                raise ValueError(f"Persona {persona_id} was not found in the case file")

        return scenarios
