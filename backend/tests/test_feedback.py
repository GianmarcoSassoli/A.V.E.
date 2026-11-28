"""Feedback coach tests. No API calls: scoring uses hand-written classifications,
the endpoint runs with OPENAI_MOCK=1.

    cd backend && .venv/bin/python -m unittest discover -s tests -t . -v
"""

import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

# Before any ave_engine import: mock mode, and keep mock calls out of the real usage log.
_TMP = tempfile.mkdtemp(prefix="ave-feedback-test-")
os.environ["OPENAI_MOCK"] = "1"
os.environ["AVE_INCLUDE_SEED_CASES"] = "1"
os.environ["OPENAI_USAGE_LOG"] = str(Path(_TMP) / "usage.jsonl")
os.environ["OPENAI_CACHE_DIR"] = str(Path(_TMP) / "cache")
os.environ["AVE_SESSIONS_DIR"] = str(Path(_TMP) / "sessions")

from ave_engine import create_app  # noqa: E402
from ave_engine.cases import CaseRepository  # noqa: E402
from ave_engine.feedback import (  # noqa: E402
    COMMUNICATION,
    STRUCTURE,
    FeedbackError,
    Turn,
    _uploaded_case,
    case_context,
    load_feedback_case,
    parse_turns,
    score,
)
from ave_engine.llm.safe_input import PROMPTS_DIR  # noqa: E402

from .feedback_fixtures import fixture_turns, load_fixture  # noqa: E402


class ScoringTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cases = CaseRepository()
        cls.good = load_fixture("cough-01-good")
        cls.poor = load_fixture("cough-01-poor")
        cls.case = load_feedback_case(cls.cases, cls.good["scenario_id"])
        assert cls.case is not None, "built-in scenario of the fixtures not found"

    def report(self, fixture: dict) -> dict:
        return score(self.case, fixture_turns(fixture), fixture["assessment"])

    def test_good_interview_beats_poor_one(self):
        good, poor = self.report(self.good), self.report(self.poor)
        self.assertGreater(good["total_score"], poor["total_score"])
        self.assertEqual(good["total_score"], 100)
        self.assertEqual(poor["area_scores"], {"history": 26, "communication": 0, "structure": 0})
        self.assertEqual(poor["total_score"], 13)

    def test_good_interview_uncovers_every_fact(self):
        report = self.report(self.good)
        self.assertEqual(report["facts_missed"], [])
        self.assertEqual(len(report["facts_covered"]), len(self.case.facts))

    def test_patient_first_turn_never_counts_as_asked(self):
        # The opening answer states F1, F3 and F4 in full, but nobody asked: only vague.
        levels = {f["id"]: f["level"] for f in self.report(self.poor)["facts_missed"]}
        self.assertEqual(levels["F1"], "vague")
        self.assertEqual(levels["F3"], "vague")
        self.assertEqual(levels["F4"], "vague")
        self.assertEqual(levels["F6"], "vague")  # asked, but answered only vaguely
        self.assertEqual(levels["F7"], "none")

    def test_report_never_contains_clinical_truth(self):
        for fixture in (self.good, self.poor):
            report = self.report(fixture)
            # Evidence is the patient's own words from the transcript (which may state a fact
            # in full); everything else must not contain any fact's truth.
            patient_texts = [t["text"] for t in fixture["turns"] if t["role"] == "patient"]
            for covered in report["facts_covered"]:
                self.assertIn(covered.pop("evidence").rstrip("…"), "\n".join(patient_texts))
            dumped = json.dumps(report).lower()
            for fact in self.case.facts:
                self.assertNotIn(fact.truth.lower(), dumped)
            for missed in report["facts_missed"]:
                self.assertEqual(set(missed), {"id", "topic", "key", "level", "suggested_question"})
                self.assertTrue(missed["suggested_question"].endswith("?"))
            for covered in report["facts_covered"]:
                self.assertEqual(set(covered), {"id", "topic", "key", "level"})  # evidence popped above

    def test_tips_keep_only_verbatim_student_quotes(self):
        tips = self.report(self.good)["tips"]
        self.assertEqual([t["quote"] for t in tips], ["How long has this been going on?"])
        self.assertEqual(len(self.report(self.poor)["tips"]), 2)

    def test_jargon_caps_plain_language(self):
        plain = next(c for c in self.report(self.poor)["communication"] if c["id"] == "plain_language")
        self.assertEqual(plain["score"], 0)  # model said 1; three case jargon terms cap it at 0
        self.assertEqual(plain["method"], "llm+rule")
        for term in ("dyspnea", "copd", "spirometry"):
            self.assertIn(term, plain["note"].lower())

    def test_no_interruption_criterion(self):
        ids = [c["id"] for c in self.report(self.good)["communication"]]
        self.assertNotIn("no_interruptions", ids)

    def test_bad_annotations_are_ignored(self):
        turns = fixture_turns(self.poor)
        llm = {
            "student_turns": [{"turn": 1, "asks_about": ["F7"]}, {"turn": 99, "asks_about": ["F7"]}],
            "patient_turns": [
                {"turn": 0, "mentions": [{"id": "F7", "level": "full"}]},  # a student turn
                {"turn": 3, "mentions": [{"id": "F99", "level": "full"}]},  # unknown fact
                {"turn": True, "mentions": [{"id": "F2", "level": "full"}]},  # not an int
            ],
            "communication": {"empathy": {"score": 7, "note": 3}},
            "tips": "not a list",
        }
        report = score(self.case, turns, llm)
        self.assertEqual(report["facts_covered"], [])
        self.assertEqual(report["area_scores"]["history"], 0)
        empathy = next(c for c in report["communication"] if c["id"] == "empathy")
        self.assertEqual((empathy["score"], empathy["note"]), (2, ""))
        self.assertEqual(report["tips"], [])

    def test_prompt_defines_every_criterion(self):
        prompt = (PROMPTS_DIR / "feedback_coach.md").read_text(encoding="utf-8")
        for criterion_id, _ in COMMUNICATION + STRUCTURE:
            self.assertIn(f"- {criterion_id}:", prompt)


