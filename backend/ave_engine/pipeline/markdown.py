"""Case content <-> Markdown, for the teacher review.

The teacher edits a case as a Markdown document instead of JSON. The format is
fixed (headings and "- Label: value" lines) so it parses back without loss;
`markdown_to_case` returns a plain dict that is then validated by `CaseContent`.
Fields the teacher does not edit here (suggested difficulty, persona source) are
carried over from the stored case."""

from __future__ import annotations

import re
from typing import Any, get_args

from .schema import CaseContent, FactCategory

FACT_CATEGORIES: tuple[str, ...] = get_args(FactCategory)

# Section headings (## ...) in document order.
SECTION_TITLES = {
    "student_task": "Student task",
    "demographics": "Patient",
    "persona": "Persona",
    "facts": "Facts",
    "denials": "Denies",
    "jargon": "Words the patient never uses",
    "hidden": "Hidden from the patient",
}

PERSONA_FIELDS = {
    "name": "Name",
    "personality": "Personality",
    "speaking_style": "Speaking style",
    "life_story": "Life story",
    "emotional_state": "Emotional state",
    "opening_line": "Opening line",
}
DEMOGRAPHIC_FIELDS = {"age_band": "Age band", "sex": "Sex"}
FACT_FIELDS = {
    "category": "Category",
    "source": "Source",
    "fact": "Clinical truth",
    "surface_answer": "Hint answer",
    "partial_answer": "Partial answer",
    "full_answer": "Full spoken answer",
    "sensitivity": "Sensitivity",
    "reveal_when": "Reveals fully when",
}
HIDDEN_FIELDS = {"diagnosis": "Diagnosis", "findings": "Findings"}


class MarkdownCaseError(ValueError):
    def __init__(self, problems: list[str]):
        super().__init__("; ".join(problems))
        self.problems = problems


# ---------------------------------------------------------------------------
# Case -> Markdown


def _category_label(category: str) -> str:
    return category.replace("_", " ")


def _bullets(items: list[str]) -> list[str]:
    return [f"- {item}" for item in items]


def case_to_markdown(case: CaseContent) -> str:
    lines: list[str] = [f"# {case.title}", ""]

    lines += [f"## {SECTION_TITLES['student_task']}", "", case.student_task, ""]

    lines += [f"## {SECTION_TITLES['demographics']}", ""]
    lines += [f"- {label}: {getattr(case.demographics, key)}" for key, label in DEMOGRAPHIC_FIELDS.items()]
    lines.append("")

    lines += [f"## {SECTION_TITLES['persona']}", ""]
    for key, label in PERSONA_FIELDS.items():
        lines += [f"### {label}", "", getattr(case.persona, key), ""]

    lines += [f"## {SECTION_TITLES['facts']}", ""]
    for fact in case.facts:
        lines += [f"### {fact.id}", ""]
        for key, label in FACT_FIELDS.items():
            value = getattr(fact, key)
            if key == "category":
                value = _category_label(value)
            lines.append(f"- {label}: {value}")
        lines.append("")

    lines += [f"## {SECTION_TITLES['denials']}", ""] + _bullets(case.denials) + [""]
    lines += [f"## {SECTION_TITLES['jargon']}", ""] + _bullets(case.jargon) + [""]

    hidden = case.hidden_from_patient
    lines += [f"## {SECTION_TITLES['hidden']}", ""]
    lines += [f"### {HIDDEN_FIELDS['diagnosis']}", "", hidden.diagnosis, ""]
    lines += [f"### {HIDDEN_FIELDS['findings']}", ""] + _bullets(hidden.findings) + [""]

    return "\n".join(lines).rstrip() + "\n"


# ---------------------------------------------------------------------------
# Markdown -> case dict

def _norm(text: str) -> str:
    return re.sub(r"[\s_\-]+", " ", text.strip().strip(":").lower()).strip()


SECTIONS_BY_NAME = {_norm(title): key for key, title in SECTION_TITLES.items()}
SECTIONS_BY_NAME.update({
    "task": "student_task",
    "demographics": "demographics",
    "denials": "denials",
    "jargon": "jargon",
    "hidden": "hidden",
})
HEADING = re.compile(r"^(#{1,3})\s+(.*?)\s*#*\s*$")
BULLET = re.compile(r"^\s*[-*+]\s+(.*)$")
COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)


