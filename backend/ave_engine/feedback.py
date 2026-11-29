"""Feedback coach: assess a finished practice interview.

The model only classifies (which facts came out in which turn, 0-2 ratings with a
note, strengths, tips with quotes, suggested questions for uploaded cases, a short
history note per fact the patient told). Every score is computed here in code, so
the same classification always gives the same number. One OpenAI call per report,
at temperature 0, so repeating it is served from the disk cache.

Two rubrics: history taking (fact coverage first), and breaking bad news (a case
with kind "bad_news": how the news was given, the SPIKES steps, then what the
student found out about the patient's view). Both report the same three areas, so
past sessions and progress keep working; the report carries each area's label.

The report never contains the clinical truth of a fact: covered facts carry the
patient's own words from the transcript, missed facts only their topic and a
question the student could have asked. The structured history holds only what the
patient said: a model note is dropped for the patient's own words when it has a
number or a case detail the patient never said, or a medical term from the case.

This is the only importer of FEEDBACK_MINT (see llm/safe_input.py).
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import re
import time
from typing import Any, Literal

from .cases import CaseRepository
from .llm import ChatMessage, ChatRequest, SystemPrompt, chat, load_openai_settings
from .llm.safe_input import FEEDBACK_MINT, AnonymizedText

MAX_TURNS = 200
MAX_TURN_CHARS = 2_000
MAX_TOTAL_CHARS = 30_000
MAX_OUTPUT_TOKENS = 4_000
MAX_QUESTION_CHARS = 200

AREA_WEIGHTS = {"history": 0.5, "communication": 0.3, "structure": 0.2}
AREA_LABELS = {"history": "History taking", "communication": "Communication", "structure": "Structure"}

# Criterion ids must match prompts/feedback_coach.md, which holds the scoring rules.
COMMUNICATION = (
    ("open_questions", "Open questions"),
    ("empathy", "Empathy"),
    ("plain_language", "Plain language, no jargon"),
    ("final_summary", "Final summary"),
)
STRUCTURE = (
    ("opening", "Opening"),
    ("logical_order", "Logical order"),
    ("closing", "Closing"),
)

# Breaking bad news: criterion ids must match prompts/feedback_bad_news.md.
BAD_NEWS_COMMUNICATION = (
    ("warning_shot", "Warning shot"),
    ("clear_words", "Clear words, no jargon or euphemism"),
    ("small_chunks", "Small pieces, checks understanding"),
    ("gives_time", "Gives time after the news"),
    ("empathy", "Responds to emotion"),
)
BAD_NEWS_STRUCTURE = (
    ("setting", "Setting up"),
    ("perception", "Asks what she knows first"),
    ("invitation", "Asks how much she wants to know"),
    ("plan_summary", "Next steps and summary"),
    ("closing", "Closing and support"),
)


@dataclass(frozen=True)
class Rubric:
    prompt: str  # prompts/<prompt>.md
    communication: tuple[tuple[str, str], ...]
    structure: tuple[tuple[str, str], ...]
    weights: dict[str, float]
    labels: dict[str, str]
    jargon_criterion: str  # capped by the jargon rule in code
    communication_title: str
    structure_title: str


RUBRICS = {
    "history": Rubric(
        prompt="feedback_coach",
        communication=COMMUNICATION,
        structure=STRUCTURE,
        weights=AREA_WEIGHTS,
        labels=AREA_LABELS,
        jargon_criterion="plain_language",
        communication_title="How you talked",
        structure_title="How you ran the interview",
    ),
    # Scored on how the news is given, more than on what the student found out.
    "bad_news": Rubric(
        prompt="feedback_bad_news",
        communication=BAD_NEWS_COMMUNICATION,
        structure=BAD_NEWS_STRUCTURE,
        weights={"history": 0.2, "communication": 0.5, "structure": 0.3},
        labels={"history": "Patient's perspective", "communication": "Delivering the news", "structure": "SPIKES steps"},
        jargon_criterion="clear_words",
        communication_title="How you gave the news",
        structure_title="The SPIKES steps",
    ),
}

# Sections of the structured history, in the order a doctor writes them. Fact
# categories of built-in cases (cases.json) and uploaded cases (pipeline/schema.py).
HISTORY_LAYOUT = (
    ("presenting_complaint", "Presenting complaint", ("chief_complaint",)),
    # Breaking bad news: the patient's view comes before their symptoms.
    ("perception", "What the patient already knows", ("perception",)),
    ("information_preference", "How much the patient wants to know", ("information_preference",)),
    ("concerns", "Concerns and what matters", ("concerns",)),
    ("support", "Support", ("support",)),
    ("present_illness", "History of the presenting complaint", ("present_illness",)),
    ("past_medical_history", "Past medical history", ("past_medical_history",)),
    ("medications", "Medication", ("medications",)),
    ("allergies", "Allergies", ("allergies",)),
    ("family_history", "Family history", ("family_history",)),
    ("social_history", "Social history", ("habits", "social_history")),
)
HISTORY_SECTIONS = {category: label for _, label, categories in HISTORY_LAYOUT for category in categories}
MAX_NOTE_CHARS = 160

CATEGORY_TOPICS = {
    "chief_complaint": "main complaint",
    "present_illness": "current illness",
    "past_medical_history": "past medical history",
    "medications": "medication",
    "allergies": "allergies",
    "family_history": "family history",
    "habits": "habits",
    "social_history": "social history",
}
# Used when an uploaded fact's reveal_when is not a question and the model gave no usable one.
CATEGORY_QUESTIONS = {
    "chief_complaint": "Can you tell me more about the main problem that brought you in?",
    "present_illness": "When did this start, and how has it changed since then?",
    "past_medical_history": "Do you have any other health problems that you see a doctor for?",
    "medications": "Which medicines do you take regularly, and how often?",
    "allergies": "Are you allergic to any medicines or anything else?",
    "family_history": "Does any illness run in your family?",
    "habits": "Do you smoke or drink alcohol, and how much?",
    "social_history": "Can you tell me a bit about your home life and your work?",
}


class FeedbackError(ValueError):
    """The request cannot be turned into a feedback report."""


class FeedbackModelError(Exception):
    """The model's answer could not be used."""


