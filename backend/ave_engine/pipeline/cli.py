"""Run the record -> case pipeline from the terminal.

    cd backend && .venv/bin/python -m ave_engine.pipeline.cli samples/arztbrief-fiktiv.txt
"""

from __future__ import annotations

from pathlib import Path
import sys
import time

from dotenv import load_dotenv

from ..llm import assert_openai_settings
from ..llm.config import BACKEND_DIR
from .run import STEP_LABELS, run_pipeline
from .store import CaseStore


def main() -> int:
    load_dotenv(BACKEND_DIR / ".env")
    if len(sys.argv) != 2 or not Path(sys.argv[1]).is_file():
        print("Usage: python -m ave_engine.pipeline.cli path/to/record.(pdf|txt)", file=sys.stderr)
        return 1
    try:
        settings = assert_openai_settings()
        print(f"OpenAI: {'MOCK' if settings.mock else 'live'}, model {settings.model_smart}")
        started = time.perf_counter()
        result = run_pipeline(sys.argv[1], CaseStore(), lambda step: print(STEP_LABELS[step], flush=True))
    except Exception as error:  # noqa: BLE001
        print(f"\n✖ {error}", file=sys.stderr)
        return 1
    elapsed = round((time.perf_counter() - started) * 1000)
    print(
        f"\nDone in {elapsed} ms: case {result['caseId']} ({result['language']}, {result['replacements']} replacements). "
        f"Review it at http://localhost:3000/review/{result['caseId']}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