def _split(lines: list[str], level: int) -> tuple[list[str], list[tuple[str, list[str]]]]:
    """Split lines at headings of exactly `level`: (lines before the first, [(heading, body)])."""
    head: list[str] = []
    parts: list[tuple[str, list[str]]] = []
    for line in lines:
        match = HEADING.match(line)
        if match and len(match.group(1)) == level:
            parts.append((match.group(2), []))
        elif parts:
            parts[-1][1].append(line)
        else:
            head.append(line)
    return head, parts


def _text(lines: list[str]) -> str:
    """Free text: keeps paragraphs, trims blank lines at the ends."""
    return "\n".join(line.rstrip() for line in lines).strip()


def _list(lines: list[str]) -> list[str]:
    """Bullet items; an indented or plain line continues the item above."""
    items: list[str] = []
    for line in lines:
        if not line.strip():
            continue
        match = BULLET.match(line)
        if match:
            items.append(match.group(1).strip())
        elif items:
            items[-1] = f"{items[-1]} {line.strip()}"
    return [item for item in items if item]


def _fields(lines: list[str], labels: dict[str, str], where: str, problems: list[str]) -> dict[str, str]:
    """"- Label: value" lines; plain lines continue the field above."""
    by_label = {_norm(label): key for key, label in labels.items()}
    values: dict[str, str] = {}
    current: str | None = None
    for line in lines:
        if not line.strip():
            continue
        match = BULLET.match(line)
        body = match.group(1) if match else line.strip()
        label, sep, value = body.partition(":")
        key = by_label.get(_norm(label)) if sep else None
        if key:
            values[key] = value.strip()
            current = key
        elif current and not match:
            values[current] = f"{values[current]} {body}".strip()
        else:
            problems.append(f"{where}: unexpected line \"{body[:60]}\" (use \"- Label: value\")")
    for key, label in labels.items():
        if key not in values:
            problems.append(f"{where}: missing \"- {label}:\" line")
    return values


def _subsections(body: list[str], labels: dict[str, str], where: str, problems: list[str]) -> dict[str, list[str]]:
    by_label = {_norm(label): key for key, label in labels.items()}
    _, parts = _split(body, 3)
    found: dict[str, list[str]] = {}
    for heading, lines in parts:
        key = by_label.get(_norm(heading))
        if key is None:
            problems.append(f"{where}: unknown heading \"### {heading}\"")
        else:
            found[key] = lines
    for key, label in labels.items():
        if key not in found:
            problems.append(f"{where}: missing \"### {label}\"")
    return found


def _category(value: str, where: str, problems: list[str]) -> str:
    category = _norm(value).replace(" ", "_")
    if category not in FACT_CATEGORIES:
        allowed = ", ".join(_category_label(c) for c in FACT_CATEGORIES)
        problems.append(f"{where}: unknown category \"{value}\" (use one of: {allowed})")
    return category


def _source(value: str, where: str, problems: list[str]) -> str:
    source = _norm(value)
    if source not in ("record", "generated"):
        problems.append(f"{where}: source must be \"record\" or \"generated\", not \"{value}\"")
    return source


def _sensitivity(value: str, where: str, problems: list[str]) -> str:
    sensitivity = _norm(value)
    if sensitivity not in ("low", "medium", "high"):
        problems.append(f"{where}: sensitivity must be low, medium or high, not \"{value}\"")
    return sensitivity


