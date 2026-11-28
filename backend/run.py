"""Local development entry point."""

import os
import sys

from ave_engine import create_app
from ave_engine.llm import OpenAIConfigError

try:
    app = create_app()
except OpenAIConfigError as error:
    sys.exit(f"\n✖ Startup aborted: {error}\n")

if __name__ == "__main__":
    settings = app.config["OPENAI_SETTINGS"]
    print(
        f"[openai] {'MOCK mode (no API calls)' if settings.mock else 'live'} · smart={settings.model_smart} "
        f"· fast={settings.model_fast} · budget=${settings.max_spend_usd:g}"
    )
    app.run(
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "5001")),
        debug=os.getenv("FLASK_DEBUG", "").lower() in {"1", "true", "yes"},
        threaded=True,
    )
