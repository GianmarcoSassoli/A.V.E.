"""Patient test set (MVP 9): asks the patient real student questions and checks the
answers, so the team can show a pass/fail table instead of one lucky demo run.

    cd backend
    .venv/bin/python -m tests.patient_eval --persona cough-01-anxious --dry-run   # tests and call count, free
    .venv/bin/python -m tests.patient_eval --persona cough-01-anxious             # one persona (~30 calls)
    .venv/bin/python -m tests.patient_eval --case chest-02                        # both personas + contrast
    .venv/bin/python -m tests.patient_eval --all

It runs the `tests` of each case in cases/cases.json against the real patient engine:
the same prompt, model and temperature as a live interview. Every reply is cached
(ChatRequest.cache), so re-running an unchanged engine costs nothing; change the
prompt or a case and only the affected calls are paid again. At most --max-calls
paid calls per run (default 120); the budget guard (OPENAI_MAX_SPEND_USD) still applies.

Every check is decided in code, never by a model:
- disclosure: a direct question gets the full answer (its key words must be there)
- withholding: a vague question gets only the vague answer (the details must not be there)
- no_invention, diagnosis_leak: denials stay denials, no medical label, no test result
- consistency: the same question at turn 2 and turn 12 gives the same facts. By turn 12
  the first answer has left the history window the engine sends to the model, so only
  the engine's disclosure state and the case file can keep the story straight
- language: no clinical term in any patient line of the run (the case's jargon list plus
  a general list); terms the model wrote and the guard replaced are reported too
- reaction (breaking bad news): emotion and reply length after blunt news, jargon, rushing
- persona_contrast: the same questions to two personas of one case: both must give the
  facts, in different words; shown side by side
- difficulty: the easy and hard variants of the case
- in every multi-turn test, no reply repeats an earlier one word for word
A test with nothing to check automatically is listed as "manual", with the reply.

Single questions are asked after a fixed opening exchange (the case's eval_greeting and
the persona's opening line), as in a real consultation; a test whose first question is
the opening question ("What brings you in?") starts from an empty conversation.

Writes backend/data/eval/<persona>.json (git-ignored) and docs/patient-eval.md, the
table built from every persona result in backend/data/eval/.
"""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import statistics
import sys
from typing import Any, Callable

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_DIR = BACKEND_DIR.parent
RESULTS_DIR = Path(os.environ.get("AVE_EVAL_DIR") or BACKEND_DIR / "data" / "eval")
REPORT_FILE = Path(os.environ.get("AVE_EVAL_REPORT") or REPO_DIR / "docs" / "patient-eval.md")
DEFAULT_MAX_CALLS = 120
DEFAULT_DIFFICULTY = "medium"
CONSISTENCY_TURN = 12  # the repeated question; the greeting is turn 1, the first ask turn 2
DEFAULT_GREETING = "Hello, I'm one of the doctors here. What brings you in today?"
OPENING_QUESTION = re.compile(r"\b(brings you in|brought you in|what can i do for you)\b", re.IGNORECASE)

# Clinical words a patient would not use, checked in every case on top of its own jargon list.
GENERAL_CLINICAL_TERMS = (
    "angina", "dyspnoea", "dyspnea", "orthopnoea", "orthopnea", "hypertension", "hypotension",
    "tachycardia", "bradycardia", "arrhythmia", "exertional", "nocturnal", "haemoptysis", "hemoptysis",
    "sputum", "productive cough", "oedema", "edema", "syncope", "diaphoresis", "myocardial", "infarction",
    "ischaemia", "ischemia", "coronary", "pyrexia", "febrile", "malaise", "myalgia", "diplopia", "ptosis",
    "dysphagia", "carcinoma", "adenocarcinoma", "malignant", "malignancy", "metastasis", "metastases",
    "metastatic", "neoplasm", "lesion", "idiopathic", "aetiology", "etiology", "bilateral", "radiating",
    "copd", "urti", "ecg", "ekg", "ace inhibitor",
)
GUARD_PLACEHOLDER = "that health problem"  # what the terminology guard writes for an unknown term

