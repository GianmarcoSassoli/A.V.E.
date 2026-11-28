"""Steps 3 and 4: the only pipeline steps that call OpenAI, always through
ave_engine.llm and always with AnonymizedText."""

from __future__ import annotations

import json

from pydantic import BaseModel, ValidationError

from ..llm import AnonymizedText, ChatMessage, ChatRequest, ChatResult, SystemPrompt, chat, load_openai_settings
from .schema import CaseContent, Extraction, Fact, Persona, PersonaFields, format_issues, strict_json_schema


def _parse(raw: str, model: type[BaseModel], step: str):
    try:
        value = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError(f"{step}: the model did not return valid JSON.") from exc
    try:
        return model.model_validate(value)
    except ValidationError as exc:
        issues = "; ".join(format_issues(exc)[:3])
        raise ValueError(f"{step}: the model's JSON does not match the schema ({issues}).") from exc


def extract_case(record: AnonymizedText) -> tuple[Extraction, ChatResult]:
    """Step 3: anonymized record -> structured case facts (temperature 0, cached)."""
    result = chat(ChatRequest(
        purpose="case.extract",
        model=load_openai_settings().model_smart,
        system=SystemPrompt.load("case_extraction"),
        messages=[ChatMessage("user", record)],
        temperature=0,
        json_schema={"name": "case_extraction", "schema": strict_json_schema(Extraction)},
        max_output_tokens=12_000,
    ))
    extraction: Extraction = _parse(result.text, Extraction, "Building case")
    # Everything from this step comes from the record; ids are renumbered to be safe.
    extraction.facts = [
        fact.model_copy(update={"id": f"F{index}", "source": "record"})
        for index, fact in enumerate(extraction.facts, start=1)
    ]
    return extraction, result


def create_persona(extraction: Extraction, extraction_output: ChatResult) -> CaseContent:
    """Step 4: case facts -> persona. Record facts are never handed back for the model to rewrite."""
    # The input is step 3's model output (from AnonymizedText), so it is anonymized too.
    case_json = AnonymizedText.from_model_output(extraction_output, extraction.model_dump_json(indent=2))
    result = chat(ChatRequest(
        purpose="case.persona",
        model=load_openai_settings().model_smart,
        system=SystemPrompt.load("case_persona"),
        messages=[ChatMessage("user", case_json)],
        temperature=0,
        json_schema={"name": "case_persona", "schema": strict_json_schema(Persona)},
        max_output_tokens=6_000,
    ))
    persona: Persona = _parse(result.text, Persona, "Creating persona")

    # Guard: the persona step may only add invented, non-clinical social details.
    generated = [
        Fact(**{**fact.model_dump(), "id": f"G{index}", "category": "social_history", "source": "generated"})
        for index, fact in enumerate(persona.extra_facts, start=1)
    ]
    fields = PersonaFields(**persona.model_dump(exclude={"extra_facts"}))
    return CaseContent(
        **extraction.model_dump(exclude={"facts"}),
        facts=[*extraction.facts, *generated],
        persona=fields,
    )
