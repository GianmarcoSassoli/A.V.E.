"""Live patient interview: OpenAI writes each patient reply from the case sheet.

The browser sends the conversation so far with every turn (the server keeps no
session state). The case sheet given to the model leaves out the diagnosis and
all exam and test results, so the patient cannot leak them.

This is the only importer of CONVERSATION_MINT (see llm/safe_input.py).
"""

from __future__ import annotations

from dataclasses import dataclass
import json
from typing import Any

from .avatars import tts_voice
from .cases import CaseRepository
from .emotion import EMOTIONS, normalise, voice_delivery
from .temperaments import preset, sheet_section
from .llm import ChatMessage, ChatRequest, SystemPrompt, chat, load_openai_settings
from .llm.safe_input import CONVERSATION_MINT, AnonymizedText

MAX_HISTORY_MESSAGES = 60
MAX_MESSAGE_CHARS = 2_000
REPLY_TEMPERATURE = 0.6
MAX_REPLY_TOKENS = 260

# The reply comes back as JSON: the spoken words plus the emotion they carry,
# which drives the voice (emotion.py). One call, so no added latency.
REPLY_SCHEMA = {
    "name": "patient_reply",
    "schema": {
        "type": "object",
        "properties": {
            "text": {"type": "string"},
            "emotion": {"type": "string", "enum": list(EMOTIONS)},
            "intensity": {"type": "number"},
        },
        "required": ["text", "emotion", "intensity"],
        "additionalProperties": False,
    },
}


class ConversationError(ValueError):
    """The request cannot be turned into a patient turn."""


@dataclass(frozen=True)
class Turn:
    role: str  # "user" (student) or "assistant" (patient)
    content: str


@dataclass(frozen=True)
class PatientReply:
    text: str
    model: str
    source: str  # "api" | "cache" | "mock"
    latency_ms: int
    cost_usd: float
    emotion: str = "neutral"
    intensity: float = 0.0
    voice: dict[str, Any] | None = None  # D-ID provider for speak(), None = agent's own voice


def _mint(text: str) -> AnonymizedText:
    return AnonymizedText.mint(CONVERSATION_MINT, text)


def _sheet(sections: dict[str, Any]) -> str:
    return "CASE SHEET\n" + json.dumps(sections, indent=1, ensure_ascii=False)


def _built_in_sheet(context: dict[str, Any], difficulty: str, global_rules: dict[str, Any]) -> str:
    case, persona = context["case"], context["persona"]
    answers = persona.get("answers", {})
    facts = []
    for fact in case["facts"]:
        answer = answers.get(fact["id"], {})
        facts.append({
            "id": fact["id"],
            "topic": fact["topic"],
            "truth": fact["truth"],
            "vague_answer": answer.get("vague"),
            "full_answer": answer.get("full"),
            "full_when_asked_like": fact.get("unlock_examples", []),
        })
    hard = persona.get("hard", {})
    case_difficulty = case.get("difficulty", {})
    return _sheet({
        "you": {
            "name": persona["name"],
            "age": case["demographics"]["age"],
            "sex": case["demographics"]["sex"],
            "personality": persona.get("personality"),
            "life_story": persona.get("life_story"),
            "mood_today": persona.get("emotion"),
            "how_you_sound": persona.get("voice_direction"),
            "questions_you_may_ask": persona.get("own_questions", []),
        },
        "your_opening_line_already_said": persona["opening_line"],
        "facts": facts,
        "things_you_do_not_have": [d["topic"] for d in case.get("denials", [])],
        "words_you_never_use": case.get("jargon", []),
        "difficulty": {
            "level": difficulty,
            "rules": global_rules.get("difficulty", {}).get(difficulty),
            "easy_volunteer": case_difficulty.get("easy_volunteer", []) if difficulty == "easy" else [],
            "hard_guarded": case_difficulty.get("hard_guarded", []) if difficulty == "hard" else [],
            "deflections": hard.get("deflections", {}) if difficulty == "hard" else {},
            "emotional_trigger": hard.get("emotional_trigger") if difficulty == "hard" else None,
            "emotional_reaction": hard.get("emotional_reaction") if difficulty == "hard" else None,
            "calms_down_when": hard.get("calms_down_when") if difficulty == "hard" else None,
        },
    })


UPLOADED_DIFFICULTY_RULES = {
    "easy": "Any question that touches a topic gets the full answer, even if it is broad.",
    "medium": "Broad questions get the vague answer; direct, specific questions get the full answer.",
    "hard": "Be guarded. The first direct question about a sensitive topic gets a short, evasive answer; "
    "give the full answer after a follow-up or when the student acknowledges your feelings or explains "
    "why they are asking. Once you have said something in full, do not hold it back again.",
}


