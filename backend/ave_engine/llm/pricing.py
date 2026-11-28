"""Standard-tier prices in USD per 1M tokens, from
https://developers.openai.com/api/docs/pricing (checked 2026-11-28).
Dated snapshots (e.g. gpt-6-luna-2026-...) match by longest prefix."""

from __future__ import annotations

PRICES: dict[str, tuple[float, float, float]] = {
    # model: (input, cached input, output)
    "gpt-6-luna": (0.10, 0.01, 0.50),
    "gpt-5.6-luna": (0.20, 0.02, 1.20),
    "gpt-6.1-terra": (1.00, 0.05, 5.00),
    "gpt-6.2-sol": (2.00, 0.10, 10.00),
    "gpt-6.2-astra": (8.00, 0.40, 40.00),
    "gpt-5.4-mini": (0.75, 0.075, 4.50),
    # Deprecated, kept so old logs still price correctly.
    "gpt-5-mini": (0.25, 0.025, 2.00),
    "gpt-5-nano": (0.05, 0.005, 0.40),
    "gpt-4.1-mini": (0.40, 0.10, 1.60),
    "gpt-4o-mini": (0.15, 0.075, 0.60),
}

# Unknown models are priced like the flagship so the budget guard errs on the safe side.
FALLBACK = PRICES["gpt-6.2-astra"]


def price_for(model: str) -> tuple[tuple[float, float, float], bool]:
    matches = [name for name in PRICES if model == name or model.startswith(f"{name}-")]
    if not matches:
        return FALLBACK, False
    return PRICES[max(matches, key=len)], True


def estimate_cost_usd(model: str, input_tokens: int, cached_input_tokens: int, output_tokens: int) -> tuple[float, bool]:
    (input_price, cached_price, output_price), known = price_for(model)
    uncached = max(0, input_tokens - cached_input_tokens)
    cost = (uncached * input_price + cached_input_tokens * cached_price + output_tokens * output_price) / 1_000_000
    return cost, known
