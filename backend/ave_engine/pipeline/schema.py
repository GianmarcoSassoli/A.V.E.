"""Schema of an uploaded case file. The same pydantic models produce the JSON
Schema sent to OpenAI (strict structured output) and validate the model's
answer and the teacher's edits."""

from __future__ import annotations

import copy
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

Difficulty = Literal["easy", "medium", "hard"]
Temperament = Literal["calm", "anxious", "angry", "sad", "dismissive"]  # see ave_engine/temperaments.py
DIFFICULTIES: tuple[str, ...] = ("easy", "medium", "hard")
Sensitivity = Literal["low", "medium", "high"]
DisclosureLevel = Literal["hint", "partial", "full"]
FactCategory = Literal[
    "chief_complaint",
    "present_illness",
    "past_medical_history",
    "medications",
    "allergies",
    "family_history",
    "habits",
    "social_history",
]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Fact(Strict):
    id: str = Field(description="Stable id, e.g. F1, F2…")
    category: FactCategory
    fact: str = Field(description="The clinical truth, concise, in English, may use medical terms.")
    surface_answer: str = Field(
        description="A genuine hint for a broad question: first person, lay English, and must not reveal the full fact."
    )
    partial_answer: str = Field(
        default="",
        description="A guarded but useful lay answer that reveals part, but not all, of the clinical truth."
    )
    full_answer: str = Field(
        default="",
        description="The complete clinical truth as this patient would say it aloud in plain, first-person English."
    )
    sensitivity: Sensitivity = Field(
        default="medium",
        description="How reluctant a guarded patient is to discuss this fact."
    )
    reveal_when: str = Field(description="The kind of direct or follow-up question that makes the patient give the full fact.")
    source: Literal["record", "generated"]


class Demographics(Strict):
    age_band: str = Field(description="Age band only, e.g. '50-59'.")
    sex: Literal["female", "male", "unknown"]


class HiddenFromPatient(Strict):
    diagnosis: str = Field(description="Working or final diagnosis from the record. The patient never says it.")
    findings: list[str] = Field(description="Exam, lab and imaging results. The patient does not know them.")


class SuggestedDifficulty(Strict):
    level: Difficulty
    reason: str = Field(description="One sentence on why, based on the case's complexity.")


class Extraction(Strict):
    """Step 3 output: structured extraction from the anonymized record."""

    title: str = Field(description="Short neutral title naming the main complaint, without the diagnosis.")
    student_task: str = Field(
        description="One sentence task for the student, e.g. 'Take a focused history from a woman in her 50s with…'"
    )
    demographics: Demographics
    facts: list[Fact]
    denials: list[str] = Field(description="Symptoms the record says are absent, as the patient would deny them.")
    jargon: list[str] = Field(description="Medical terms from this case the patient must never use.")
    hidden_from_patient: HiddenFromPatient
    suggested_difficulty: SuggestedDifficulty


class PersonaCore(Strict):
    name: str = Field(description="Invented full name that fits age band and sex.")
    personality: str = Field(description="How the patient behaves in the conversation.")
    speaking_style: str = Field(description="Word choice, sentence length, verbal habits.")
    life_story: str = Field(description="Short invented background that does not add clinical facts.")
    emotional_state: str
    opening_line: str = Field(description="First words to the student: vague, lay language, about the chief complaint.")


class Persona(PersonaCore):
    """Step 4 output: persona enrichment."""

    extra_facts: list[Fact] = Field(
        description="Only invented NON-clinical social details (category social_history, source generated)."
    )


class PersonaFields(PersonaCore):
    source: Literal["generated"] = "generated"


class CaseContent(Extraction):
    """The editable part of a case, shown to the teacher."""

    persona: PersonaFields

    @model_validator(mode="after")
    def check_content(self) -> "CaseContent":
        problems = []
        if not self.facts:
            problems.append("facts: at least one fact is required")
        seen: set[str] = set()
        for index, fact in enumerate(self.facts):
            if fact.id in seen:
                problems.append(f"facts.{index}.id: duplicate fact id {fact.id}")
            seen.add(fact.id)
            for key in ("fact", "surface_answer", "reveal_when"):
                if not getattr(fact, key).strip():
                    problems.append(f"facts.{index}.{key}: must not be empty")
            # Version-1 case files did not store prepared partial/full speech.
            # Empty values remain valid so old approved cases keep loading; the
            # conversation engine derives safe fallbacks from the existing fields.
            for key in ("partial_answer", "full_answer"):
                value = getattr(fact, key)
                if value and not value.strip():
                    problems.append(f"facts.{index}.{key}: must not be whitespace")
        for key in ("name", "opening_line"):
            if not getattr(self.persona, key).strip():
                problems.append(f"persona.{key}: must not be empty")
        if problems:
            raise ValueError("; ".join(problems))
        return self


class CaseSource(Strict):
    kind: Literal["uploaded"] = "uploaded"
    language: Literal["en", "de"]
    model: str


class CaseFile(Strict):
    schema_version: Literal["ave-upload-1", "ave-upload-2"] = "ave-upload-2"
    case_id: str
    status: Literal["pending", "approved"]
    created_at: str
    approved_at: str | None
    difficulty: Difficulty | None
    # Teacher-picked preset (ave_engine/temperaments.py); None plays the persona as written.
    temperament: Temperament | None = None
    source: CaseSource
    case: CaseContent


def strict_json_schema(model: type[BaseModel]) -> dict[str, Any]:
    """JSON Schema in the shape OpenAI strict structured outputs require:
    every object closed and every property required, no titles or defaults."""
    schema = copy.deepcopy(model.model_json_schema())

    def walk(node: Any, is_properties_map: bool = False) -> None:
        if isinstance(node, list):
            for item in node:
                walk(item)
            return
        if not isinstance(node, dict):
            return
        if not is_properties_map:
            if isinstance(node.get("title"), str):
                del node["title"]
            node.pop("default", None)
            if node.get("type") == "object" and "properties" in node:
                node["additionalProperties"] = False
                node["required"] = list(node["properties"])
        for key, value in node.items():
            walk(value, is_properties_map=(key in ("properties", "$defs") and not is_properties_map))

    walk(schema)
    return schema


def format_issues(error: ValidationError) -> list[str]:
    issues = []
    for issue in error.errors():
        location = ".".join(str(part) for part in issue["loc"]) or "(root)"
        message = issue["msg"].removeprefix("Value error, ")
        issues.append(f"{location}: {message}")
    return issues
