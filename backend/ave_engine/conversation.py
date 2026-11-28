"""Fast, stateful patient interview engine.

Upload-time compilation prepares several lay-language disclosure levels. At
runtime one fast structured OpenAI call both understands the student's question
and writes the spoken reply. The server remembers only disclosure levels and
emotion; cases remain durable JSON files and the browser still supplies recent
conversation text.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, ValidationError

from .cases import CaseRepository
from .interview_state import InterviewStateStore
from .llm import ChatMessage, ChatRequest, OpenAICallError, SystemPrompt, chat, load_openai_settings
from .llm.safe_input import CONVERSATION_MINT, AnonymizedText
from .pipeline.schema import strict_json_schema

MAX_HISTORY_MESSAGES = 12
MAX_MESSAGE_CHARS = 2_000
REPLY_TEMPERATURE = 0.45
MAX_REPLY_TOKENS = 320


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
    session_id: str


class StrictOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DisclosureUpdate(StrictOutput):
    fact_id: str
    level: Literal["hint", "partial", "full"]


class PatientTurnOutput(StrictOutput):
    reply: str
    disclosures: list[DisclosureUpdate]
    emotion: str


def _mint(text: str) -> AnonymizedText:
    return AnonymizedText.mint(CONVERSATION_MINT, text)


def _sheet(sections: dict[str, Any]) -> str:
    return "PATIENT ENGINE CONTEXT\n" + json.dumps(sections, indent=1, ensure_ascii=False)


DIFFICULTY_POLICIES = {
    "easy": {
        "broad_question": "Give the partial or full answer for relevant facts and volunteer one closely related detail. Use 2 to 4 natural sentences; a social acknowledgement alone is not an answer.",
        "direct_question": "Give the full answer immediately, with one relevant clarification or reaction when available.",
        "follow_up": "Give the full answer and remain open.",
        "tone": "Cooperative and forthcoming, while still sounding like the persona.",
    },
    "medium": {
        "broad_question": "Give the hint answer for a relevant fact in 2 to 3 natural sentences, including a clarification or reaction when appropriate. A social acknowledgement alone is not an answer.",
        "direct_question": "Give the full answer to exactly what was asked, with one relevant clarification or reaction when available, without unrelated facts.",
        "follow_up": "Give the full answer.",
        "tone": "Natural and cooperative but do not volunteer unasked clinical details.",
    },
    "hard": {
        "broad_question": "Minimise naturally but still state the relevant hint answer in 2 to 3 conversational sentences, including a guarded reaction when appropriate. Never stall with only a preface or acknowledgement.",
        "direct_question": "For an unrevealed medium/high-sensitivity fact, give a guarded 2 to 3 sentence partial answer the first time. Low-sensitivity facts may be full.",
        "follow_up": "After a genuine follow-up, explanation or empathetic acknowledgement, give the full answer.",
        "tone": "Guarded, not obstructive. The student must always be able to make progress by following up.",
    },
}


# Frequent clinical terms get deterministic lay replacements. Every case's own
# jargon list is also blocked below, including terms not in this map.
MEDICAL_REPLACEMENTS = {
    "angina": "chest tightness",
    "arrhythmia": "an irregular heartbeat",
    "copd": "a long-term breathing problem",
    "ct": "a scan",
    "dyspnea": "shortness of breath",
    "dyspnoea": "shortness of breath",
    "ecg": "a heart tracing",
    "edema": "swelling",
    "haemoptysis": "coughing up blood",
    "hemoptysis": "coughing up blood",
    "hypertension": "high blood pressure",
    "hypotension": "low blood pressure",
    "myocardial infarction": "heart attack",
    "neoplasm": "growth",
    "productive cough": "cough that brings up phlegm",
    "sputum": "phlegm",
    "syncope": "fainting",
    "tachycardia": "a racing heartbeat",
}


def _replace_term(text: str, term: str, replacement: str) -> tuple[str, bool]:
    pattern = re.compile(rf"(?<!\w){re.escape(term)}(?!\w)", re.IGNORECASE)
    return pattern.subn(replacement, text)[0], bool(pattern.search(text))


def sanitize_medical_language(reply: str, case_terms: list[str]) -> str:
    """Remove known medical terminology locally, without another model call."""
    clean = reply.strip()
    replacements = dict(MEDICAL_REPLACEMENTS)
    for raw in case_terms:
        term = raw.strip().lower()
        if term:
            replacements.setdefault(term, "that health problem")
    for term in sorted(replacements, key=len, reverse=True):
        clean, _ = _replace_term(clean, term, replacements[term])
    return clean


def _fact_dialogue(fact: Any) -> dict[str, Any]:
    hint = getattr(fact, "surface_answer", "").strip()
    partial = getattr(fact, "partial_answer", "").strip() or hint
    # Version-1 cases have no prepared full speech. Preserve their information
    # by falling back to the truth; the speaking prompt and local terminology
    # guard translate it. New version-2 uploads never need this fallback.
    full = getattr(fact, "full_answer", "").strip() or fact.fact
    return {
        "id": fact.id,
        "topic": fact.category,
        # Clinical truth is consistency guidance. Version-2 cases have prepared
        # lay speech; version-1 cases may use the truth as a guarded fallback.
        "clinical_truth_do_not_quote": fact.fact,
        "hint_answer": hint,
        "partial_answer": partial,
        "full_answer": full,
        "sensitivity": getattr(fact, "sensitivity", "medium"),
        "full_when": fact.reveal_when,
    }


def _uploaded_material(case_file: Any) -> tuple[dict[str, Any], set[str], list[str], str]:
    content = case_file.case
    persona = content.persona
    facts = [_fact_dialogue(fact) for fact in content.facts]
    difficulty = case_file.difficulty or "medium"
    return ({
        "patient": {
            "name": persona.name,
            "age_band": content.demographics.age_band,
            "sex": content.demographics.sex,
            "personality": persona.personality,
            "speaking_style": persona.speaking_style,
            "life_story": persona.life_story,
            "baseline_emotion": persona.emotional_state,
            "opening_line_already_said": persona.opening_line,
        },
        "dialogue_facts": facts,
        "explicit_denials": content.denials,
        "unknown_information_rule": "If it is not a fact or explicit denial, do not invent a firm yes or no. Say you have not noticed, do not know, or are unsure, whichever a real patient could naturally know.",
        "forbidden_medical_terms": content.jargon,
    }, {fact["id"] for fact in facts}, list(content.jargon), difficulty)


def _built_in_material(context: dict[str, Any], difficulty: str) -> tuple[dict[str, Any], set[str], list[str], str]:
    case, persona = context["case"], context["persona"]
    answers = persona.get("answers", {})
    facts = []
    for fact in case["facts"]:
        answer = answers.get(fact["id"], {})
        hint = answer.get("vague") or "I'm not sure how to describe it."
        full = answer.get("full") or hint
        facts.append({
            "id": fact["id"],
            "topic": fact["topic"],
            "clinical_truth_do_not_quote": fact["truth"],
            "hint_answer": hint,
            "partial_answer": hint,
            "full_answer": full,
            "sensitivity": "medium",
            "full_when": fact.get("unlock_examples", []),
        })
    jargon = list(case.get("jargon", []))
    return ({
        "patient": {
            "name": persona["name"],
            "age": case["demographics"]["age"],
            "sex": case["demographics"]["sex"],
            "personality": persona.get("personality"),
            "speaking_style": persona.get("voice_direction"),
            "life_story": persona.get("life_story"),
            "baseline_emotion": persona.get("emotion"),
            "opening_line_already_said": persona["opening_line"],
        },
        "dialogue_facts": facts,
        "explicit_denials": [item["topic"] for item in case.get("denials", [])],
        "unknown_information_rule": "If it is not a fact or explicit denial, do not invent a firm yes or no. Say you have not noticed, do not know, or are unsure.",
        "forbidden_medical_terms": jargon,
    }, {fact["id"] for fact in facts}, jargon, difficulty)


class PatientConversation:
    def __init__(self, cases: CaseRepository, states: InterviewStateStore | None = None):
        self._cases = cases
        self._states = states or InterviewStateStore()
        self._system = SystemPrompt.load("patient_conversation")

    def _material(self, scenario_id: str) -> tuple[dict[str, Any], set[str], list[str], str] | None:
        scenario = self._cases.get_scenario(scenario_id)
        if scenario is None:
            return None
        if scenario["uploaded"]:
            case_file = self._cases.uploads.get(scenario["caseId"])
            return _uploaded_material(case_file) if case_file else None
        context = self._cases.get_patient_context(scenario_id)
        return _built_in_material(context, scenario["difficulty"]) if context else None

    def case_sheet(self, scenario_id: str) -> str | None:
        """Compatibility/debug view without per-session state."""
        material = self._material(scenario_id)
        if material is None:
            return None
        case, _, _, difficulty = material
        return _sheet({**case, "difficulty": {"level": difficulty, **DIFFICULTY_POLICIES[difficulty]}})

    def opening_line(self, scenario_id: str) -> str | None:
        scenario = self._cases.get_scenario(scenario_id)
        return scenario.get("openingLine") if scenario else None

    def reply(
        self,
        scenario_id: str,
        history: list[Turn],
        message: str,
        session_id: str | None = None,
    ) -> PatientReply:
        material = self._material(scenario_id)
        if material is None:
            raise KeyError(scenario_id)
        case, fact_ids, jargon, difficulty = material
        state = self._states.get_or_create(session_id, scenario_id, difficulty)

        context = _sheet({
            **case,
            "difficulty": {"level": difficulty, **DIFFICULTY_POLICIES[difficulty]},
            "session_state": state.public_context(),
            "response_contract": {
                "reply": "Natural spoken patient response, 1-3 short sentences, with no medical terminology.",
                "disclosures": "Only facts actually communicated in this reply, with their new hint/partial/full level.",
                "emotion": "The patient's short current emotional state after this turn.",
            },
        })

        opening = self.opening_line(scenario_id)
        turns = [Turn("assistant", opening)] if opening else []
        turns += history[-MAX_HISTORY_MESSAGES:]
        turns.append(Turn("user", message))
        messages = [ChatMessage(role=turn.role, content=_mint(turn.content)) for turn in turns]  # type: ignore[arg-type]

        result = chat(ChatRequest(
            purpose="interview.reply.v2",
            model=load_openai_settings().model_fast,
            system=self._system,
            context=_mint(context),
            messages=messages,
            temperature=REPLY_TEMPERATURE,
            json_schema={"name": "patient_turn", "schema": strict_json_schema(PatientTurnOutput)},
            max_output_tokens=MAX_REPLY_TOKENS,
        ))
        try:
            output = PatientTurnOutput.model_validate_json(result.text)
        except ValidationError as error:
            raise OpenAICallError(f"The patient returned an invalid structured response: {error.errors()[0]['msg']}") from error

        updates = [(item.fact_id, item.level) for item in output.disclosures]
        self._states.apply(state.id, fact_ids, updates, output.emotion)
        reply = sanitize_medical_language(output.reply, jargon)
        if not reply:
            reply = "I'm sorry, I'm not quite sure how to answer that."

        return PatientReply(
            text=reply,
            model=result.model,
            source=result.source,
            latency_ms=result.latency_ms,
            cost_usd=result.cost_usd,
            session_id=state.id,
        )


def parse_history(raw: Any) -> list[Turn]:
    """Validate recent browser history: [{"role": "user"|"assistant", "content": str}, ...]."""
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