@dataclass(frozen=True)
class Turn:
    role: Literal["student", "patient"]
    text: str


@dataclass(frozen=True)
class CaseFact:
    id: str
    topic: str
    truth: str
    key: bool
    weight: int
    reference: dict[str, Any]  # reference wording and example questions, shown to the model only
    question: str | None  # suggested question known in advance; None = the model writes one
    category: str = "present_illness"  # groups the structured history (HISTORY_LAYOUT)


@dataclass(frozen=True)
class FeedbackCase:
    scenario_id: str
    student_task: str
    jargon: list[str]
    facts: list[CaseFact]
    kind: str = "history"  # "history" or "bad_news" (RUBRICS)

    @property
    def rubric(self) -> Rubric:
        return RUBRICS[self.kind]

    @property
    def facts_needing_question(self) -> list[CaseFact]:
        return [fact for fact in self.facts if fact.question is None]


def _mint(text: str) -> AnonymizedText:
    return AnonymizedText.mint(FEEDBACK_MINT, text)


def is_question(text: str | None) -> bool:
    return bool(text and text.strip().endswith("?"))


# ---------------------------------------------------------------------------
# Case loading (built-in and uploaded cases have different fact formats)


def load_feedback_case(cases: CaseRepository, scenario_id: str) -> FeedbackCase | None:
    scenario = cases.get_scenario(scenario_id)
    if scenario is None:
        return None
    if scenario["uploaded"]:
        case_file = cases.uploads.get(scenario["caseId"])
        return _uploaded_case(scenario_id, case_file) if case_file else None
    context = cases.get_patient_context(scenario_id)
    return _built_in_case(scenario_id, context) if context else None


