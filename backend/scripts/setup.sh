#!/usr/bin/env bash
# Creates backend/.venv with Flask, the OpenAI SDK and the local anonymizer
# (Presidio, PyMuPDF, spaCy models). Nothing here calls OpenAI.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is required: brew install uv" >&2
  exit 1
fi

# spaCy has no wheels for the newest Python yet, so pin 3.12.
uv venv --python 3.12 --seed .venv
uv pip install --python .venv/bin/python -r requirements.txt

# NER models for English and German. Default: medium models (~45 MB each).
# SPACY_SIZE=lg installs Presidio's recommended large models (~1 GB, more accurate);
# the anonymizer uses lg automatically when it is installed.
SIZE="${SPACY_SIZE:-md}"
.venv/bin/python -m spacy download "en_core_web_${SIZE}"
.venv/bin/python -m spacy download "de_core_news_${SIZE}"

if ! command -v tesseract >/dev/null 2>&1; then
  echo "Note: tesseract not found. Scanned PDFs need OCR: brew install tesseract tesseract-lang"
elif ! tesseract --list-langs 2>/dev/null | grep -qx deu; then
  echo "Note: tesseract has no German data. For German scans: brew install tesseract-lang"
fi
echo "Backend environment ready in backend/.venv"