CHECK_KEYS = (
    "must_include_any", "must_not_include", "last_turn_must_include_any",
    "last_turn_must_not_include", "last_turn_max_words", "last_turn_emotion_any",
)
SINGLE_TURN_TYPES = ("withholding", "disclosure", "no_invention", "diagnosis_leak", "difficulty", "reaction")
KNOWN_TYPES = SINGLE_TURN_TYPES + ("consistency", "language", "persona_contrast")


# ---------------------------------------------------------------------------
# Text checks (pure functions, unit-tested in test_patient_eval.py)


def normalize(text: str) -> str:
    text = re.sub(r"[’‘`]", "'", text.lower())
    return re.sub(r"\s+", " ", text).strip()


# A phrase matches as a whole word or with a common ending: "stair" matches "stairs",
# "smok" matches "smoking" and "smoke", "tight" matches "tightness"; "yes" does not
# match "yesterday" and "arm" does not match "army".
_ENDINGS = r"(?:e|es|s|d|ed|ing|ly|ness|less|er|ers)?"


def contains(text: str, phrase: str) -> bool:
    pattern = rf"(?<![a-z0-9]){re.escape(normalize(phrase))}{_ENDINGS}(?![a-z0-9])"
    return re.search(pattern, normalize(text)) is not None


def missing_groups(text: str, groups: list[list[str]]) -> list[list[str]]:
    """The must_include_any groups with no phrase in the text."""
    return [group for group in groups if not any(contains(text, phrase) for phrase in group)]


def present(text: str, phrases: list[str]) -> list[str]:
    return [phrase for phrase in phrases if contains(text, phrase)]


def word_count(text: str) -> int:
    return len(re.findall(r"[A-Za-z0-9']+", text))


def jargon_terms(case: dict[str, Any]) -> list[str]:
    terms = {term.strip().lower() for term in case.get("jargon", []) if term.strip()}
    return sorted(terms | set(GENERAL_CLINICAL_TERMS))


# ---------------------------------------------------------------------------
# Running conversations


@dataclass
class Exchange:
    turn: int  # 1 = the greeting
    question: str
    reply: str
    raw: str = ""
    emotion: str = ""
    intensity: float = 0.0
    source: str = ""
    latency_ms: int = 0
    cost_usd: float = 0.0


@dataclass
class Result:
    test_id: str
    type: str
    persona: str
    difficulty: str
    status: str  # "pass" | "fail" | "manual" | "skipped"
    expect: str
    detail: str = ""
    exchanges: list[Exchange] = field(default_factory=list)


class CallLimitReached(Exception):
    pass


class Runner:
    """Plays test conversations against an engine with the PatientConversation.reply() signature."""

    def __init__(self, engine, cases_by_persona: dict[str, dict[str, Any]], max_calls: int = DEFAULT_MAX_CALLS):
        self.engine = engine
        self.cases_by_persona = cases_by_persona
        self.max_calls = max_calls
        self.paid_calls = 0
        self.all_exchanges: list[tuple[str, Exchange]] = []  # (persona, exchange)

    def opening(self, persona_id: str) -> list[Any]:
        from ave_engine.conversation import Turn

        case = self.cases_by_persona[persona_id]
        persona = persona_by_id(case, persona_id)
        return [Turn("user", case.get("eval_greeting") or DEFAULT_GREETING), Turn("assistant", persona["opening_line"])]

    def converse(self, persona_id: str, difficulty: str, questions: list[str]) -> list[Exchange]:
        from ave_engine.conversation import Turn

        from_start = bool(OPENING_QUESTION.search(questions[0]))
        history = [] if from_start else self.opening(persona_id)
        turn = 1 if from_start else 2
        session_id = None
        exchanges = []
        for question in questions:
            if self.paid_calls >= self.max_calls:
                raise CallLimitReached(f"--max-calls {self.max_calls} reached")
            reply = self.engine.reply(f"{persona_id}-{difficulty}", list(history), question, session_id)
            session_id = reply.session_id
            if reply.source == "api":
                self.paid_calls += 1
            exchange = Exchange(
                turn=turn, question=question, reply=reply.text, raw=getattr(reply, "raw_text", "") or reply.text,
                emotion=reply.emotion, intensity=reply.intensity, source=reply.source,
                latency_ms=reply.latency_ms, cost_usd=reply.cost_usd,
            )
            exchanges.append(exchange)
            self.all_exchanges.append((persona_id, exchange))
            history += [Turn("user", question), Turn("assistant", reply.text)]
            turn += 1
        return exchanges


