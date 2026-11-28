"""A.V.E. patient engine service."""

from flask import Flask, request

from .api import api
from .config import Settings


def create_app(settings: Settings | None = None) -> Flask:
    """Create and configure the Flask application."""
    current_settings = settings or Settings.from_environment()

    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = current_settings.max_request_bytes
    app.register_blueprint(api, url_prefix="/api/v1")

    @app.after_request
    def add_cors_headers(response):
        origin = request.headers.get("Origin")
        if origin and origin in current_settings.frontend_origins:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Headers"] = "Content-Type"
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
            response.headers.add("Vary", "Origin")
        return response

    return app
