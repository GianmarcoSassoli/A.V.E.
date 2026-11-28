"""A.V.E. patient engine service."""

from dotenv import load_dotenv
from flask import Flask, request

from .config import Settings
from .llm.config import BACKEND_DIR, assert_openai_settings

# backend/.env holds server secrets (OPENAI_API_KEY). Real environment variables win.
load_dotenv(BACKEND_DIR / ".env")

from .api import api  # noqa: E402  (imports read settings after .env is loaded)


def create_app(settings: Settings | None = None) -> Flask:
    """Create and configure the Flask application.

    Raises OpenAIConfigError if OPENAI_API_KEY is missing (unless OPENAI_MOCK=1),
    so the server fails at startup instead of on the first upload.
    """
    current_settings = settings or Settings.from_environment()
    openai_settings = assert_openai_settings()

    app = Flask(__name__)
    # Keep schema order in JSON (the teacher edits the case file as returned).
    app.json.sort_keys = False
    # Upper bound for any request; each route gets its own, smaller limit below.
    app.config["MAX_CONTENT_LENGTH"] = current_settings.max_upload_bytes
    app.config["OPENAI_SETTINGS"] = openai_settings
    app.register_blueprint(api, url_prefix="/api/v1")

    @app.before_request
    def limit_request_size():
        if request.endpoint == "api.upload_record":
            request.max_content_length = current_settings.max_upload_bytes
        elif request.endpoint in ("api.save_uploaded_case", "api.respond", "api.feedback"):
            request.max_content_length = current_settings.max_case_json_bytes
        else:
            request.max_content_length = current_settings.max_request_bytes

    @app.after_request
    def add_cors_headers(response):
        origin = request.headers.get("Origin")
        if origin and origin in current_settings.frontend_origins:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Headers"] = "Content-Type"
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
            response.headers.add("Vary", "Origin")
        return response

    return app
