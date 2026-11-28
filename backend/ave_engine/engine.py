"""Simple case-aware patient response engine."""

from dataclasses import dataclass

from .cases import CaseRepository


@dataclass(frozen=True)
class EngineResponse:
    text: str
    engine: str


class PatientEngine:
    """Select prepared patient answers using simple topic matching."""

    def __init__(self, cases: CaseRepository):
        self._cases = cases

    def respond(self, *, scenario_id: str, message: str) -> EngineResponse:
        context = self._cases.get_patient_context(scenario_id)
        if context is None:
            raise KeyError(scenario_id)

        persona = context["persona"]
        normalized = message.casefold().strip()

        fact_id = self._match_fact(normalized)
        if fact_id is None:
            text = persona["answers"]["F1"]["vague"]
        elif fact_id == "opening":
            text = persona["opening_line"]
        elif fact_id == "diagnosis":
            text = "I don't know. That's what I'm hoping you can help me understand."
        else:
            text = persona["answers"][fact_id]["full"]

        return EngineResponse(text=text, engine="prepared-case")

    @staticmethod
    def _match_fact(message: str) -> str | None:
        rules = (
            ("diagnosis", ("what do you think", "what is wrong", "diagnosis")),
            ("F2", ("anything up", "phlegm", "mucus", "dry cough", "productive")),
            ("F3", ("worse", "trigger", "night", "stairs", "exercise", "activity")),
            ("F4", ("cold", "infection", "unwell before", "before this started", "sore throat")),
            ("F6", ("medication", "medicine", "tablets", "pills", "enalapril")),
            ("F5", ("medical history", "conditions", "health problems", "blood pressure")),
            ("F7", ("smoke", "smoking", "cigarette", "tobacco")),
            ("F8", ("alcohol", "drink wine", "drinking")),
            ("F9", ("allerg",)),
            ("F10", ("family", "mother", "father", "runs in")),
            ("F11", ("pets", "dust", "fumes", "chemicals", "work")),
            ("F12", ("wheez", "whistling")),
            ("F1", ("how long", "when did", "tell me more", "breathless", "short of breath")),
            ("opening", ("hello", "good morning", "what brings you", "how can i help")),
        )

        for fact_id, phrases in rules:
            if any(phrase in message for phrase in phrases):
                return fact_id
        return None
