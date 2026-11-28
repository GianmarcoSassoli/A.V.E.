"""The only kinds of content the OpenAI client accepts.

AnonymizedText cannot be built from a plain string. There are exactly four
ways to get one:
  1. the local anonymizer (ave_engine/pipeline/local.py) mints it from the
     output of the Presidio step; it is the only importer of ANONYMIZER_MINT;
  2. AnonymizedText.from_model_output(), from a result the OpenAI client
     returned. The model only ever saw anonymized input, so its output is
     anonymized too;
  3. the live interview (ave_engine/conversation.py) mints it with
     CONVERSATION_MINT for the approved case sheet (built-in cases are
     fictional; uploaded ones were built from anonymized text and reviewed by
     a teacher) and the student's questions in a practice session. It is the
     only importer of CONVERSATION_MINT;
  4. the feedback coach (ave_engine/feedback.py) mints it with FEEDBACK_MINT
     for the same approved case facts and the transcript of a finished practice
     interview. It is the only importer of FEEDBACK_MINT.

SystemPrompt can only be loaded from a file in ave_engine/prompts/, so record
text can never end up in a system prompt.

This guards against mistakes; it is not a security boundary.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

ANONYMIZER_MINT = object()
CONVERSATION_MINT = object()
FEEDBACK_MINT = object()
_CLIENT_STAMP = object()
PROMPTS_DIR = Path(__file__).resolve().parent.parent / "prompts"


class AnonymizedText:
    __slots__ = ("_text",)

    def __init__(self, *_args, **_kwargs):
        raise TypeError("Use AnonymizedText.mint() (local anonymizer) or AnonymizedText.from_model_output().")

    @classmethod
    def _create(cls, text: str) -> "AnonymizedText":
        instance = object.__new__(cls)
        instance._text = text
        return instance

    @classmethod
    def mint(cls, token: object, text: str) -> "AnonymizedText":
        if token is not ANONYMIZER_MINT and token is not CONVERSATION_MINT and token is not FEEDBACK_MINT:
            raise PermissionError(
                "AnonymizedText can only be minted by the local anonymizer, the interview or the feedback coach."
            )
        return cls._create(text)

    @classmethod
    def from_model_output(cls, output: "ChatResult", derived: str | None = None) -> "AnonymizedText":
        """`derived` may re-serialise the output (e.g. parsed and re-formatted JSON);
        the real result object must still be passed as proof of provenance."""
        if not isinstance(output, ChatResult) or output._stamp is not _CLIENT_STAMP:
            raise PermissionError("Not a result returned by the OpenAI client.")
        return cls._create(output.text if derived is None else derived)

    @property
    def text(self) -> str:
        return self._text


@dataclass(frozen=True)
class SystemPrompt:
    name: str
    text: str

    @classmethod
    def load(cls, name: str) -> "SystemPrompt":
        path = (PROMPTS_DIR / f"{name}.md").resolve()
        if path.parent != PROMPTS_DIR.resolve() or not path.is_file():
            raise FileNotFoundError(f"No system prompt named {name!r} in {PROMPTS_DIR}.")
        return cls(name=name, text=path.read_text(encoding="utf-8").strip())


@dataclass(frozen=True)
class ChatResult:
    text: str
    model: str
    source: str  # "api" | "cache" | "mock"
    input_tokens: int
    cached_input_tokens: int
    output_tokens: int
    cost_usd: float
    latency_ms: int
    attempts: int
    _stamp: object = field(default=None, repr=False, compare=False)


def stamp_result(**values) -> ChatResult:
    """Only ave_engine/llm/client.py may call this."""
    return ChatResult(**values, _stamp=_CLIENT_STAMP)
