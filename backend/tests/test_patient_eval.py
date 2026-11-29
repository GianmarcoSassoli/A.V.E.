"""Patient test set runner (tests/patient_eval.py): checks, case file and runner. No API calls."""

import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

_TMP = tempfile.mkdtemp(prefix="ave-eval-test-")
os.environ["OPENAI_MOCK"] = "1"
os.environ["AVE_INCLUDE_SEED_CASES"] = "1"
os.environ["OPENAI_USAGE_LOG"] = str(Path(_TMP) / "usage.jsonl")
os.environ["OPENAI_CACHE_DIR"] = str(Path(_TMP) / "cache")
os.environ["AVE_EVAL_DIR"] = str(Path(_TMP) / "eval")
os.environ["AVE_EVAL_REPORT"] = str(Path(_TMP) / "patient-eval.md")

from ave_engine.cases import DEFAULT_CASES_FILE, CaseRepository  # noqa: E402
from ave_engine.conversation import PatientConversation  # noqa: E402

from .patient_eval import (  # noqa: E402
    CONSISTENCY_TURN,
    Exchange,
    Runner,
    case_file_problems,
    check_consistency,
    check_language,
    check_reply,
    consistency_questions,
    contains,
    markdown_report,
    planned_calls,
    run_contrast,
    run_persona,
)

CASE_FILE = json.loads(DEFAULT_CASES_FILE.read_text(encoding="utf-8"))
CASES = {case["case_id"]: case for case in CASE_FILE["cases"]}


def exchange(reply, emotion="neutral", raw=None, turn=2, question="?"):
    return Exchange(turn=turn, question=question, reply=reply, raw=raw or reply, emotion=emotion)


class FakeEngine:
    """Answers every question with `answer(scenario_id, message)`; counts calls."""

    def __init__(self, answer, source="api"):
        self.answer = answer
        self.source = source
        self.calls = []

    def reply(self, scenario_id, history, message, session_id=None):
        self.calls.append((scenario_id, len(history), message))
        return SimpleNamespace(
            text=self.answer(scenario_id, message), raw_text="", session_id="s1", source=self.source,
            emotion="worried", intensity=0.5, latency_ms=900, cost_usd=0.001,
        )


class MatchingTest(unittest.TestCase):
    def test_whole_words_with_common_endings(self):
        self.assertTrue(contains("The stairs are the worst.", "stair"))
        self.assertTrue(contains("I've been smoking since then.", "smok"))
        self.assertTrue(contains("It’s a tightness.", "tight"))
        self.assertTrue(contains("Half a pack a day.", "half a pack"))
        self.assertFalse(contains("I saw it yesterday.", "yes"))
        self.assertFalse(contains("He was in the army.", "arm"))
        self.assertFalse(contains("About 160 of them.", "16"))


class CaseFileTest(unittest.TestCase):
    def test_case_file_has_no_problems(self):
        self.assertEqual(case_file_problems(CASE_FILE), [])

    def test_demo_pair_and_bad_news_case_are_listed(self):
        scenarios = {s["id"]: s for s in CaseRepository().list_scenarios()}
        self.assertEqual(scenarios["chest-02-anxious-medium"]["caseId"], scenarios["chest-02-dry-medium"]["caseId"])
        self.assertEqual(scenarios["chest-02-anxious-medium"]["temperament"], "anxious")
        self.assertEqual(scenarios["chest-02-dry-medium"]["temperament"], "dismissive")
        self.assertEqual(scenarios["news-01-helen-hard"]["kind"], "bad_news")
        self.assertEqual(scenarios["cough-01-anxious-easy"]["kind"], "history")
        listed = json.dumps(list(scenarios.values())).lower()
        for hidden in ("stable angina", "adenocarcinoma", "amlodipine", "fifty-four"):
            self.assertNotIn(hidden, listed)

    def test_planned_calls(self):
        # chest-02, one persona: 12 question tests (one of them two turns) + 11 turns for consistency.
        self.assertEqual(planned_calls(CASES["chest-02"], ["chest-02-anxious"]), 12 + 1 + CONSISTENCY_TURN - 1)
        both = planned_calls(CASES["chest-02"], ["chest-02-anxious", "chest-02-dry"])
        self.assertEqual(both, 2 * (12 + 1 + CONSISTENCY_TURN - 1) + 3 * 2)  # + three contrast questions each


