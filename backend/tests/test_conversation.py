"""Patient engine v2 tests. No external API calls."""

import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

_TMP = tempfile.mkdtemp(prefix="ave-conversation-test-")
os.environ["OPENAI_MOCK"] = "1"
os.environ["AVE_INCLUDE_SEED_CASES"] = "1"
os.environ["OPENAI_USAGE_LOG"] = str(Path(_TMP) / "usage.jsonl")
os.environ["OPENAI_CACHE_DIR"] = str(Path(_TMP) / "cache")

from ave_engine.cases import CaseRepository  # noqa: E402
from ave_engine.conversation import PatientConversation, sanitize_medical_language  # noqa: E402
from ave_engine.interview_state import InterviewStateStore  # noqa: E402
from ave_engine.llm import OpenAICallError  # noqa: E402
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


class CaseSheetTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = PatientConversation(CaseRepository())

    def test_bad_news_sheet_has_reactions_but_not_the_results(self):
        sheet = self.engine.case_sheet("news-01-helen-hard")
        self.assertIn("breaking_bad_news", sheet)
        self.assertIn("after_blunt_news", sheet)
        for result in ("The biopsy shows bowel cancer", "no distant spread", "within two weeks"):
            self.assertNotIn(result, sheet)

    def test_history_sheet_has_no_bad_news_block(self):
        self.assertNotIn("breaking_bad_news", self.engine.case_sheet("cough-01-anxious-easy"))

    def test_built_in_temperament_reaches_the_sheet(self):
        self.assertIn("Dismissive / joking", self.engine.case_sheet("chest-02-dry-medium"))
        self.assertIn("Anxious", self.engine.case_sheet("chest-02-anxious-medium"))
        self.assertEqual(self.engine.max_intensity("chest-02-dry-medium"), 0.6)
        self.assertIsNone(self.engine.max_intensity("cough-01-anxious-easy"))

    def test_case_difficulty_design_is_applied(self):
        def facts(sheet):
            return {f["id"]: f for f in json.loads(sheet.split("\n", 1)[1])["dialogue_facts"]}

        hard = self.engine.case_sheet("news-01-helen-hard")
        guarded = facts(hard)
        self.assertEqual(guarded["F3"]["sensitivity"], "high")  # in hard_guarded
        self.assertEqual(guarded["F3"]["partial_answer"], "Oh, you know. You try not to think about it.")
        self.assertEqual(guarded["F6"]["sensitivity"], "low")
        self.assertIn("when_upset", hard)
        self.assertNotIn("tell_early", hard)
        easy = self.engine.case_sheet("cough-01-anxious-easy")
        self.assertIn('"tell_early"', easy)
        self.assertNotIn("when_upset", easy)
        self.assertNotIn("Everyone's on at me", easy)  # deflections only at hard

    def test_easy_broad_questions_get_the_full_answer(self):
        facts = {f["id"]: f for f in json.loads(self.engine.case_sheet("cough-01-anxious-easy").split("\n", 1)[1])["dialogue_facts"]}
        self.assertEqual(facts["F7"]["partial_answer"], facts["F7"]["full_answer"])

    def test_disclosure_is_decided_before_the_reply(self):
        from ave_engine.conversation import PatientTurnOutput

        self.assertEqual(list(PatientTurnOutput.model_fields)[:2], ["disclosures", "reply"])

    def test_session_id_is_not_in_the_prompt(self):
        # A random id in the prompt would make every replayed test conversation a cache miss.
        state = InterviewStateStore().get_or_create(None, "case-1", "medium")
        self.assertNotIn(state.id, str(state.public_context()))


class ReplyCacheTest(unittest.TestCase):
    def reply_with(self, engine):
        requests = []

        def fake_chat(request):
            requests.append(request)
            return SimpleNamespace(
                text=json.dumps({"reply": "Hello.", "disclosures": [], "emotion": "neutral", "intensity": 0}),
                model="m", source="api", latency_ms=1, cost_usd=0.0,
            )

        with patch("ave_engine.conversation.chat", fake_chat):
            engine.reply("cough-01-anxious-easy", [], "Hello")
        return requests[0]

    def test_live_replies_are_never_cached(self):
        self.assertFalse(self.reply_with(PatientConversation(CaseRepository())).cache)

    def test_test_set_replies_are_cached(self):
        self.assertTrue(self.reply_with(PatientConversation(CaseRepository(), cache_replies=True)).cache)

    def test_a_word_for_word_repeat_is_asked_again_with_a_note(self):
        from ave_engine.conversation import Turn

        said = "I don't really want to talk about the weak stuff. It scares me."
        requests = []

        def fake_chat(request):
            requests.append(request)
            reply = said if len(requests) == 1 else "Please, can we talk about something else?"
            return SimpleNamespace(text=json.dumps({"disclosures": [], "reply": reply, "emotion": "scared", "intensity": 0.6}),
                                   model="m", source="api", latency_ms=1, cost_usd=0.0)

        with patch("ave_engine.conversation.chat", fake_chat):
            reply = PatientConversation(CaseRepository()).reply(
                "cough-01-anxious-easy", [Turn("user", "Any weakness?"), Turn("assistant", said)], "How long?")
        self.assertEqual(reply.text, "Please, can we talk about something else?")
        self.assertNotIn("NOTE FOR THIS TURN", requests[0].late_context.text)
        self.assertIn("NOTE FOR THIS TURN", requests[1].late_context.text)
        # The note goes in the late context: the case sheet stays the same cached prefix.
        self.assertEqual(requests[0].context.text, requests[1].context.text)

    def test_session_state_comes_after_the_cached_prefix(self):
        request = self.reply_with(PatientConversation(CaseRepository()))
        self.assertTrue(request.cache_prefix)
        self.assertNotIn("session_state", request.context.text)
        self.assertIn('"session_state"', request.late_context.text)

    def test_the_last_emotion_and_intensity_go_back_to_the_model(self):
        requests = []

        def fake_chat(request):
            requests.append(request)
            return SimpleNamespace(text=json.dumps({"disclosures": [], "reply": "I'm frightened.", "emotion": "scared", "intensity": 0.7}),
                                   model="m", source="api", latency_ms=1, cost_usd=0.0)

        engine = PatientConversation(CaseRepository())
        with patch("ave_engine.conversation.chat", fake_chat):
            first = engine.reply("cough-01-anxious-easy", [], "Hello")
            engine.reply("cough-01-anxious-easy", [], "Is it bad?", session_id=first.session_id)
        state = json.loads(requests[1].late_context.text.split("\n", 1)[1])["session_state"]
        self.assertEqual(state["current_emotion"]["label"], "scared")
        self.assertEqual(state["current_emotion"]["intensity"], first.intensity)

    def test_a_bad_answer_is_asked_again(self):
        answers = [OpenAICallError("The model returned an empty answer."), "not json", "{}", '{"reply": "Hi."}']

        def fake_chat(request):
            answer = answers.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return SimpleNamespace(text=answer, model="m", source="api", latency_ms=1, cost_usd=0.0)

        engine = PatientConversation(CaseRepository())
        with patch("ave_engine.conversation.chat", fake_chat), self.assertRaises(OpenAICallError):
            engine.reply("cough-01-anxious-easy", [], "Hello")  # three bad answers in a row: an error
        self.assertEqual(len(answers), 1)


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
