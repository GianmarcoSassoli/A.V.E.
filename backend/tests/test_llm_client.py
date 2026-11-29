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


if __name__ == "__main__":
    unittest.main()