def markdown_to_case(markdown: str, existing: CaseContent) -> dict[str, Any]:
    """Parse the teacher's Markdown into a CaseContent-shaped dict.
    Raises MarkdownCaseError with every structural problem found."""
    problems: list[str] = []
    lines = COMMENT.sub("", markdown.replace("\r\n", "\n")).split("\n")

    head, sections = _split(lines, 2)
    title = ""
    for line in head:
        match = HEADING.match(line)
        if match and len(match.group(1)) == 1:
            title = match.group(2).strip()
    if not title:
        problems.append("Title: the document must start with \"# <title>\"")

    found: dict[str, list[str]] = {}
    for heading, body in sections:
        key = SECTIONS_BY_NAME.get(_norm(heading))
        if key is None:
            problems.append(f"Unknown section \"## {heading}\"")
        elif key in found:
            problems.append(f"Section \"## {heading}\" appears twice")
        else:
            found[key] = body
    for key, title_text in SECTION_TITLES.items():
        if key not in found:
            problems.append(f"Missing section \"## {title_text}\"")
    if problems:
        raise MarkdownCaseError(problems)

    demographics = _fields(found["demographics"], DEMOGRAPHIC_FIELDS, "Patient", problems)
    if "sex" in demographics:
        demographics["sex"] = _norm(demographics["sex"])

    persona_parts = _subsections(found["persona"], PERSONA_FIELDS, "Persona", problems)
    persona: dict[str, Any] = {key: _text(lines) for key, lines in persona_parts.items()}
    persona["source"] = existing.persona.source

    facts: list[dict[str, str]] = []
    stray, fact_parts = _split(found["facts"], 3)
    if any(line.strip() for line in stray):
        problems.append("Facts: text before the first fact (each fact starts with \"### F<number>\")")
    for heading, body in fact_parts:
        fact_id = heading.strip()
        where = f"Facts → {fact_id}"
        values = _fields(body, FACT_FIELDS, where, problems)
        if "category" in values:
            values["category"] = _category(values["category"], where, problems)
        if "source" in values:
            values["source"] = _source(values["source"], where, problems)
        if "sensitivity" in values:
            values["sensitivity"] = _sensitivity(values["sensitivity"], where, problems)
        facts.append({"id": fact_id, **values})

    hidden_parts = _subsections(found["hidden"], HIDDEN_FIELDS, "Hidden from the patient", problems)

    if problems:
        raise MarkdownCaseError(problems)

    return {
        "title": title,
        "student_task": _text(found["student_task"]),
        "demographics": demographics,
        "facts": facts,
        "denials": _list(found["denials"]),
        "jargon": _list(found["jargon"]),
        "hidden_from_patient": {
            "diagnosis": _text(hidden_parts["diagnosis"]),
            "findings": _list(hidden_parts["findings"]),
        },
        "suggested_difficulty": existing.suggested_difficulty.model_dump(),
        "persona": persona,
    }


# ---------------------------------------------------------------------------
# Validation messages in the teacher's terms

_FIELD_LABELS = {
    **{key: label for key, label in FACT_FIELDS.items()},
    **PERSONA_FIELDS,
    **DEMOGRAPHIC_FIELDS,
    **HIDDEN_FIELDS,
    "id": "Id",
}


def describe_issues(issues: list[str], data: dict[str, Any]) -> list[str]:
    """Rewrite `format_issues` lines ("facts.1.fact: ...") with Markdown section names."""
    described: list[str] = []
    for issue in issues:
        location, sep, message = issue.partition(": ")
        if location == "(root)" and sep:
            # Model-level checks join several "loc: message" problems with "; ".
            described += describe_issues(message.split("; "), data)
        else:
            described.append(_describe(location, message, data) if sep else issue)
    return described


def _describe(location: str, message: str, data: dict[str, Any]) -> str:
    parts = location.split(".")
    top = parts[0]
    field = _FIELD_LABELS.get(parts[-1], parts[-1]) if len(parts) > 1 and not parts[-1].isdigit() else None
    if top == "facts" and len(parts) > 1 and parts[1].isdigit():
        index = int(parts[1])
        facts = data.get("facts") or []
        fact_id = facts[index].get("id", f"#{index + 1}") if index < len(facts) else f"#{index + 1}"
        where = f"Facts → {fact_id}"
    elif top == "hidden_from_patient":
        where = SECTION_TITLES["hidden"]
    elif top in SECTION_TITLES:
        where = SECTION_TITLES[top]
    elif top == "title":
        where, field = "Title", None
    else:
        return f"{location}: {message}"
    return f"{where}{f' → {field}' if field else ''}: {message}"
