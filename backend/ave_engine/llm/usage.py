"""Print OpenAI usage totals from backend/logs/openai_usage.jsonl.

    cd backend && .venv/bin/python -m ave_engine.llm.usage
"""

from __future__ import annotations

from collections import defaultdict

from dotenv import load_dotenv

from .config import BACKEND_DIR, load_openai_settings
from .usage_log import read_usage


def main() -> None:
    load_dotenv(BACKEND_DIR / ".env")
    settings = load_openai_settings()
    entries = read_usage(settings.usage_log)
    if not entries:
        print(f"No OpenAI calls logged yet ({settings.usage_log}).")
        return

    rows: dict[str, dict] = defaultdict(lambda: {"calls": 0, "api": 0, "cache": 0, "mock": 0, "errors": 0,
                                                 "input": 0, "output": 0, "cost": 0.0, "latency": []})
    for entry in entries:
        for name in (entry["model"], "TOTAL"):
            row = rows[name]
            row["calls"] += 1
            row[entry.get("source", "api")] += 1
            row["errors"] += entry.get("outcome") == "error"
            row["input"] += entry.get("input_tokens", 0)
            row["output"] += entry.get("output_tokens", 0)
            row["cost"] += entry.get("cost_usd", 0) or 0
            if entry.get("source") == "api" and entry.get("outcome") == "ok":
                row["latency"].append(entry.get("latency_ms", 0))
    total = rows.pop("TOTAL")

    header = f"{'model':<18}{'calls':>7}{'api/cache/mock':>16}{'errors':>8}{'input tok':>11}{'output tok':>12}{'cost $':>11}{'avg api ms':>12}"
    print(f"OpenAI usage from {settings.usage_log} ({entries[0]['ts']} -> {entries[-1]['ts']})")
    print(header)
    print("-" * len(header))
    for name, row in [*rows.items(), ("TOTAL", total)]:
        avg = round(sum(row["latency"]) / len(row["latency"])) if row["latency"] else 0
        print(f"{name:<18}{row['calls']:>7}{row['api']:>7}/{row['cache']}/{row['mock']:<6}{row['errors']:>8}"
              f"{row['input']:>11}{row['output']:>12}{row['cost']:>11.6f}{avg:>12}")
    unknown = sum(1 for entry in entries if not entry.get("price_known", True))
    if unknown:
        print(f"{unknown} call(s) used a model without a known price; priced at the flagship rate.")
    share = total["cost"] / settings.max_spend_usd * 100 if settings.max_spend_usd else 100
    print(f"Budget: ${total['cost']:.6f} of ${settings.max_spend_usd:g} spent ({share:.1f}%).")


if __name__ == "__main__":
    main()