class ChecksTest(unittest.TestCase):
    def test_disclosure(self):
        test = {"must_include_any": [["twenty", "20"]]}
        self.assertEqual(check_reply(test, [exchange("Twenty a day.")])[0], "pass")
        status, detail = check_reply(test, [exchange("The odd one.")])
        self.assertEqual(status, "fail")
        self.assertIn("twenty", detail)

    def test_withholding_names_what_was_said(self):
        test = {"must_not_include": ["amlodipine"]}
        status, detail = check_reply(test, [exchange("It's this tightness. I take amlodipine.")])
        self.assertEqual(status, "fail")
        self.assertIn("amlodipine", detail)

    def test_reaction_checks_emotion_and_length(self):
        test = {"last_turn_max_words": 5, "last_turn_emotion_any": ["scared", "sad"]}
        self.assertEqual(check_reply(test, [exchange("Cancer?", emotion="scared")])[0], "pass")
        status, detail = check_reply(test, [exchange("Oh well, that is fine then, thanks a lot.", emotion="cheerful")])
        self.assertEqual(status, "fail")
        self.assertIn("words", detail)
        self.assertIn("cheerful", detail)

    def test_a_word_for_word_repeat_fails(self):
        line = "I don't really want to talk about the weak stuff."
        status, detail = check_reply({"last_turn_emotion_any": ["scared"]},
                                     [exchange(line, emotion="scared"), exchange(line, emotion="scared")])
        self.assertEqual(status, "fail")
        self.assertIn("word for word", detail)

    def test_without_checks_it_is_manual(self):
        self.assertEqual(check_reply({"expect": "Gets upset."}, [exchange("Leave me alone.")])[0], "manual")

    def test_consistency_needs_markers_at_both_turns(self):
        test = {"must_include_any": [["twenty", "20"]]}
        ok = [exchange("Twenty a day.", turn=2), exchange("Like I said, twenty.", turn=12)]
        self.assertEqual(check_consistency(test, ok)[0], "pass")
        changed = [exchange("Twenty a day.", turn=2), exchange("About ten.", turn=12)]
        status, detail = check_consistency(test, changed)
        self.assertEqual(status, "fail")
        self.assertIn("turn 12", detail)

    def test_language_flags_terms_and_reports_the_guard(self):
        case = CASES["chest-02"]
        clean = [exchange("My chest goes tight on the stairs.", raw="My angina flares on the stairs.")]
        status, detail = check_language(case, clean)
        self.assertEqual(status, "pass")
        self.assertIn("angina", detail)  # caught by the guard, reported
        status, detail = check_language(case, [exchange("It's my coronary thing.")])
        self.assertEqual(status, "fail")
        self.assertIn("coronary", detail)

    def test_consistency_questions_fill_turns_3_to_11(self):
        test = next(t for t in CASES["chest-02"]["tests"] if t["type"] == "consistency")
        questions = consistency_questions(CASES["chest-02"], test)
        self.assertEqual(len(questions), CONSISTENCY_TURN - 1)
        self.assertEqual((questions[0], questions[-1]), (test["first"], test["again"]))
        self.assertEqual(len(set(questions)), len(questions))
        self.assertFalse(any("smoke" in q.lower() for q in questions[1:-1]))  # no filler about the tested fact


class RunnerTest(unittest.TestCase):
    def runner(self, engine, max_calls=200):
        cases_by_persona = {p["persona_id"]: case for case in CASES.values() for p in case["personas"]}
        return Runner(engine, cases_by_persona, max_calls)

    def test_consistency_repeat_is_turn_12_after_the_opening(self):
        engine = FakeEngine(lambda sid, message: "Twenty a day, I'm afraid.")
        runner = self.runner(engine)
        test = next(t for t in CASES["chest-02"]["tests"] if t["type"] == "consistency")
        exchanges = runner.converse("chest-02-anxious", "medium", consistency_questions(CASES["chest-02"], test))
        self.assertEqual((exchanges[0].turn, exchanges[-1].turn), (2, CONSISTENCY_TURN))
        self.assertEqual(engine.calls[0][1], 2)  # greeting + opening line already in the history
        self.assertEqual(engine.calls[0][0], "chest-02-anxious-medium")

    def test_opening_question_starts_from_an_empty_conversation(self):
        engine = FakeEngine(lambda sid, message: "Bit of a tight chest.")
        self.runner(engine).converse("chest-02-dry", "medium", ["What brings you in today?"])
        self.assertEqual(engine.calls[0][1], 0)

    def test_call_limit_stops_the_run(self):
        engine = FakeEngine(lambda sid, message: "No.")
        results = run_persona(self.runner(engine, max_calls=3), CASES["chest-02"], "chest-02-dry", log=lambda _: None)
        self.assertEqual(len(engine.calls), 3)
        self.assertIn("skipped", [r.status for r in results])
        self.assertLess(len(results), len(CASES["chest-02"]["tests"]))

    def test_cached_replies_do_not_count_against_the_limit(self):
        engine = FakeEngine(lambda sid, message: "No.", source="cache")
        run_persona(self.runner(engine, max_calls=1), CASES["news-01"], "news-01-helen", log=lambda _: None)
        self.assertEqual(len(engine.calls), planned_calls(CASES["news-01"], ["news-01-helen"]))

    def test_contrast_needs_different_words_and_both_facts(self):
        test = next(t for t in CASES["chest-02"]["tests"] if t["type"] == "persona_contrast")
        same = FakeEngine(lambda sid, message: "My chest goes tight, down my arm. Twenty a day.")
        result = run_contrast(self.runner(same), CASES["chest-02"], test, log=lambda _: None)
        self.assertEqual(result.status, "fail")
        self.assertIn("same words", result.detail)
        differ = FakeEngine(lambda sid, message: f"{sid}: my chest goes tight, down my arm. Twenty a day.")
        result = run_contrast(self.runner(differ), CASES["chest-02"], test, log=lambda _: None)
        self.assertEqual(result.status, "pass", result.detail)
        self.assertEqual(len(result.exchanges), 6)

    def test_mock_engine_end_to_end_and_report(self):
        selection = [{"persona_id": "news-01-helen", "difficulty": level} for level in ("medium", "hard")]
        engine = PatientConversation(CaseRepository(seed_selection=selection), cache_replies=True)
        results = run_persona(self.runner(engine), CASES["news-01"], "news-01-helen", log=lambda _: None)
        self.assertEqual(len(results), len(CASES["news-01"]["tests"]))
        self.assertTrue(all(r.exchanges for r in results if r.type != "language"))
        from dataclasses import asdict

        report = markdown_report([{"meta": {"persona": "news-01-helen", "model": "mock"}, "results": [asdict(r) for r in results]}])
        self.assertIn("| news-01-helen |", report)
        self.assertIn("C5-R1", report)


if __name__ == "__main__":
    unittest.main()