def _built_in_case(scenario_id: str, context: dict[str, Any]) -> FeedbackCase:
    case, persona = context["case"], context["persona"]
    answers = persona.get("answers", {})
    facts = []
    for fact in case["facts"]:
        answer = answers.get(fact["id"], {})
        examples = [e for e in fact.get("unlock_examples", []) if e.strip()]
        facts.append(CaseFact(
            id=fact["id"],
            topic=fact["topic"],
            truth=fact["truth"],
            key=bool(fact.get("key")),
            weight=2 if fact.get("key") else 1,
            reference={
                "vague_mention_sounds_like": answer.get("vague"),
                "full_mention_sounds_like": answer.get("full"),
                "specific_questions_about_it": examples,
            },
            question=examples[0] if examples else f"Can you tell me about your {fact['topic']}?",
            category=fact.get("category", "present_illness"),
        ))
    return FeedbackCase(
        scenario_id, case.get("student_task", ""), list(case.get("jargon", [])), facts,
        kind=case.get("kind", "history"),
    )


def _uploaded_case(scenario_id: str, case_file) -> FeedbackCase:
    content = case_file.case
    facts = []
    for fact in content.facts:
        reveal_when = fact.reveal_when.strip()
        facts.append(CaseFact(
            id=fact.id,
            topic=CATEGORY_TOPICS.get(fact.category, fact.category.replace("_", " ")),
            truth=fact.fact,
            key=False,
            weight=1,  # uploaded facts all weigh the same
            reference={
                "vague_mention_sounds_like": fact.surface_answer,
                "comes_out_in_full_when": reveal_when,
            },
            question=reveal_when if is_question(reveal_when) else None,
            category=fact.category,
        ))
    return FeedbackCase(scenario_id, content.student_task, list(content.jargon), facts)


# ---------------------------------------------------------------------------
# Model call (classification only)


def _rating_schema() -> dict[str, Any]:
    return {
        "type": "object",
        "additionalProperties": False,
        "required": ["score", "note"],
        "properties": {"score": {"type": "integer", "enum": [0, 1, 2]}, "note": {"type": "string"}},
    }


def _ratings_schema(criteria) -> dict[str, Any]:
    ids = [criterion_id for criterion_id, _ in criteria]
    return {
        "type": "object",
        "additionalProperties": False,
        "required": ids,
        "properties": {criterion_id: _rating_schema() for criterion_id in ids},
    }


def _object(properties: dict[str, Any]) -> dict[str, Any]:
    return {"type": "object", "additionalProperties": False, "required": list(properties), "properties": properties}


def assessment_schema(rubric: Rubric) -> dict[str, Any]:
    return _object({
        "student_turns": {"type": "array", "items": _object({
            "turn": {"type": "integer"},
            "asks_about": {"type": "array", "items": {"type": "string"}},
        })},
        "patient_turns": {"type": "array", "items": _object({
            "turn": {"type": "integer"},
            "mentions": {"type": "array", "items": _object({
                "id": {"type": "string"},
                "level": {"type": "string", "enum": ["full", "vague"]},
            })},
        })},
        "communication": _ratings_schema(rubric.communication),
        "structure": _ratings_schema(rubric.structure),
        "strengths": {"type": "array", "items": {"type": "string"}},
        "tips": {"type": "array", "items": _object({
            "tip": {"type": "string"},
            "quote": {"type": "string"},
            "turn": {"type": "integer"},
        })},
        "suggested_questions": {"type": "array", "items": _object({
            "id": {"type": "string"},
            "question": {"type": "string"},
        })},
        "history_notes": {"type": "array", "items": _object({
            "id": {"type": "string"},
            "note": {"type": "string"},
        })},
    })


ASSESSMENT_SCHEMA = assessment_schema(RUBRICS["history"])


def case_context(case: FeedbackCase) -> str:
    checklist = [{"id": f.id, "topic": f.topic, "truth": f.truth, **f.reference} for f in case.facts]
    needing = [{"id": f.id, "topic": f.topic} for f in case.facts_needing_question]
    return "\n\n".join([
        f"STUDENT TASK: {case.student_task}",
        "FACT CHECKLIST (the hidden case):\n" + json.dumps(checklist, indent=1, ensure_ascii=False),
        "FACTS THAT NEED A SUGGESTED QUESTION:\n" + (json.dumps(needing, ensure_ascii=False) if needing else "none"),
    ])


def transcript_text(turns: list[Turn]) -> str:
    return "\n".join(
        f"[{index}] {'STUDENT' if turn.role == 'student' else 'PATIENT'}: {turn.text}"
        for index, turn in enumerate(turns)
    )


