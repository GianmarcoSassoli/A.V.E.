"""OpenAI settings, read from the environment (backend/.env is loaded at startup)."""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[2]

DEFAULT_MODEL_SMART = "gpt-6-luna"
DEFAULT_MODEL_FAST = "gpt-6-luna"
DEFAULT_MAX_SPEND_USD = 2.0
REASONING_EFFORTS = ("none", "minimal", "low", "medium", "high", "xhigh", "max")


class OpenAIConfigError(Exception):
    """The OpenAI configuration cannot be used."""


@dataclass(frozen=True)
class OpenAISettings:
    api_key: str | None
    mock: bool
    model_smart: str
    model_fast: str
    reasoning_effort: str | None
    cache_breakpoints: bool
    max_spend_usd: float
    usage_log: Path
    cache_dir: Path


def _env(name: str) -> str | None:
    value = os.environ.get(name, "").strip()
    return value or None


def _backend_path(value: str | None, default: str) -> Path:
    path = Path(value or default)
    return path if path.is_absolute() else BACKEND_DIR / path


def load_openai_settings() -> OpenAISettings:
    effort_raw = os.environ.get("OPENAI_REASONING_EFFORT")
    effort: str | None = "none"
    if effort_raw is not None:
        effort = effort_raw.strip() or None
        if effort is not None and effort not in REASONING_EFFORTS:
            raise OpenAIConfigError(
                f'OPENAI_REASONING_EFFORT="{effort}" is not valid. '
                f"Use one of {', '.join(REASONING_EFFORTS)}, or leave it empty."
            )

    spend_raw = _env("OPENAI_MAX_SPEND_USD")
    try:
        max_spend = DEFAULT_MAX_SPEND_USD if spend_raw is None else float(spend_raw)
    except ValueError:
        max_spend = -1
    if max_spend < 0:
        raise OpenAIConfigError(f'OPENAI_MAX_SPEND_USD="{spend_raw}" must be a non-negative number of dollars.')

    return OpenAISettings(
        api_key=_env("OPENAI_API_KEY"),
        mock=_env("OPENAI_MOCK") == "1",
        model_smart=_env("OPENAI_MODEL_SMART") or DEFAULT_MODEL_SMART,
        model_fast=_env("OPENAI_MODEL_FAST") or DEFAULT_MODEL_FAST,
        reasoning_effort=effort,
        # Explicit prompt-cache breakpoints (gpt-5.6 and later). Set 0 for older models.
        cache_breakpoints=_env("OPENAI_CACHE_BREAKPOINTS") != "0",
        max_spend_usd=max_spend,
        usage_log=_backend_path(_env("OPENAI_USAGE_LOG"), "logs/openai_usage.jsonl"),
        cache_dir=_backend_path(_env("OPENAI_CACHE_DIR"), ".cache/openai"),
    )


def assert_openai_settings() -> OpenAISettings:
    """Raise a readable error if the backend cannot talk to OpenAI. Called at startup."""
    settings = load_openai_settings()
    if not settings.mock and not settings.api_key:
        raise OpenAIConfigError(
            "OPENAI_API_KEY is missing. Copy backend/.env.example to backend/.env and set "
            "OPENAI_API_KEY (or set OPENAI_MOCK=1 to run without OpenAI)."
        )
    return settings