def _uploaded_sheet(case_file) -> str:
    content = case_file.case
    persona = content.persona
    facts = [
        {"id": f.id, "topic": f.category, "truth": f.fact, "vague_answer": f.surface_answer, "full_when": f.reveal_when}
        for f in content.facts
    ]
    difficulty = case_file.difficulty or "medium"
    return _sheet({
        "you": {
            "name": persona.name,
            "age_band": content.demographics.age_band,
            "sex": content.demographics.sex,
            "personality": persona.personality,
            "speaking_style": persona.speaking_style,
            "life_story": persona.life_story,
            "mood_today": persona.emotional_state,
            **({"temperament": sheet_section(case_file.temperament)} if case_file.temperament else {}),
        },
        "your_opening_line_already_said": persona.opening_line,
        "facts": facts,
        "things_you_do_not_have": content.denials,
        "words_you_never_use": content.jargon,
        "difficulty": {"level": difficulty, "rules": UPLOADED_DIFFICULTY_RULES[difficulty]},
    })


class PatientConversation:
    def __init__(self, cases: CaseRepository):
        self._cases = cases
        self._system = SystemPrompt.load("patient_conversation")

    def case_sheet(self, scenario_id: str) -> str | None:
        scenario = self._cases.get_scenario(scenario_id)
        if scenario is None:
            return None
        if scenario["uploaded"]:
            case_file = self._cases.uploads.get(scenario["caseId"])
            return _uploaded_sheet(case_file) if case_file else None
        context = self._cases.get_patient_context(scenario_id)
        if context is None:
            return None
        return _built_in_sheet(context, scenario["difficulty"], self._cases.global_rules)

    def max_intensity(self, scenario_id: str) -> float | None:
        """The temperament's intensity cap (a calm patient never shouts), or None."""
        scenario = self._cases.get_scenario(scenario_id)
        p = preset(scenario.get("temperament")) if scenario else None
        return p.max_intensity if p else None

    def opening_line(self, scenario_id: str) -> str | None:
        scenario = self._cases.get_scenario(scenario_id)
        return scenario.get("openingLine") if scenario else None

    def reply(self, scenario_id: str, history: list[Turn], message: str) -> PatientReply:
        sheet = self.case_sheet(scenario_id)
        if sheet is None:
            raise KeyError(scenario_id)
        opening = self.opening_line(scenario_id)

        turns = [Turn("assistant", opening)] if opening else []
        turns += history[-MAX_HISTORY_MESSAGES:]
        turns.append(Turn("user", message))
        messages = [ChatMessage(role=t.role, content=_mint(t.content)) for t in turns]  # type: ignore[arg-type]

        result = chat(ChatRequest(
            purpose="interview.reply",
            model=load_openai_settings().model_fast,
            system=self._system,
            context=_mint(sheet),
            messages=messages,
            temperature=REPLY_TEMPERATURE,
            max_output_tokens=MAX_REPLY_TOKENS,
            json_schema=REPLY_SCHEMA,
        ))
        text, emotion, intensity = parse_reply(result.text)
        cap = self.max_intensity(scenario_id)
        if cap is not None:
            intensity = min(intensity, cap)
        avatar = self._cases.avatars.get(scenario_id)
        return PatientReply(
            text=text, model=result.model, source=result.source,
            latency_ms=result.latency_ms, cost_usd=result.cost_usd,
            emotion=emotion, intensity=intensity,
            voice=voice_delivery(tts_voice(avatar), emotion, intensity),
        )


def parse_reply(raw: str) -> tuple[str, str, float]:
    """(text, emotion, intensity) from the model's JSON. Plain text counts as a neutral reply."""
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        data = None
    if not isinstance(data, dict) or not isinstance(data.get("text"), str):
        return raw.strip(), "neutral", 0.0
    emotion, intensity = normalise(data.get("emotion"), data.get("intensity"))
    return data["text"].strip(), emotion, intensity


def parse_history(raw: Any) -> list[Turn]:
    """Validate the browser's conversation history: [{"role": "user"|"assistant", "content": str}, ...]."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ConversationError("history must be a list.")
    turns = []
    for index, item in enumerate(raw[-MAX_HISTORY_MESSAGES:]):
        if not isinstance(item, dict) or item.get("role") not in ("user", "assistant"):
            raise ConversationError(f"history[{index}] needs role 'user' or 'assistant'.")
        content = item.get("content")
        if not isinstance(content, str) or not content.strip():
            raise ConversationError(f"history[{index}].content must be a non-empty string.")
        turns.append(Turn(item["role"], content.strip()[:MAX_MESSAGE_CHARS]))
    return turns