@dataclass(frozen=True)
class Assessment:
    data: dict[str, Any]
    model: str
    source: str
    latency_ms: int


class FeedbackCoach:
    def __init__(self, cases: CaseRepository):
        self._cases = cases
        self._systems = {kind: SystemPrompt.load(rubric.prompt) for kind, rubric in RUBRICS.items()}

    def assess(self, case: FeedbackCase, turns: list[Turn]) -> Assessment:
        result = chat(ChatRequest(
            purpose="feedback.assess" if case.kind == "history" else f"feedback.assess.{case.kind}",
            model=load_openai_settings().model_smart,
            system=self._systems[case.kind],
            context=_mint(case_context(case)),
            messages=[ChatMessage(role="user", content=_mint(transcript_text(turns)))],
            temperature=0,
            json_schema={"name": "interview_assessment", "schema": assessment_schema(case.rubric)},
            max_output_tokens=MAX_OUTPUT_TOKENS,
        ))
        try:
            data = json.loads(result.text)
        except json.JSONDecodeError as error:
            raise FeedbackModelError("The model returned output that is not valid JSON.") from error
        if not isinstance(data, dict):
            raise FeedbackModelError("The model returned output that is not a JSON object.")
        return Assessment(data=data, model=result.model, source=result.source, latency_ms=result.latency_ms)

    def report(self, scenario_id: str, turns: list[Turn]) -> dict[str, Any]:
        started = time.perf_counter()
        case = load_feedback_case(self._cases, scenario_id)
        if case is None:
            raise KeyError(scenario_id)
        if not any(turn.role == "student" for turn in turns):
            raise FeedbackError("The transcript has no student questions to assess.")
        assessment = self.assess(case, turns)
        report = score(case, turns, assessment.data)
        report["meta"] = {
            "model": assessment.model,
            "source": assessment.source,
            "llm_ms": assessment.latency_ms,
            "server_ms": round((time.perf_counter() - started) * 1000),
            "turns": len(turns),
        }
        return report


# ---------------------------------------------------------------------------
# Deterministic scoring


