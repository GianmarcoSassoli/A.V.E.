"""OpenAI client edge cases, with a fake SDK client. No API calls."""

import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

_TMP = tempfile.mkdtemp(prefix="ave-client-test-")
os.environ["OPENAI_MOCK"] = "1"
os.environ["OPENAI_USAGE_LOG"] = str(Path(_TMP) / "usage.jsonl")
os.environ["OPENAI_CACHE_DIR"] = str(Path(_TMP) / "cache")

from ave_engine.llm import ChatMessage, ChatRequest, OpenAICallError, SystemPrompt, chat  # noqa: E402
from ave_engine.llm.safe_input import CONVERSATION_MINT, AnonymizedText  # noqa: E402

REAL = {"OPENAI_MOCK": "0", "OPENAI_API_KEY": "sk-test"}


def completion(content, refusal=None):
    message = SimpleNamespace(content=content, refusal=refusal)
    usage = SimpleNamespace(prompt_tokens=10, completion_tokens=5, prompt_tokens_details=None)
    return SimpleNamespace(model="gpt-6-luna", choices=[SimpleNamespace(message=message, finish_reason="stop")], usage=usage)


def request(text="Hello", **extra):
    return ChatRequest(
        purpose="test", model="gpt-6-luna", system=SystemPrompt.load("patient_conversation"),
        messages=[ChatMessage(role="user", content=AnonymizedText.mint(CONVERSATION_MINT, text))],
        json_schema={"name": "x", "schema": {"type": "object"}}, **extra,
    )


class RefusalTest(unittest.TestCase):
    def run_with(self, answer, **extra):
        sdk = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **_: answer)))
        with patch.dict(os.environ, REAL), patch("ave_engine.llm.client._get_client", return_value=sdk):
            return chat(request(**extra))

    def test_json_answer_sent_as_refusal_is_used(self):
        body = json.dumps({"reply": "Mostly on the stairs."})
        self.assertEqual(self.run_with(completion(None, refusal=body)).text, body)

    def test_real_refusal_still_fails(self):
        with self.assertRaises(OpenAICallError):
            self.run_with(completion(None, refusal="I can't help with that."))

    def test_empty_structured_answer_is_an_error_and_not_cached(self):
        with self.assertRaises(OpenAICallError):
            self.run_with(completion(""), text="Empty", temperature=0.45, cache=True)
        self.assertEqual(self.run_with(completion('{"ok": true}'), text="Empty", temperature=0.45, cache=True).source, "api")

    def test_cache_flag_stores_non_zero_temperature_answers(self):
        first = self.run_with(completion('{"a": 1}'), temperature=0.45, cache=True)
        second = self.run_with(completion('{"a": 2}'), temperature=0.45, cache=True)
        self.assertEqual((first.source, second.source, second.text), ("api", "cache", '{"a": 1}'))
        live = self.run_with(completion('{"a": 3}'), temperature=0.45)
        self.assertEqual((live.source, live.text), ("api", '{"a": 3}'))


class PromptCacheTest(unittest.TestCase):
    def messages(self, breakpoints="1", **extra):
        from ave_engine.llm.client import _build_params
        from ave_engine.llm.config import load_openai_settings

        mint = lambda text: AnonymizedText.mint(CONVERSATION_MINT, text)  # noqa: E731
        turns = [ChatMessage(role=role, content=mint(text)) for role, text in
                 (("user", "Hello"), ("assistant", "Hi, doctor."), ("user", "What brings you in?"))]
        live = ChatRequest(
            purpose="test", model="gpt-6-luna", system=SystemPrompt.load("patient_conversation"),
            messages=turns, context=mint("CASE SHEET"), late_context=mint("SESSION STATE"), **extra,
        )
        with patch.dict(os.environ, {"OPENAI_CACHE_BREAKPOINTS": breakpoints}):
            return _build_params(live, load_openai_settings())["messages"]

    @staticmethod
    def marked(message):
        return isinstance(message["content"], list) and "prompt_cache_breakpoint" in message["content"][0]

    def test_breakpoints_after_the_case_sheet_and_the_earlier_turns(self):
        sent = self.messages(cache_prefix=True)
        texts = [m["content"][0]["text"] if isinstance(m["content"], list) else m["content"] for m in sent]
        self.assertEqual(texts[1:], ["CASE SHEET", "Hello", "Hi, doctor.", "SESSION STATE", "What brings you in?"])
        self.assertEqual([self.marked(m) for m in sent], [False, True, False, True, False, False])

    def test_no_breakpoints_unless_asked_or_when_turned_off(self):
        self.assertFalse(any(self.marked(m) for m in self.messages()))
        self.assertFalse(any(self.marked(m) for m in self.messages(breakpoints="0", cache_prefix=True)))


if __name__ == "__main__":
    unittest.main()