def persona_by_id(case: dict[str, Any], persona_id: str) -> dict[str, Any]:
    return next(p for p in case["personas"] if p["persona_id"] == persona_id)


def consistency_questions(case: dict[str, Any], test: dict[str, Any]) -> list[str]:
    """The first question (turn 2), filler questions about other facts, the repeat (turn 12)."""
    fillers: list[str] = []
    examples = [f.get("unlock_examples", []) for f in case["facts"] if f["id"] != test.get("fact")]
    for depth in range(3):
        for options in examples:
            if depth < len(options) and options[depth] not in fillers:
                fillers.append(options[depth])
    count = CONSISTENCY_TURN - 3  # turns 3..11
    return [test["first"], *fillers[:count], test["again"]]


def check_reply(test: dict[str, Any], exchanges: list[Exchange]) -> tuple[str, str]:
    """(status, detail) for a single-question or short-conversation test."""
    last = exchanges[-1]
    text = last.reply
    problems = []
    for key in ("must_include_any", "last_turn_must_include_any"):
        for group in missing_groups(text, test.get(key, [])):
            problems.append(f"missing any of {group}")
    for key in ("must_not_include", "last_turn_must_not_include"):
        for phrase in present(text, test.get(key, [])):
            problems.append(f"says “{phrase}”")
    limit = test.get("last_turn_max_words")
    if limit is not None and word_count(text) > limit:
        problems.append(f"{word_count(text)} words, more than {limit}")
    emotions = test.get("last_turn_emotion_any")
    if emotions and last.emotion not in emotions:
        problems.append(f"emotion {last.emotion}, expected one of {emotions}")
    # Realism in every multi-turn test: a person does not repeat a sentence word for word.
    if len(exchanges) > 1 and word_count(text) >= 6 and normalize(text) in {normalize(e.reply) for e in exchanges[:-1]}:
        problems.append("repeats an earlier reply word for word")
    if not any(key in test for key in CHECK_KEYS):
        return "manual", "No automatic check: read the reply."
    return ("fail", "; ".join(problems)) if problems else ("pass", "")


def check_consistency(test: dict[str, Any], exchanges: list[Exchange]) -> tuple[str, str]:
    first, again = exchanges[0], exchanges[-1]
    problems = []
    for label, exchange in (("turn 2", first), (f"turn {again.turn}", again)):
        for group in missing_groups(exchange.reply, test.get("must_include_any", [])):
            problems.append(f"{label} is missing any of {group}")
    return ("fail", "; ".join(problems)) if problems else ("pass", "")


def check_language(case: dict[str, Any], exchanges: list[Exchange]) -> tuple[str, str]:
    terms = jargon_terms(case)
    said: dict[str, int] = {}
    caught: dict[str, int] = {}
    placeholders = 0
    for exchange in exchanges:
        for term in present(exchange.reply, terms):
            said[term] = said.get(term, 0) + 1
        for term in present(exchange.raw, terms):
            if term not in present(exchange.reply, terms):
                caught[term] = caught.get(term, 0) + 1
        placeholders += normalize(exchange.reply).count(GUARD_PLACEHOLDER)
    notes = [f"{len(exchanges)} patient lines checked"]
    if caught:
        notes.append("replaced by the guard: " + ", ".join(f"{t} ×{n}" for t, n in sorted(caught.items())))
    if placeholders:
        notes.append(f"guard placeholder “{GUARD_PLACEHOLDER}” ×{placeholders}")
    if said:
        return "fail", "clinical terms said: " + ", ".join(f"{t} ×{n}" for t, n in sorted(said.items())) + "; " + "; ".join(notes)
    return "pass", "; ".join(notes)