def _clamp_rating(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    return max(0, min(2, round(value)))


def normalize(text: str) -> str:
    text = re.sub(r"[’‘`]", "'", text.lower())
    return re.sub(r"[^a-z0-9']+", " ", text).strip()


def _truncate(text: str, limit: int = 180) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _percent(got: float, maximum: float) -> int:
    return 0 if maximum == 0 else round(got / maximum * 100)


def jargon_hits(jargon: list[str], turns: list[Turn]) -> list[str]:
    student_text = "\n".join(turn.text for turn in turns if turn.role == "student")
    return [
        term for term in jargon
        if term.strip() and re.search(rf"(^|[^a-z]){re.escape(term.lower())}($|[^a-z])", student_text, re.IGNORECASE)
    ]


def _list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _turn_index(value: Any, turns: list[Turn], role: str) -> int | None:
    """The turn number, if it is an int pointing at a turn of the expected role."""
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value < len(turns):
        return None
    return value if turns[value].role == role else None


def _suggested_questions(case: FeedbackCase, llm: dict[str, Any]) -> dict[str, str]:
    """Questions the model wrote for uploaded facts whose reveal_when is not a question.
    Only well-formed questions without case jargon are kept; the rest fall back by category."""
    needed = {fact.id for fact in case.facts_needing_question}
    questions: dict[str, str] = {}
    for item in _list(llm.get("suggested_questions")):
        item = _dict(item)
        fact_id, question = item.get("id"), item.get("question")
        if fact_id not in needed or fact_id in questions or not isinstance(question, str):
            continue
        question = " ".join(question.split())
        if not is_question(question) or len(question) > MAX_QUESTION_CHARS or jargon_hits(case.jargon, [Turn("student", question)]):
            continue
        questions[fact_id] = question
    return questions


def _fallback_question(case: FeedbackCase, fact: CaseFact) -> str:
    category = next((key for key, topic in CATEGORY_TOPICS.items() if topic == fact.topic), None)
    return CATEGORY_QUESTIONS.get(category or "", f"Can you tell me about your {fact.topic}?")


def score(case: FeedbackCase, turns: list[Turn], llm: dict[str, Any]) -> dict[str, Any]:
    """Turn the model's classification into the report. Never includes a fact's truth.

    History, decided from the model's turn-by-turn annotations:
    - "full" only when a patient turn states the fact in full AND the last student
      turn before it asked specifically about that fact (the patient's first turn
      never counts as asked);
    - "vague" when the fact came out only vaguely, or the patient volunteered it
      without a specific question;
    - "none" when no patient turn states it.
    Annotations that point at a turn of the wrong role, or at unknown facts, are ignored.
    """
    fact_ids = {fact.id for fact in case.facts}
    first_patient_turn = next((i for i, turn in enumerate(turns) if turn.role == "patient"), -1)

    asks_about: dict[int, set[str]] = {}
    for item in _list(llm.get("student_turns")):
        item = _dict(item)
        index = _turn_index(item.get("turn"), turns, "student")
        if index is not None:
            asks_about[index] = {fid for fid in _list(item.get("asks_about")) if fid in fact_ids}

    def last_student_turn_before(index: int) -> int:
        return next((i for i in range(index - 1, -1, -1) if turns[i].role == "student"), -1)

    mentions: dict[str, list[tuple[int, str, bool]]] = {}  # fact id -> (turn, level, asked)
    for item in _list(llm.get("patient_turns")):
        item = _dict(item)
        index = _turn_index(item.get("turn"), turns, "patient")
        if index is None:
            continue
        question = last_student_turn_before(index)
        for mention in _list(item.get("mentions")):
            mention = _dict(mention)
            fact_id = mention.get("id")
            if fact_id not in fact_ids:
                continue
            asked = index != first_patient_turn and fact_id in asks_about.get(question, set())
            level = "full" if mention.get("level") == "full" else "vague"
            mentions.setdefault(fact_id, []).append((index, level, asked))

    def rank(mention: tuple[int, str, bool]) -> int:
        _, level, asked = mention
        return 3 if level == "full" and asked else 2 if asked else 1

    questions = _suggested_questions(case, llm)
    credit = {"full": 1.0, "vague": 0.5, "none": 0.0}
    covered, missed = [], []
    earned = total_weight = 0.0
    for fact in case.facts:
        found = sorted(mentions.get(fact.id, []), key=lambda m: (-rank(m), m[0]))
        best = found[0] if found else None
        level = "none" if best is None else "full" if rank(best) == 3 else "vague"
        earned += fact.weight * credit[level]
        total_weight += fact.weight
        if level == "full":
            covered.append({
                "id": fact.id, "topic": fact.topic, "key": fact.key, "level": level,
                "evidence": _truncate(turns[best[0]].text),
            })
        else:
            missed.append({
                "id": fact.id, "topic": fact.topic, "key": fact.key, "level": level,
                "suggested_question": fact.question or questions.get(fact.id) or _fallback_question(case, fact),
            })

    rubric = case.rubric
    hits = jargon_hits(case.jargon, turns)
    communication_llm = _dict(llm.get("communication"))
    communication = []
    for criterion_id, label in rubric.communication:
        rating = _dict(communication_llm.get(criterion_id))
        value = _clamp_rating(rating.get("score"))
        note = rating.get("note") if isinstance(rating.get("note"), str) else ""
        method = "llm"
        if criterion_id == rubric.jargon_criterion:
            method = "llm+rule"
            if hits:
                value = min(value, 0 if len(hits) >= 2 else 1)
                note = f"Medical terms used: {', '.join(hits)}. {note}".strip()
        communication.append({"id": criterion_id, "label": label, "score": value, "max": 2, "note": note, "method": method})

    structure_llm = _dict(llm.get("structure"))
    structure = []
    for criterion_id, label in rubric.structure:
        rating = _dict(structure_llm.get(criterion_id))
        note = rating.get("note") if isinstance(rating.get("note"), str) else ""
        structure.append({
            "id": criterion_id, "label": label, "score": _clamp_rating(rating.get("score")),
            "max": 2, "note": note, "method": "llm",
        })

    def area(criteria: list[dict[str, Any]]) -> int:
        return _percent(sum(c["score"] for c in criteria), sum(c["max"] for c in criteria))

    area_scores = {
        "history": _percent(earned, total_weight),
        "communication": area(communication),
        "structure": area(structure),
    }
    total = round(sum(area_scores[name] * weight for name, weight in rubric.weights.items()))

    # Tips: keep only those whose quote really appears in a student turn.
    student_texts = [normalize(turn.text) for turn in turns if turn.role == "student"]
    tips = []
    for tip in _list(llm.get("tips")):
        tip = _dict(tip)
        text, quote = tip.get("tip"), tip.get("quote")
        if not isinstance(text, str) or not text.strip() or not isinstance(quote, str):
            continue
        normalized = normalize(quote)
        if len(normalized) >= 3 and any(normalized in student for student in student_texts):
            tips.append({"tip": text.strip(), "quote": quote.strip()})
        if len(tips) == 3:
            break

    strengths = [s.strip() for s in _list(llm.get("strengths")) if isinstance(s, str) and s.strip()][:4]

    levels = {item["id"]: item["level"] for item in covered + missed}
    return {
        "scenario_id": case.scenario_id,
        "kind": case.kind,
        "total_score": total,
        "area_scores": area_scores,
        "area_weights": rubric.weights,
        "area_labels": rubric.labels,
        "criteria_titles": {"communication": rubric.communication_title, "structure": rubric.structure_title},
        "facts_covered": covered,
        "facts_missed": missed,
        "history": structured_history(case, turns, llm, mentions, levels),
        "communication": communication,
        "structure": structure,
        "strengths": strengths,
        "tips": tips,
    }


# ---------------------------------------------------------------------------
# Structured history: what the student collected, grouped as a doctor writes it

_UNITS = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
    "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
    "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19,
}
_TENS = {"twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90}
_STOP_WORDS = frozenset({
    "about", "after", "also", "been", "before", "does", "from", "have", "into", "just", "like", "more",
    "only", "over", "says", "some", "than", "that", "them", "then", "they", "this", "were", "what",
    "when", "with", "your", "patient", "reports",
})


def numbers_in(text: str) -> set[int]:
    """Numbers written as digits or words ("16", "sixteen", "fifty-four")."""
    tokens = re.findall(r"\d+|[a-z]+", text.lower())
    found: set[int] = set()
    index = 0
    while index < len(tokens):
        token = tokens[index]
        if token.isdigit():
            found.add(int(token))
        elif token in _TENS:
            value = _TENS[token]
            if index + 1 < len(tokens) and tokens[index + 1] in _UNITS and 0 < _UNITS[tokens[index + 1]] < 10:
                value += _UNITS[tokens[index + 1]]
                index += 1
            found.add(value)
        elif token in _UNITS:
            found.add(_UNITS[token])
        index += 1
    return found


def _stem(word: str) -> str:
    """Rough stem so "tiredness" matches "tired" and "cigarettes" matches "cigarette"."""
    for ending in ("ness", "ing", "ed", "es", "ly", "s"):
        if word.endswith(ending) and len(word) - len(ending) >= 4:
            return word[: -len(ending)]
    return word


def _content_words(text: str) -> set[str]:
    return {
        _stem(word) for word in re.findall(r"[a-z]+", normalize(text))
        if len(word) >= 4 and word not in _STOP_WORDS
    }


def safe_note(note: Any, hidden_words: set[str], patient_text: str, jargon: list[str]) -> str | None:
    """The model's history note, or None when it may say more than the patient did:
    a number the patient never said, a word of a fact the patient has not told in full
    (`hidden_words`) that the patient never used, or a medical term from the case's
    jargon list."""
    if not isinstance(note, str):
        return None
    note = " ".join(note.split())
    if not note or len(note) > MAX_NOTE_CHARS:
        return None
    if not numbers_in(note) <= numbers_in(patient_text):
        return None
    if (_content_words(note) & hidden_words) - _content_words(patient_text):
        return None
    if jargon_hits(jargon, [Turn("student", note)]):
        return None
    return note


def relevant_excerpt(text: str, fact: CaseFact) -> str:
    """The sentence of a patient turn that is most about the fact (by shared words with
    its truth, topic and reference wording), so a long opening answer is not quoted whole.
    Always a slice of the patient's own text."""
    reference = " ".join(str(value) for value in fact.reference.values() if isinstance(value, str))
    wanted = _content_words(f"{fact.truth} {fact.topic} {reference}")
    spans = [match.span() for match in re.finditer(r"[^.!?…]+[.!?…]*", text) if match.group().strip()]
    if len(spans) <= 1 or not wanted:
        return _truncate(text)
    overlap = [len(_content_words(text[start:end]) & wanted) for start, end in spans]
    best = max(range(len(spans)), key=lambda i: (overlap[i], -i))
    if overlap[best] == 0:
        return _truncate(text)
    start, end = spans[best]
    # Keep the next sentence too when it is also about the fact.
    if best + 1 < len(spans) and overlap[best + 1] > 0:
        end = spans[best + 1][1]
    return _truncate(text[start:end].strip())


def structured_history(
    case: FeedbackCase,
    turns: list[Turn],
    llm: dict[str, Any],
    mentions: dict[str, list[tuple[int, str, bool]]],
    levels: dict[str, str],
) -> list[dict[str, Any]]:
    """The history the student collected, by section. A fact the patient told gets
    the model's note if it is safe (safe_note), else the patient's own words; a fact
    the patient never told gets no content, only its topic."""
    patient_text = "\n".join(turn.text for turn in turns if turn.role == "patient")
    # A fact the patient told in full is no secret any more ("mother" for "my mum");
    # the facts still hidden, even partly, must not leak through another fact's note.
    hidden_words = set().union(*(_content_words(f.truth) for f in case.facts if levels.get(f.id) != "full"))
    notes: dict[str, Any] = {}
    for item in _list(llm.get("history_notes")):
        item = _dict(item)
        if isinstance(item.get("id"), str) and item["id"] not in notes:
            notes[item["id"]] = item.get("note")

    sections: dict[str, dict[str, Any]] = {}
    order = {category: (position, section_id, label)
             for position, (section_id, label, categories) in enumerate(HISTORY_LAYOUT) for category in categories}
    for fact in case.facts:
        position, section_id, label = order.get(fact.category, (len(HISTORY_LAYOUT), "other", "Other"))
        found = sorted(mentions.get(fact.id, []), key=lambda m: (m[1] != "full", m[0]))
        item: dict[str, Any] = {"id": fact.id, "topic": fact.topic, "level": levels.get(fact.id, "none"),
                                "note": None, "note_source": None}
        if found:
            note = safe_note(notes.get(fact.id), hidden_words, patient_text, case.jargon)
            if note:
                item["note"], item["note_source"] = note, "coach"
            else:
                item["note"], item["note_source"] = relevant_excerpt(turns[found[0][0]].text, fact), "patient"
        section = sections.setdefault(section_id, {"id": section_id, "label": label, "position": position, "items": []})
        section["items"].append(item)
    return [
        {key: value for key, value in section.items() if key != "position"}
        for section in sorted(sections.values(), key=lambda s: s["position"])
    ]


# ---------------------------------------------------------------------------
# Request validation


def parse_turns(raw: Any) -> list[Turn]:
    """Validate the browser's transcript: [{"role": "student"|"patient", "text": str}, ...]."""
    if not isinstance(raw, list) or not raw:
        raise FeedbackError("turns must be a non-empty list.")
    if len(raw) > MAX_TURNS:
        raise FeedbackError(f"At most {MAX_TURNS} turns.")
    turns: list[Turn] = []
    total = 0
    for index, item in enumerate(raw):
        if not isinstance(item, dict) or item.get("role") not in ("student", "patient"):
            raise FeedbackError(f"turns[{index}] needs role 'student' or 'patient'.")
        text = item.get("text")
        if not isinstance(text, str):
            raise FeedbackError(f"turns[{index}].text must be a string.")
        text = text.strip()[:MAX_TURN_CHARS]
        if not text:
            continue
        total += len(text)
        if total > MAX_TOTAL_CHARS:
            raise FeedbackError(f"The transcript is longer than {MAX_TOTAL_CHARS} characters.")
        turns.append(Turn(item["role"], text))
    return turns
