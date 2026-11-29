"""The only module in the project that talks to OpenAI.

Every call: accepts only AnonymizedText content and file-based system prompts,
checks the budget, uses the disk cache when temperature is 0 (or the request
asks for it), retries network
and rate-limit errors (max 3 attempts), logs tokens, cost and latency to
backend/logs/openai_usage.jsonl, and returns fake answers when OPENAI_MOCK=1.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import random
import threading
import time
from typing import Any, Iterator, Literal

import openai

from .cache import cache_key, read_cache, write_cache
from .config import OpenAISettings, assert_openai_settings
from .pricing import estimate_cost_usd
from .safe_input import AnonymizedText, ChatResult, SystemPrompt, stamp_result
from .usage_log import append_usage, total_spend_usd

MAX_ATTEMPTS = 3


class BudgetExceededError(Exception):
    def __init__(self, spent_usd: float, limit_usd: float):
        self.spent_usd = spent_usd
        self.limit_usd = limit_usd
        super().__init__(
            f"OpenAI budget reached: ${spent_usd:.4f} spent of the ${limit_usd:g} limit (OPENAI_MAX_SPEND_USD). "
            "New calls are blocked. Raise the limit in backend/.env if this is intended."
        )


class OpenAICallError(Exception):
    def __init__(self, message: str, status: int | None = None):
        self.status = status
        super().__init__(message)


@dataclass(frozen=True)
class ChatMessage:
    role: Literal["user", "assistant"]
    content: AnonymizedText


@dataclass(frozen=True)
class ChatRequest:
    purpose: str  # short label for the usage log, e.g. "case.extract"
    model: str
    system: SystemPrompt
    messages: list[ChatMessage]
    temperature: float | None = None  # 0 makes the call deterministic and cacheable
    # Store and reuse the answer even when temperature > 0. Only for repeatable
    # checks (the patient test set), never for live interviews.
    cache: bool = False
    json_schema: dict[str, Any] | None = None  # {"name": ..., "schema": ...} for structured output
    max_output_tokens: int | None = None
    # Extra system message after `system`, e.g. the case sheet of a live interview.
    context: AnonymizedText | None = None
    # System message placed just before the last message: per-turn data (e.g. the
    # interview's session state) that would break the prompt cache earlier on.
    late_context: AnonymizedText | None = None
    # Mark explicit prompt-cache breakpoints after `context` and after the earlier
    # messages, so the next turn reuses them even though the tail changed.
    cache_prefix: bool = False


# ---------------------------------------------------------------------------
# Helpers

_client_lock = threading.Lock()
_sdk_client: tuple[str, openai.OpenAI] | None = None


def _get_client(settings: OpenAISettings) -> openai.OpenAI:
    global _sdk_client
    key = settings.api_key or ""
    with _client_lock:
        if _sdk_client is None or _sdk_client[0] != key:
            # SDK retries are off: the retry policy lives in _with_retry().
            _sdk_client = (key, openai.OpenAI(api_key=key, max_retries=0, timeout=120))
        return _sdk_client[1]


def _validate(request: ChatRequest) -> None:
    if not isinstance(request.system, SystemPrompt):
        raise TypeError("system must be a SystemPrompt loaded from ave_engine/prompts/.")
    if not request.messages:
        raise ValueError("At least one message is required.")
    if request.context is not None and not isinstance(request.context, AnonymizedText):
        raise TypeError("context must be AnonymizedText.")
    if request.late_context is not None and not isinstance(request.late_context, AnonymizedText):
        raise TypeError("late_context must be AnonymizedText.")
    for message in request.messages:
        if not isinstance(message.content, AnonymizedText):
            raise TypeError(
                "The OpenAI client only accepts AnonymizedText. Run the text through the local anonymizer first."
            )


def _message(role: str, text: str, breakpoint: bool = False) -> dict[str, Any]:
    if not breakpoint:
        return {"role": role, "content": text}
    # The model caches only at breakpoints; an explicit one keeps this prefix
    # reusable when later parts of the prompt change. Lifetime: the 30 min default
    # (the API rejects a per-breakpoint `ttl` here).
    part = {"type": "text", "text": text, "prompt_cache_breakpoint": {"mode": "explicit"}}
    return {"role": role, "content": [part]}


def _build_params(request: ChatRequest, settings: OpenAISettings) -> dict[str, Any]:
    mark = request.cache_prefix and settings.cache_breakpoints
    messages = [_message("system", request.system.text)]
    if request.context is not None:
        messages.append(_message("system", request.context.text, breakpoint=mark))
    *earlier, last = request.messages
    messages += [_message(m.role, m.content.text) for m in earlier]
    if mark and earlier:
        messages[-1] = _message(earlier[-1].role, earlier[-1].content.text, breakpoint=True)
    if request.late_context is not None:
        messages.append(_message("system", request.late_context.text))
    messages.append(_message(last.role, last.content.text))
    params: dict[str, Any] = {"model": request.model, "messages": messages}
    effort = settings.reasoning_effort
    if effort:
        params["reasoning_effort"] = effort
    # Reasoning models only accept temperature when reasoning is off ("none").
    if request.temperature is not None and effort in (None, "none"):
        params["temperature"] = request.temperature
    if request.json_schema:
        params["response_format"] = {
            "type": "json_schema",
            "json_schema": {"name": request.json_schema["name"], "schema": request.json_schema["schema"], "strict": True},
        }
    if request.max_output_tokens:
        params["max_completion_tokens"] = request.max_output_tokens
    return params


def _is_retryable(error: Exception) -> bool:
    if isinstance(error, openai.APIConnectionError):  # includes timeouts
        return True
    if isinstance(error, openai.RateLimitError):
        return getattr(error, "code", None) != "insufficient_quota"
    return False


def _backoff_seconds(attempt: int, error: Exception) -> float:
    response = getattr(error, "response", None)
    headers = getattr(response, "headers", None) or {}
    for header, scale in (("retry-after-ms", 0.001), ("retry-after", 1.0)):
        try:
            value = float(headers.get(header, 0)) * scale
        except (TypeError, ValueError):
            value = 0
        if value > 0:
            return min(value, 20)
    return min(2 ** (attempt - 1), 8) + random.random() * 0.25


def _with_retry(run, attempts: list[int]):
    for attempt in range(1, MAX_ATTEMPTS + 1):
        attempts[0] = attempt
        try:
            return run()
        except Exception as error:  # noqa: BLE001
            if attempt >= MAX_ATTEMPTS or not _is_retryable(error):
                raise
            time.sleep(_backoff_seconds(attempt, error))
    raise AssertionError("unreachable")


def _friendly(error: Exception, attempts: int) -> Exception:
    if isinstance(error, (BudgetExceededError, OpenAICallError)):
        return error
    if isinstance(error, openai.AuthenticationError):
        return OpenAICallError("OpenAI rejected the API key (401). Check OPENAI_API_KEY in backend/.env.", 401)
    if isinstance(error, openai.RateLimitError):
        if getattr(error, "code", None) == "insufficient_quota":
            return OpenAICallError("The OpenAI account has no quota left (insufficient_quota).", 429)
        return OpenAICallError(f"OpenAI rate limit: still limited after {attempts} attempts. Try again in a minute.", 429)
    if isinstance(error, openai.APIConnectionError):
        return OpenAICallError(f"Could not reach OpenAI after {attempts} attempts (network error or timeout).")
    if isinstance(error, openai.APIStatusError):
        return OpenAICallError(f"OpenAI error {error.status_code}: {error.message}", error.status_code)
    return error


def _is_json_object(text: str) -> bool:
    try:
        return isinstance(json.loads(text), dict)
    except (TypeError, ValueError):
        return False


def _assert_budget(settings: OpenAISettings) -> None:
    spent = total_spend_usd(settings.usage_log)
    if spent >= settings.max_spend_usd:
        raise BudgetExceededError(spent, settings.max_spend_usd)


def _log(settings: OpenAISettings, request: ChatRequest, *, stream: bool, model: str | None = None, **entry) -> None:
    base = {
        "purpose": request.purpose, "model": model or request.model, "stream": stream,
        "input_tokens": 0, "cached_input_tokens": 0, "output_tokens": 0, "cost_usd": 0.0, "price_known": True,
        "attempts": 0,
    }
    append_usage(settings.usage_log, {**base, **entry})


def _usage(usage: Any) -> tuple[int, int, int]:
    if usage is None:
        return 0, 0, 0
    details = getattr(usage, "prompt_tokens_details", None)
    cached = getattr(details, "cached_tokens", 0) or 0
    return usage.prompt_tokens or 0, cached, usage.completion_tokens or 0


# ---------------------------------------------------------------------------
# Mock answers


def _mock_from_schema(schema: dict[str, Any], root: dict[str, Any], name: str) -> Any:
    if "$ref" in schema:
        node: Any = root
        for key in schema["$ref"].lstrip("#/").split("/"):
            node = node[key]
        return _mock_from_schema(node, root, name)
    if "enum" in schema:
        return schema["enum"][0]
    if "const" in schema:
        return schema["const"]
    variants = schema.get("anyOf") or schema.get("oneOf")
    if variants:
        chosen = next((v for v in variants if v.get("type") != "null"), variants[0])
        return _mock_from_schema(chosen, root, name)
    kind = schema.get("type")
    if isinstance(kind, list):
        kind = next((t for t in kind if t != "null"), "null")
    if kind == "object":
        return {key: _mock_from_schema(value, root, key) for key, value in schema.get("properties", {}).items()}
    if kind == "array":
        return [_mock_from_schema(schema.get("items", {}), root, name)]
    if kind in ("number", "integer"):
        return 0
    if kind == "boolean":
        return False
    if kind == "null":
        return None
    return f"[mock {name.replace('_', ' ')}]"


def _mock_text(request: ChatRequest) -> str:
    if request.json_schema:
        schema = request.json_schema["schema"]
        return json.dumps(_mock_from_schema(schema, schema, request.json_schema["name"]))
    return "This is a mock answer (OPENAI_MOCK=1). No API call was made."


def _zero_result(text: str, model: str, source: str, latency_ms: int) -> ChatResult:
    return stamp_result(
        text=text, model=model, source=source, input_tokens=0, cached_input_tokens=0,
        output_tokens=0, cost_usd=0.0, latency_ms=latency_ms, attempts=0,
    )


# ---------------------------------------------------------------------------
# Public API


def chat(request: ChatRequest) -> ChatResult:
    _validate(request)
    settings = assert_openai_settings()
    params = _build_params(request, settings)
    started = time.perf_counter()
    elapsed = lambda: round((time.perf_counter() - started) * 1000)  # noqa: E731

    if settings.mock:
        _log(settings, request, stream=False, outcome="ok", source="mock", latency_ms=elapsed())
        return _zero_result(_mock_text(request), request.model, "mock", elapsed())

    key = cache_key(params) if request.temperature == 0 or request.cache else None
    cached = read_cache(settings.cache_dir, key) if key else None
    if cached:
        _log(settings, request, stream=False, outcome="ok", source="cache", latency_ms=elapsed())
        return _zero_result(cached["text"], cached["model"], "cache", elapsed())

    attempts = [0]
    try:
        _assert_budget(settings)
        client = _get_client(settings)
        completion = _with_retry(lambda: client.chat.completions.create(**params), attempts)
    except Exception as error:  # noqa: BLE001
        friendly = _friendly(error, attempts[0])
        _log(settings, request, stream=False, outcome="error", source="api", latency_ms=elapsed(),
             attempts=attempts[0], error=str(friendly))
        raise friendly from error

    latency = elapsed()
    input_tokens, cached_tokens, output_tokens = _usage(completion.usage)
    cost, known = estimate_cost_usd(completion.model, input_tokens, cached_tokens, output_tokens)
    choice = completion.choices[0] if completion.choices else None
    text = (choice.message.content or "") if choice else ""
    refusal = getattr(choice.message, "refusal", None) if choice else None
    if refusal and not text.strip() and request.json_schema and _is_json_object(refusal):
        # Seen with structured output: a normal answer arrives in `refusal` instead of
        # `content`. A real refusal is prose, never the requested JSON object.
        text, refusal = refusal, None
    problem = None
    if choice is None or choice.finish_reason == "length":
        problem = "The model hit the output token limit before finishing."
    elif refusal:
        problem = f"The model refused: {refusal}"
    elif request.json_schema and not _is_json_object(text):
        problem = (
            f"The model returned an {'invalid structured' if text.strip() else 'empty'} answer "
            f"({output_tokens} output tokens, finish_reason {choice.finish_reason}, content {text[:40]!r})."
        )
    _log(settings, request, stream=False, model=completion.model, outcome="error" if problem else "ok", source="api",
         input_tokens=input_tokens, cached_input_tokens=cached_tokens, output_tokens=output_tokens,
         cost_usd=cost, price_known=known, latency_ms=latency, attempts=attempts[0],
         **({"error": problem} if problem else {}))
    if problem:
        raise OpenAICallError(problem)

    if key:
        write_cache(settings.cache_dir, key, text, completion.model)
    return stamp_result(
        text=text, model=completion.model, source="api", input_tokens=input_tokens,
        cached_input_tokens=cached_tokens, output_tokens=output_tokens, cost_usd=cost,
        latency_ms=latency, attempts=attempts[0],
    )


@dataclass
class ChatStream:
    """Iterate to receive text deltas; afterwards `.result` holds the full ChatResult.
    Retries only cover opening the stream, never a stream that already produced text."""

    request: ChatRequest
    result: ChatResult | None = field(default=None, init=False)

    def __iter__(self) -> Iterator[str]:
        request = self.request
        _validate(request)
        settings = assert_openai_settings()
        params = _build_params(request, settings)
        started = time.perf_counter()
        elapsed = lambda: round((time.perf_counter() - started) * 1000)  # noqa: E731

        if settings.mock:
            text = _mock_text(request)
            for word in text.split(" "):
                time.sleep(0.02)
                yield word + " "
            _log(settings, request, stream=True, outcome="ok", source="mock", latency_ms=elapsed())
            self.result = _zero_result(text, request.model, "mock", elapsed())
            return

        key = cache_key(params) if request.temperature == 0 or request.cache else None
        cached = read_cache(settings.cache_dir, key) if key else None
        if cached:
            yield cached["text"]
            _log(settings, request, stream=True, outcome="ok", source="cache", latency_ms=elapsed())
            self.result = _zero_result(cached["text"], cached["model"], "cache", elapsed())
            return

        attempts = [0]
        text, model = "", request.model
        tokens = (0, 0, 0)
        try:
            _assert_budget(settings)
            client = _get_client(settings)
            stream = _with_retry(
                lambda: client.chat.completions.create(**params, stream=True, stream_options={"include_usage": True}),
                attempts,
            )
            for chunk in stream:
                model = chunk.model or model
                delta = chunk.choices[0].delta.content if chunk.choices else None
                if delta:
                    text += delta
                    yield delta
                if chunk.usage:
                    tokens = _usage(chunk.usage)
        except Exception as error:  # noqa: BLE001
            friendly = _friendly(error, attempts[0])
            cost, known = estimate_cost_usd(model, *tokens)
            _log(settings, request, stream=True, model=model, outcome="error", source="api",
                 input_tokens=tokens[0], cached_input_tokens=tokens[1], output_tokens=tokens[2],
                 cost_usd=cost, price_known=known, latency_ms=elapsed(), attempts=attempts[0], error=str(friendly))
            raise friendly from error

        cost, known = estimate_cost_usd(model, *tokens)
        _log(settings, request, stream=True, model=model, outcome="ok", source="api",
             input_tokens=tokens[0], cached_input_tokens=tokens[1], output_tokens=tokens[2],
             cost_usd=cost, price_known=known, latency_ms=elapsed(), attempts=attempts[0])
        if key:
            write_cache(settings.cache_dir, key, text, model)
        self.result = stamp_result(
            text=text, model=model, source="api", input_tokens=tokens[0], cached_input_tokens=tokens[1],
            output_tokens=tokens[2], cost_usd=cost, latency_ms=elapsed(), attempts=attempts[0],
        )


def chat_stream(request: ChatRequest) -> ChatStream:
    return ChatStream(request)