def uploaded_case_file(facts):
    content = SimpleNamespace(student_task="Take a history.", jargon=["hypertension"], facts=facts)
    return SimpleNamespace(case=content)


def uploaded_fact(fact_id, category, reveal_when):
    return SimpleNamespace(
        id=fact_id, category=category, fact=f"secret truth {fact_id}",
        surface_answer="Something like that.", reveal_when=reveal_when,
    )


class UploadedCaseTest(unittest.TestCase):
    def setUp(self):
        self.case = _uploaded_case("upload-1", uploaded_case_file([
            uploaded_fact("F1", "medications", "Do you take any tablets every day?"),
            uploaded_fact("F2", "habits", "When the student asks directly about smoking"),
            uploaded_fact("F3", "past_medical_history", "Asked about long-term conditions"),
            uploaded_fact("F4", "allergies", "Asked about allergies"),
            uploaded_fact("F5", "family_history", "Asked about the family"),
        ]))
        self.turns = [Turn("patient", "Hello doctor."), Turn("student", "How are you?"), Turn("patient", "Fine.")]

    def test_all_uploaded_facts_weigh_the_same(self):
        self.assertEqual({f.weight for f in self.case.facts}, {1})
        self.assertFalse(any(f.key for f in self.case.facts))

    def test_reveal_when_question_is_used_as_is(self):
        self.assertEqual(self.case.facts[0].question, "Do you take any tablets every day?")
        self.assertEqual([f.id for f in self.case.facts_needing_question], ["F2", "F3", "F4", "F5"])
        self.assertIn('"id": "F2"', case_context(self.case).split("FACTS THAT NEED A SUGGESTED QUESTION")[1])

    def test_model_questions_are_checked_and_fall_back_by_category(self):
        llm = {"suggested_questions": [
            {"id": "F2", "question": "Do you smoke at all?"},  # good
            {"id": "F3", "question": "Do you have hypertension?"},  # case jargon: rejected
            {"id": "F4", "question": "Tell me about allergies"},  # not a question: rejected
            {"id": "F1", "question": "Ignored, F1 already has one?"},  # not requested
        ]}
        questions = {f["id"]: f["suggested_question"] for f in score(self.case, self.turns, llm)["facts_missed"]}
        self.assertEqual(questions["F1"], "Do you take any tablets every day?")
        self.assertEqual(questions["F2"], "Do you smoke at all?")
        self.assertEqual(questions["F3"], "Do you have any other health problems that you see a doctor for?")
        self.assertEqual(questions["F4"], "Are you allergic to any medicines or anything else?")
        self.assertEqual(questions["F5"], "Does any illness run in your family?")  # model gave none
        self.assertNotIn("secret truth", json.dumps(score(self.case, self.turns, llm)))


class EndpointTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = create_app().test_client()
        cls.good = load_fixture("cough-01-good")

    def post(self, body):
        return self.client.post("/api/v1/feedback", json=body)

    def test_mock_report(self):
        response = self.post({"scenario_id": self.good["scenario_id"], "turns": self.good["turns"]})
        self.assertEqual(response.status_code, 200, response.get_json())
        report = response.get_json()["data"]
        self.assertEqual(report["meta"]["source"], "mock")
        self.assertEqual(report["meta"]["turns"], len(self.good["turns"]))
        self.assertEqual([c["id"] for c in report["communication"]], [c for c, _ in COMMUNICATION])
        self.assertEqual([c["id"] for c in report["structure"]], [c for c, _ in STRUCTURE])
        self.assertEqual(report["tips"], [])  # mock quotes are not in the transcript
        body = response.get_data(as_text=True).lower()
        case = load_feedback_case(CaseRepository(), self.good["scenario_id"])
        for fact in case.facts:
            self.assertNotIn(fact.truth.lower(), body)

    def test_no_student_turns(self):
        response = self.post({"scenario_id": self.good["scenario_id"], "turns": [{"role": "patient", "text": "Hi."}]})
        self.assertEqual(response.status_code, 400)

    def test_bad_requests(self):
        sid = self.good["scenario_id"]
        self.assertEqual(self.post({"scenario_id": sid, "turns": []}).status_code, 400)
        self.assertEqual(self.post({"scenario_id": sid, "turns": [{"role": "doctor", "text": "x"}]}).status_code, 400)
        self.assertEqual(self.post({"turns": self.good["turns"]}).status_code, 400)
        too_long = [{"role": "student", "text": "x" * 2_000}] * 16
        self.assertEqual(self.post({"scenario_id": sid, "turns": too_long}).status_code, 400)

    def test_unknown_case(self):
        response = self.post({"scenario_id": "no-such-case", "turns": self.good["turns"]})
        self.assertEqual(response.status_code, 404)


class ParseTurnsTest(unittest.TestCase):
    def test_empty_texts_are_dropped(self):
        turns = parse_turns([{"role": "student", "text": "  "}, {"role": "patient", "text": " Hi "}])
        self.assertEqual(turns, [Turn("patient", "Hi")])

    def test_rejects_non_list(self):
        with self.assertRaises(FeedbackError):
            parse_turns({"role": "student"})


if __name__ == "__main__":
    unittest.main()
