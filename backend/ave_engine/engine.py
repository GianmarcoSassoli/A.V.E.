"""Patient response engine boundary.

The placeholder implementation keeps the HTTP contract stable while the real
case-aware engine is developed.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class EngineResponse:
    text: str
    engine: str


class PatientEngine:
    """Generate a patient response for one conversation turn."""

    def respond(self, *, case_id: str, message: str) -> EngineResponse:
        del case_id  # Case data will be introduced in the next engine iteration.

        normalized = message.casefold()
        if any(greeting in normalized for greeting in ("hello", "hi ", "good morning")):
            text = "Hello. I haven't been feeling quite right lately."
        else:
            text = "I'm not sure how to explain it. Could you ask me about that more specifically?"

        return EngineResponse(text=text, engine="placeholder")