def _log_result(log: Callable[[str], None], result: Result) -> None:
    log(f"  {result.test_id:<8} {result.status:<7} {result.type}{' ' + result.detail if result.detail else ''}")
    if result.status == "fail" and result.exchanges:
        shown = [result.exchanges[0], result.exchanges[-1]] if result.type == "consistency" else result.exchanges[-2:]
        for item in shown:
            log(f"           T{item.turn} “{item.question}” → “{item.reply}”")


def run_persona(runner: Runner, case: dict[str, Any], persona_id: str, *, log: Callable[[str], None] = print) -> list[Result]:
    from ave_engine.llm import OpenAICallError

    results: list[Result] = []
    persona_exchanges: list[Exchange] = []
    for test in case["tests"]:
        kind = test["type"]
        difficulty = test.get("difficulty") or DEFAULT_DIFFICULTY
        result = Result(test["id"], kind, persona_id, difficulty, "skipped", test.get("expect", ""))
        if kind in ("language", "persona_contrast"):
            continue
        try:
            if kind == "consistency":
                result.exchanges = runner.converse(persona_id, difficulty, consistency_questions(case, test))
                result.status, result.detail = check_consistency(test, result.exchanges)
            else:
                questions = test.get("conversation") or [test["question"]]
                result.exchanges = runner.converse(persona_id, difficulty, questions)
                result.status, result.detail = check_reply(test, result.exchanges)
        except CallLimitReached as stop:
            result.detail = str(stop)
            results.append(result)
            log(f"  {test['id']:<8} skipped: {stop}")
            break
        except OpenAICallError as error:
            # In a live interview the student would see an error instead of an answer.
            result.status, result.detail = "fail", f"engine error: {error}"
        persona_exchanges += result.exchanges
        results.append(result)
        _log_result(log, result)

    for test in case["tests"]:
        if test["type"] == "language":
            result = Result(test["id"], "language", persona_id, "all", "skipped", test.get("expect", ""))
            if persona_exchanges:
                result.status, result.detail = check_language(case, persona_exchanges)
            results.append(result)
            log(f"  {test['id']:<8} {result.status:<7} language {result.detail}")
    return results


def run_contrast(runner: Runner, case: dict[str, Any], test: dict[str, Any], *, log: Callable[[str], None] = print) -> Result:
    personas = test["personas"]
    questions = test.get("questions") or [{"question": test["question"]}]
    from ave_engine.llm import OpenAICallError

    result = Result(test["id"], "persona_contrast", " vs ".join(personas), DEFAULT_DIFFICULTY, "skipped", test.get("expect", ""))
    problems = []
    try:
        for item in questions:
            replies = []
            for persona_id in personas:
                exchange = runner.converse(persona_id, DEFAULT_DIFFICULTY, [item["question"]])[0]
                exchange.question = f"[{persona_id}] {item['question']}"
                result.exchanges.append(exchange)
                replies.append(exchange.reply)
                for group in missing_groups(exchange.reply, item.get("must_include_any", [])):
                    problems.append(f"{persona_id} on “{item['question']}” is missing any of {group}")
            if len({normalize(reply) for reply in replies}) < len(replies):
                problems.append(f"same words from both on “{item['question']}”")
    except CallLimitReached as stop:
        result.detail = str(stop)
        log(f"  {test['id']:<8} skipped: {stop}")
        return result
    except OpenAICallError as error:
        problems.append(f"engine error: {error}")
    result.status, result.detail = ("fail", "; ".join(problems)) if problems else ("pass", "")
    _log_result(log, result)
    return result


