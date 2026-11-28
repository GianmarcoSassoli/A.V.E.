"""Patient engine v2 tests. No external API calls."""

import os
from pathlib import Path
import tempfile
import unittest

_TMP = tempfile.mkdtemp(prefix="ave-conversation-test-")
os.environ["OPENAI_MOCK"] = "1"
os.environ["AVE_INCLUDE_SEED_CASES"] = "1"
os.environ["OPENAI_USAGE_LOG"] = str(Path(_TMP) / "usage.jsonl")
os.environ["OPENAI_CACHE_DIR"] = str(Path(_TMP) / "cache")

from ave_engine.cases import CaseRepository  # noqa: E402
from ave_engine.conversation import PatientConversation, sanitize_medical_language  # noqa: E402
from ave_engine.interview_state import InterviewStateStore  # noqa: E402
from ave_engine.pipeline.schema import Fact  # noqa: E402


class CompatibilityTest(unittest.TestCase):
    def test_version_one_fact_gets_dialogue_defaults(self):
        fact = Fact.model_validate({
            "id": "F1",
            "category": "present_illness",
            "fact": "Exertional dyspnoea",
            "surface_answer": "I get a bit puffed out.",
            "reveal_when": "Asked about breathing on stairs",
            "source": "record",
        })
        self.assertEqual(fact.partial_answer, "")
        self.assertEqual(fact.full_answer, "")
        self.assertEqual(fact.sensitivity, "medium")

    def test_medical_terms_are_replaced_locally(self):
        reply = "My hypertension causes dyspnoea and productive cough."
        clean = sanitize_medical_language(reply, ["hypertension"])
        self.assertEqual(clean, "My high blood pressure causes shortness of breath and cough that brings up phlegm.")
        self.assertNotIn("hypertension", clean.lower())
        self.assertNotIn("dyspnoea", clean.lower())

    def test_unknown_case_jargon_is_removed(self):
        clean = sanitize_medical_language("They mentioned bronchoscopy yesterday.", ["bronchoscopy"])
        self.assertNotIn("bronchoscopy", clean.lower())
        self.assertIn("that health problem", clean.lower())


class InterviewStateTest(unittest.TestCase):
    def setUp(self):
        self.store = InterviewStateStore()

    def test_disclosures_only_move_forward(self):
        state = self.store.get_or_create(None, "case-1", "hard")
        self.store.apply(state.id, {"F1"}, [("F1", "partial")], "uneasy")
        self.store.apply(state.id, {"F1"}, [("F1", "hint")], "calmer")
        same = self.store.get_or_create(state.id, "case-1", "hard")
        self.assertEqual(same.disclosures, {"F1": "partial"})
        self.assertEqual(same.emotion, "calmer")

    def test_unknown_facts_are_ignored(self):
        state = self.store.get_or_create(None, "case-1", "medium")
        self.store.apply(state.id, {"F1"}, [("F99", "full")], "")
        self.assertEqual(state.disclosures, {})

    def test_session_cannot_cross_cases(self):
        first = self.store.get_or_create(None, "case-1", "easy")
        second = self.store.get_or_create(first.id, "case-2", "easy")
        self.assertNotEqual(first.id, second.id)


class StructuredReplyTest(unittest.TestCase):
    def test_mock_reply_reuses_session(self):
        engine = PatientConversation(CaseRepository())
        scenario = CaseRepository().list_scenarios()[0]["id"]
        first = engine.reply(scenario, [], "What brings you in?")
        second = engine.reply(scenario, [], "Can you tell me more?", first.session_id)
        self.assertEqual(first.session_id, second.session_id)
        self.assertEqual(first.text, "[mock reply]")


if __name__ == "__main__":
    unittest.main()
