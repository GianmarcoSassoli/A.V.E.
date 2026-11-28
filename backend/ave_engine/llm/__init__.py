"""OpenAI access for the whole backend. Import from here; never use the openai SDK directly."""

from .client import BudgetExceededError, ChatMessage, ChatRequest, OpenAICallError, chat, chat_stream
from .config import OpenAIConfigError, assert_openai_settings, load_openai_settings
from .safe_input import AnonymizedText, ChatResult, SystemPrompt

__all__ = [
    "AnonymizedText",
    "BudgetExceededError",
    "ChatMessage",
    "ChatRequest",
    "ChatResult",
    "OpenAICallError",
    "OpenAIConfigError",
    "SystemPrompt",
    "assert_openai_settings",
    "chat",
    "chat_stream",
    "load_openai_settings",
]