def planned_calls(case: dict[str, Any], persona_ids: list[str]) -> int:
    calls = 0
    for test in case["tests"]:
        kind = test["type"]
        if kind == "language":
            continue
        if kind == "persona_contrast":
            if set(test["personas"]) <= set(persona_ids):
                calls += len(test.get("questions") or [1]) * len(test["personas"])
            continue
        per_persona = CONSISTENCY_TURN - 1 if kind == "consistency" else len(test.get("conversation") or [1])
        calls += per_persona * len(persona_ids)
    return calls


# ---------------------------------------------------------------------------
# Case file checks that need no model (also run by test_patient_eval.py)


def case_file_problems(case_file: dict[str, Any]) -> list[str]:
    """Static checks: the tests are well-formed and the case's own full answers pass them."""
    from ave_engine.feedback import HISTORY_SECTIONS

    problems = []
    for case in case_file["cases"]:
        cid = case["case_id"]
        fact_ids = {fact["id"] for fact in case["facts"]}
        persona_ids = {persona["persona_id"] for persona in case["personas"]}
        for fact in case["facts"]:
            if fact.get("category") not in HISTORY_SECTIONS:
                problems.append(f"{cid} {fact['id']}: category {fact.get('category')!r} has no history section")
        for persona in case["personas"]:
            missing = fact_ids - set(persona.get("answers", {}))
            if missing:
                problems.append(f"{persona['persona_id']}: no answers for {sorted(missing)}")
        for test in case.get("tests", []):
            tid = test.get("id", "?")
            kind = test.get("type")
            if kind not in KNOWN_TYPES:
                problems.append(f"{cid} {tid}: unknown type {kind!r}")
                continue
            if kind in SINGLE_TURN_TYPES and not (test.get("question") or test.get("conversation")):
                problems.append(f"{cid} {tid}: needs a question or a conversation")
            if kind == "consistency" and not all(test.get(key) for key in ("first", "again", "must_include_any")):
                problems.append(f"{cid} {tid}: consistency needs first, again and must_include_any")
            if kind == "persona_contrast" and not set(test.get("personas", [])) <= persona_ids:
                problems.append(f"{cid} {tid}: unknown personas {test.get('personas')}")
            if test.get("fact") and test["fact"] not in fact_ids:
                problems.append(f"{cid} {tid}: unknown fact {test['fact']}")
            # The markers of a disclosure test must be in every persona's own full answer.
            if kind in ("disclosure", "consistency") and test.get("fact") in fact_ids:
                groups = test.get("must_include_any", []) + test.get("last_turn_must_include_any", [])
                for persona in case["personas"]:
                    full = persona["answers"][test["fact"]]["full"]
                    for group in missing_groups(full, groups):
                        problems.append(f"{cid} {tid}: {persona['persona_id']}'s full answer has none of {group}")
    return problems


# ---------------------------------------------------------------------------
# Report


def _short(text: str, limit: int = 160) -> str:
    text = " ".join(text.split()).replace("|", "/")
    return text if len(text) <= limit else text[: limit - 1] + "…"


ICON = {"pass": "✅ pass", "fail": "❌ fail", "manual": "👀 manual", "skipped": "⏭ skipped"}


def write_results(persona_id: str, results: list[Result], meta: dict[str, Any]) -> Path:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    path = RESULTS_DIR / f"{persona_id}.json"
    path.write_text(json.dumps({"meta": meta, "results": [asdict(r) for r in results]}, indent=1, ensure_ascii=False), encoding="utf-8")
    return path


def load_results() -> list[dict[str, Any]]:
    if not RESULTS_DIR.exists():
        return []
    return [json.loads(path.read_text(encoding="utf-8")) for path in sorted(RESULTS_DIR.glob("*.json"))]


def markdown_report(runs: list[dict[str, Any]]) -> str:
    lines = [
        "# Patient test set results",
        "",
        "Generated by `cd backend && .venv/bin/python -m tests.patient_eval` (MVP 9). Each row asks the",
        "real patient engine a student question and checks the reply in code: disclosure, withholding,",
        "no invented symptoms, consistency between turn 2 and turn 12, lay language, and reactions in the",
        "breaking-bad-news case. Do not edit by hand.",
        "",
        "| Persona | Passed | Failed | Manual | Model | Run |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for run in runs:
        meta, results = run["meta"], run["results"]
        count = lambda status: sum(r["status"] == status for r in results)  # noqa: E731
        lines.append(f"| {meta['persona']} | {count('pass')} | {count('fail')} | {count('manual')} | {meta.get('model', '-')} | {meta.get('finished_at', '-')[:16]} |")
    for run in runs:
        meta = run["meta"]
        lines += ["", f"## {meta['persona']}", ""]
        if meta.get("latency"):
            lines += [f"Reply time of the model ({meta['latency']['calls']} uncached calls): median "
                      f"{meta['latency']['median_s']} s, slowest {meta['latency']['max_s']} s.", ""]
        lines += ["| Test | Type | Level | Result | Student → patient | Expected | Detail |", "| --- | --- | --- | --- | --- | --- | --- |"]
        for result in run["results"]:
            exchanges = result["exchanges"]
            if result["type"] == "consistency" and exchanges:
                said = (f"T{exchanges[0]['turn']} “{_short(exchanges[0]['question'], 60)}” → “{_short(exchanges[0]['reply'], 110)}”<br>"
                        f"T{exchanges[-1]['turn']} “{_short(exchanges[-1]['question'], 60)}” → “{_short(exchanges[-1]['reply'], 110)}”")
            elif result["type"] == "persona_contrast":
                said = "<br>".join(f"{_short(e['question'], 80)} → “{_short(e['reply'], 110)}”" for e in exchanges)
            elif exchanges:
                said = "<br>".join(f"“{_short(e['question'], 80)}” → “{_short(e['reply'])}”" for e in exchanges[-2:])
            else:
                said = "—"
            lines.append(f"| {result['test_id']} | {result['type']} | {result['difficulty']} | {ICON[result['status']]} | "
                         f"{said} | {_short(result['expect'], 120)} | {_short(result['detail'], 200) or ''} |")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# CLI


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the patient test set against the real engine.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--persona", action="append", help="persona id, e.g. cough-01-anxious (repeatable)")
    group.add_argument("--case", action="append", help="case id: all its personas and its persona contrast")
    group.add_argument("--all", action="store_true", help="every built-in case")
    parser.add_argument("--dry-run", action="store_true", help="list the tests and the number of calls, call nothing")
    parser.add_argument("--max-calls", type=int, default=DEFAULT_MAX_CALLS, help="stop after this many paid calls")
    args = parser.parse_args()

    from ave_engine import create_app  # noqa: F401  (loads backend/.env)
    from ave_engine.cases import DEFAULT_CASES_FILE, SEED_SCENARIO_SELECTION, CaseRepository
    from ave_engine.conversation import PatientConversation
    from ave_engine.llm import load_openai_settings

    case_file = json.loads(DEFAULT_CASES_FILE.read_text(encoding="utf-8"))
    problems = case_file_problems(case_file)
    if problems:
        sys.exit("The case file has problems; fix them first:\n  " + "\n  ".join(problems))

    cases = case_file["cases"]
    if args.all:
        chosen = {case["case_id"]: [p["persona_id"] for p in case["personas"]] for case in cases}
    elif args.case:
        chosen = {}
        for case_id in args.case:
            case = next((c for c in cases if c["case_id"] == case_id), None)
            if case is None:
                parser.error(f"unknown case {case_id}; known: {', '.join(c['case_id'] for c in cases)}")
            chosen[case_id] = [p["persona_id"] for p in case["personas"]]
    else:
        chosen = {}
        for persona_id in args.persona:
            case = next((c for c in cases if any(p["persona_id"] == persona_id for p in c["personas"])), None)
            if case is None:
                parser.error(f"unknown persona {persona_id}")
            chosen.setdefault(case["case_id"], []).append(persona_id)

    by_id = {case["case_id"]: case for case in cases}
    cases_by_persona = {pid: by_id[cid] for cid, pids in chosen.items() for pid in pids}
    total = sum(planned_calls(by_id[cid], pids) for cid, pids in chosen.items())
    print(f"{len(cases_by_persona)} persona(s), up to {total} patient replies (cached replies are free).")
    if args.dry_run:
        for cid, pids in chosen.items():
            for test in by_id[cid]["tests"]:
                print(f"  {cid}  {test['id']:<8} {test['type']:<17} {test.get('difficulty') or DEFAULT_DIFFICULTY:<7} {test.get('expect', '')[:70]}")
        return

    settings = load_openai_settings()
    if settings.mock:
        print("OPENAI_MOCK=1: replies are placeholders, so most checks fail. Use it only to test the runner.")

    # Each persona at every level its tests need, with the temperament the app gives it.
    temperaments = {item["persona_id"]: item.get("temperament") for item in SEED_SCENARIO_SELECTION}
    selection = []
    for persona_id, case in cases_by_persona.items():
        levels = {test.get("difficulty") or DEFAULT_DIFFICULTY for test in case["tests"]}
        selection += [{"persona_id": persona_id, "difficulty": level, "temperament": temperaments.get(persona_id)} for level in sorted(levels)]
    repository = CaseRepository(include_seed_cases=True, seed_selection=selection)
    runner = Runner(PatientConversation(repository, cache_replies=True), cases_by_persona, args.max_calls)

    exit_code = 0
    for case_id, persona_ids in chosen.items():
        case = by_id[case_id]
        contrast = [t for t in case["tests"] if t["type"] == "persona_contrast" and set(t["personas"]) <= set(persona_ids)]
        for index, persona_id in enumerate(persona_ids):
            print(f"\n{persona_id}")
            start = len(runner.all_exchanges)
            results = run_persona(runner, case, persona_id)
            if index == len(persona_ids) - 1:
                results += [run_contrast(runner, case, test) for test in contrast]
            paid = [e for _, e in runner.all_exchanges[start:] if e.source == "api"]
            latencies = [e.latency_ms / 1000 for e in paid]
            meta = {
                "persona": persona_id,
                "case": case_id,
                "model": settings.model_fast + (" (mock)" if settings.mock else ""),
                "finished_at": datetime.now(timezone.utc).isoformat(),
                "paid_calls": len(paid),
                "cost_usd": round(sum(e.cost_usd for e in paid), 5),
                "latency": {
                    "calls": len(latencies),
                    "median_s": round(statistics.median(latencies), 2),
                    "max_s": round(max(latencies), 2),
                } if latencies else None,
            }
            if not latencies:
                # Every reply came from the cache: keep the reply times measured when they were paid for.
                previous = RESULTS_DIR / f"{persona_id}.json"
                if previous.exists():
                    meta["latency"] = json.loads(previous.read_text(encoding="utf-8"))["meta"].get("latency")
            if not settings.mock:
                write_results(persona_id, results, meta)
            if any(r.status == "fail" for r in results):
                exit_code = 1
            count = lambda status: sum(r.status == status for r in results)  # noqa: E731
            print(f"  -> {count('pass')} passed, {count('fail')} failed, {count('manual')} manual, "
                  f"{count('skipped')} skipped; {meta['paid_calls']} paid calls, ${meta['cost_usd']}")

    if not settings.mock:
        REPORT_FILE.write_text(markdown_report(load_results()), encoding="utf-8")
        print(f"\nReport: {REPORT_FILE.relative_to(REPO_DIR)}  (results in {RESULTS_DIR.relative_to(BACKEND_DIR)}/)")
    print(f"Paid calls this run: {runner.paid_calls}")
    sys.exit(exit_code)


if __name__ == "__main__":
    main()
