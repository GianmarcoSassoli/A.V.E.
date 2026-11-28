#!/usr/bin/env python3
"""Local text extraction and anonymization for clinical records.

Runs fully offline: no network, no OpenAI. Called by lib/pipeline/local-anonymizer.ts.

    python anonymizer/local_pipeline.py --input FILE --salt-file PATH

Writes JSON lines to stdout:
    {"event": "progress", "step": "extracting" | "anonymizing"}
    {"event": "result", "language": "de", "text": "...", "report": {...}}
    {"event": "error", "message": "..."}

What it does:
  1. Extracts text from .txt or .pdf (OCR with tesseract only for pages that
     have no text layer).
  2. Detects English or German and runs Microsoft Presidio with the matching
     spaCy model plus custom recognizers (doctors, hospitals, addresses, IDs,
     ages, dates, professions).
  3. Replaces findings: names/IDs/contacts -> placeholders, dates -> shifted by
     one fixed per-document offset (intervals preserved), ages -> 10-year
     bands, places -> generalized, specific professions -> broad categories.
  4. Reports every replacement without storing the original values.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import hmac
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile


class UserError(Exception):
    """An error whose message is safe and useful to show in the UI."""


def emit(event: str, **payload) -> None:
    sys.stdout.write(json.dumps({"event": event, **payload}, ensure_ascii=False) + "\n")
    sys.stdout.flush()


# ---------------------------------------------------------------------------
# 1. Text extraction

MIN_TEXT_PER_PAGE = 25


def find_tesseract() -> str | None:
    return shutil.which("tesseract") or next(
        (p for p in ("/opt/homebrew/bin/tesseract", "/usr/local/bin/tesseract", "/usr/bin/tesseract") if os.path.exists(p)),
        None,
    )


def ocr_languages(exe: str) -> str:
    out = subprocess.run([exe, "--list-langs"], capture_output=True, text=True, timeout=30).stdout
    available = {line.strip() for line in out.splitlines()[1:]}
    langs = [lang for lang in ("deu", "eng") if lang in available]
    return "+".join(langs) or "eng"


def ocr_page(page, exe: str, langs: str) -> str:
    pix = page.get_pixmap(dpi=300)
    with tempfile.TemporaryDirectory() as tmp:
        image = os.path.join(tmp, "page.png")
        pix.save(image)
        result = subprocess.run([exe, image, "stdout", "-l", langs], capture_output=True, text=True, timeout=180)
    if result.returncode != 0:
        raise UserError(f"OCR failed: {result.stderr.strip()[:200]}")
    return result.stdout


def extract_text(path: str) -> tuple[str, dict]:
    ext = os.path.splitext(path)[1].lower()
    if ext == ".txt":
        raw = open(path, "rb").read()
        for encoding in ("utf-8-sig", "cp1252", "latin-1"):
            try:
                return raw.decode(encoding), {"method": "text", "encoding": encoding}
            except UnicodeDecodeError:
                continue
    if ext == ".pdf":
        import pymupdf

        try:
            doc = pymupdf.open(path)
        except Exception as exc:  # noqa: BLE001
            raise UserError(f"Could not open the PDF: {exc}") from exc
        pages, ocr_pages = [], []
        exe = langs = None
        for number, page in enumerate(doc, start=1):
            text = page.get_text("text")
            if len(text.strip()) < MIN_TEXT_PER_PAGE and (page.get_images() or not text.strip()):
                exe = exe or find_tesseract()
                if not exe:
                    raise UserError(
                        "This PDF looks scanned and needs OCR, but tesseract is not installed "
                        "(brew install tesseract tesseract-lang)."
                    )
                langs = langs or ocr_languages(exe)
                text = ocr_page(page, exe, langs)
                ocr_pages.append(number)
            pages.append(text)
        info = {"method": "pdf", "pages": len(pages), "ocr_pages": ocr_pages}
        if ocr_pages:
            info["ocr_languages"] = langs
        return "\n\n".join(pages), info
    raise UserError("Only PDF and .txt files are supported.")


# ---------------------------------------------------------------------------
# 2. Language detection

DE_WORDS = {"der", "die", "das", "und", "nicht", "mit", "ist", "seit", "bei", "keine", "kein", "eine", "ein", "auf", "für",
            "von", "wird", "wurde", "im", "zu", "den", "dem", "des", "patientin", "beschwerden", "sich", "nach", "aus"}
EN_WORDS = {"the", "and", "with", "is", "was", "of", "for", "no", "not", "since", "has", "in", "on", "to", "an", "he",
            "she", "his", "her", "denies", "reports", "history", "patient", "pain", "years", "which", "there"}


def detect_language(text: str) -> str:
    tokens = re.findall(r"[a-zäöüß]+", text.lower())
    de = sum(token in DE_WORDS for token in tokens)
    en = sum(token in EN_WORDS for token in tokens)
    return "de" if de > en else "en"


# ---------------------------------------------------------------------------
# 3. Presidio analyzer with custom recognizers

# Preferred first; the large models are more accurate, the medium ones much smaller.
# ANONYMIZER_SPACY_EN / ANONYMIZER_SPACY_DE force a specific model.
SPACY_CANDIDATES = {
    "en": [os.environ.get("ANONYMIZER_SPACY_EN"), "en_core_web_lg", "en_core_web_md"],
    "de": [os.environ.get("ANONYMIZER_SPACY_DE"), "de_core_news_lg", "de_core_news_md"],
}


def spacy_model(language: str) -> str:
    import spacy.util

    for name in filter(None, SPACY_CANDIDATES[language]):
        if spacy.util.is_package(name):
            return name
    raise UserError(f"No spaCy model installed for '{language}'. Run: npm run setup:anonymizer")

MONTH_RE = (r"(?:Jan(?:uary|uar)?|Feb(?:ruary|ruar)?|M(?:ar(?:ch)?|ärz|är|aerz)|Apr(?:il)?|Ma[iy]|Jun[ie]?|Jul[iy]?|"
            r"Aug(?:ust)?|Sep(?:t(?:ember)?)?|O[ck]t(?:ober)?|Nov(?:ember)?|De[cz](?:ember)?)\.?")
NAME = r"[A-ZÄÖÜ][a-zäöüß'\-]+(?:-[A-ZÄÖÜ][a-zäöüß'\-]+)?"
CAP_WORD = r"[A-ZÄÖÜ][\wäöüß\-]+(?:'s)?"
ADDRESS_LABEL = r"(?:Anschrift|Adresse|Wohnort|Wohnhaft|Address|Home address)\s*:\s*"
PHONE_LABEL = r"(?:Tel\.?|Telefon|Phone|Fax|Mobil|Mobile|Handy)\s*:?\s*"
PHONE_NUMBER = r"(?:\+|00)?\(?\d[\d ()/\-]{6,18}\d"

DATE_PATTERNS = [
    (r"\b\d{1,2}\.\s?\d{1,2}\.\s?(?:\d{4}|\d{2})\b", 0.9),
    (r"\b\d{1,2}/\d{1,2}/(?:\d{4}|\d{2})\b", 0.85),
    (r"\b\d{4}-\d{2}-\d{2}\b", 0.9),
    (rf"\b\d{{1,2}}(?:st|nd|rd|th)?\.?\s+{MONTH_RE}\s+\d{{4}}\b", 0.9),
    (rf"\b{MONTH_RE}\s+\d{{1,2}}(?:st|nd|rd|th)?,?\s+\d{{4}}\b", 0.9),
    (rf"\b{MONTH_RE}\s+\d{{4}}\b", 0.85),
]
DATE_ANY = "|".join(f"(?:{p})" for p, _ in DATE_PATTERNS)

DOB_LABEL = r"(?:geb\.|geboren(?:\s+am)?|Geburtsdatum|Geb\.-Datum|DOB|D\.O\.B\.|Date of birth|born(?:\s+on)?)\s*:?\s*"
ID_LABEL = (r"(?:Patienten[-\s]?(?:ID|Nr\.?|nummer)|Pat\.?[-\s]?(?:ID|Nr\.?)|Fall[-\s]?(?:Nr\.?|nummer)|Fallnr\.?|"
            r"Aufnahme[-\s]?(?:Nr\.?|nummer)|Versicherten[-\s]?(?:Nr\.?|nummer)|Versichertennr\.?|KVNR|"
            r"Krankenversicherten[-\s]?(?:Nr\.?|nummer)|MRN|Patient\s?(?:ID|No\.?|Number)|Case\s?(?:ID|No\.?|Number)|"
            r"Record\s?(?:ID|No\.?|Number)|Insurance\s?(?:ID|No\.?|Number)|NHS\s?(?:No\.?|Number)|SSN|"
            r"Befund[-\s]?Nr\.?|Auftrags[-\s]?Nr\.?|Labor[-\s]?Nr\.?)\s*[:#]?\s*")
PERSON_LABEL = r"(?:Name|Patient|Patientin|Vorname|Nachname|Familienname|Patient name|Surname|First name|Last name)\s*:\s*"
HONORIFIC = r"(?:Herrn?|Frau|Hr\.|Fr\.|Mr\.?|Mrs\.?|Ms\.?|Miss)\s+"
DATE_PARTIAL_LABEL = r"(?:am|vom|seit|bis|ab|zum)\s+"

DOCTOR_ROLE = (r"(?:(?:OA|OÄ|Oberarzt|Oberärztin|Chefarzt|Chefärztin|Assistenzarzt|Assistenzärztin|Facharzt|Fachärztin|"
               r"Hausarzt|Hausärztin|Stationsarzt|Stationsärztin)\s+)?")
DOCTOR_TITLE = r"(?:(?:Prof\.|Professor|PD|Priv\.-Doz\.|Dr\.?|Dipl\.-Med\.)\s*)+(?:(?:med\.(?:\s?dent\.)?|rer\.\s?nat\.|univ\.|habil\.)\s*)*"

PROFESSIONS = {
    # transport
    "fluglotse": "transport worker", "fluglotsin": "transport worker", "air traffic controller": "transport worker",
    "pilot": "transport worker", "pilotin": "transport worker", "lokführer": "transport worker",
    "lokführerin": "transport worker", "train driver": "transport worker",
    "busfahrer": "professional driver", "busfahrerin": "professional driver", "bus driver": "professional driver",
    "taxifahrer": "professional driver", "taxifahrerin": "professional driver", "taxi driver": "professional driver",
    "lkw-fahrer": "professional driver", "berufskraftfahrer": "professional driver", "truck driver": "professional driver",
    # construction and trades (keeps the exposure category)
    "dachdecker": "construction worker", "roofer": "construction worker", "maurer": "construction worker",
    "bricklayer": "construction worker", "gerüstbauer": "construction worker", "scaffolder": "construction worker",
    "fliesenleger": "construction worker", "zimmermann": "construction worker", "tischler": "carpentry worker",
    "schreiner": "carpentry worker", "carpenter": "carpentry worker", "elektriker": "skilled trade worker",
    "electrician": "skilled trade worker", "klempner": "skilled trade worker", "installateur": "skilled trade worker",
    "plumber": "skilled trade worker", "schweißer": "metal worker", "welder": "metal worker", "schlosser": "metal worker",
    "bergmann": "mining worker", "miner": "mining worker", "lackierer": "painter (industrial)",
    # office and finance
    "bankkaufmann": "office worker", "bankkauffrau": "office worker", "bank clerk": "office worker",
    "steuerberater": "office worker", "steuerberaterin": "office worker", "tax advisor": "office worker",
    "buchhalter": "office worker", "buchhalterin": "office worker", "accountant": "office worker",
    "versicherungskaufmann": "office worker", "versicherungskauffrau": "office worker",
    "investmentbanker": "finance worker", "investment banker": "finance worker",
    # legal
    "rechtsanwalt": "legal professional", "rechtsanwältin": "legal professional", "lawyer": "legal professional",
    "attorney": "legal professional", "notar": "legal professional", "notarin": "legal professional",
    "notary": "legal professional", "richter": "legal professional", "richterin": "legal professional",
    "judge": "legal professional",
    # healthcare
    "krankenpfleger": "healthcare worker", "krankenschwester": "healthcare worker", "pflegefachkraft": "healthcare worker",
    "nurse": "healthcare worker", "hebamme": "healthcare worker", "midwife": "healthcare worker",
    "chirurg": "healthcare professional", "chirurgin": "healthcare professional", "surgeon": "healthcare professional",
    "zahnarzt": "healthcare professional", "zahnärztin": "healthcare professional", "dentist": "healthcare professional",
    "apotheker": "healthcare professional", "apothekerin": "healthcare professional", "pharmacist": "healthcare professional",
    "tierarzt": "healthcare professional", "tierärztin": "healthcare professional", "veterinarian": "healthcare professional",
    # public roles that are easy to identify
    "bürgermeister": "public servant", "bürgermeisterin": "public servant", "mayor": "public servant",
    "polizist": "public servant", "polizistin": "public servant", "police officer": "public servant",
    "feuerwehrmann": "emergency services worker", "firefighter": "emergency services worker",
    "profifußballer": "athlete", "professional footballer": "athlete",
}
PROFESSION_CONTEXT = ["beruf", "beruflich", "arbeitet", "arbeiten", "arbeitete", "tätig", "beschäftigt", "als", "rentner",
                      "rentnerin", "ehemaliger", "ehemalige", "früher", "works", "work", "worked", "working", "employed",
                      "occupation", "job", "as", "retired", "former"]

COUNTRIES = {
    "germany", "deutschland", "austria", "österreich", "switzerland", "schweiz", "italy", "italien", "france", "frankreich",
    "spain", "spanien", "poland", "polen", "turkey", "türkei", "greece", "griechenland", "netherlands", "niederlande",
    "belgium", "belgien", "czech republic", "tschechien", "romania", "rumänien", "croatia", "kroatien", "serbia",
    "serbien", "russia", "russland", "ukraine", "united kingdom", "uk", "england", "großbritannien", "ireland", "irland",
    "usa", "united states", "vereinigte staaten", "amerika", "america", "canada", "kanada", "mexico", "mexiko",
    "brazil", "brasilien", "india", "indien", "china", "japan", "vietnam", "thailand", "syria", "syrien", "iraq", "irak",
    "iran", "afghanistan", "pakistan", "egypt", "ägypten", "morocco", "marokko", "nigeria", "ghana", "kenya", "kenia",
    "south africa", "südafrika", "australia", "australien", "europe", "europa", "africa", "afrika", "asia", "asien",
}

DRUG_SUFFIX = re.compile(
    r"(pril|sartan|olol|statin|mab|cillin|azol|prazol|mycin|dipin|parin|xaban|gliptin|formin|tidin|setron|zepam|"
    r"oxetin|alin|amid|afil|tinib|cain|profen|fenac|dronat|thiazid|semid|oxacin|vir|lukast|terol|sonid)$",
    re.IGNORECASE,
)
# spaCy (especially the German medium model) sometimes tags medical terms as
# names, places or organizations. These endings never occur in real names.
MEDICAL_WORD = re.compile(
    r"(ektomie|ectomy|graphie|graphy|skopie|scopy|plastik|plasty|tomie|tomy|fraktion|fraction|insuffizienz|kinesie|"
    r"kinesis|itis|ämie|aemia|emia|urie|uria|algie|algia|pathie|pathy|ödem|oedem|edema|therapie|therapy|diagnostik|"
    r"syndrom|syndrome|karzinom|carcinoma|infarkt|infarct|sklerose|sclerosis|thorax|implantation|untersuchung|"
    r"anamnese|befund|röntgen|sonographie|labor)$",
    re.IGNORECASE,
)
NOT_ORGANIZATIONS = re.compile(
    r"\b(klinik für|abteilung|station|department|innere medizin|kardiologie|neurologie|onkologie|chirurgie|"
    r"ambulanz|notaufnahme|intensivstation|emergency|outpatient)\b",
    re.IGNORECASE,
)


def looks_medical(span: str) -> bool:
    parts = [part for part in re.split(r"[\s\-/]+", span.strip()) if part]
    return any(DRUG_SUFFIX.search(part) or MEDICAL_WORD.search(part) or part.lower() in NOT_NAMES for part in parts)


NOT_NAMES = {"tel", "tel.", "fax", "telefon", "phone", "mobil", "patient", "patientin", "diagnose", "diagnosen", "anamnese", "befund", "befunde", "therapie", "procedere",
             "labor", "sono", "röntgen", "herr", "frau", "aufnahme", "entlassung", "medikation", "epikrise", "z.n.",
             "v.a.", "ekg", "ct", "mrt", "thorax", "abdomen", "pulmo", "cor", "history", "assessment", "plan", "allergies",
             "medications", "dear", "colleague", "kollege", "kollegin", "sehr", "geehrte", "geehrter", "mit", "freundlichen"}


def build_analyzer(language: str, model_name: str):
    from presidio_analyzer import AnalyzerEngine, Pattern, PatternRecognizer, RecognizerRegistry
    from presidio_analyzer.nlp_engine import NlpEngineProvider
    from presidio_analyzer.predefined_recognizers import (
        CreditCardRecognizer,
        EmailRecognizer,
        IbanRecognizer,
        IpRecognizer,
        PhoneRecognizer,
        SpacyRecognizer,
    )

    nlp_engine = NlpEngineProvider(nlp_configuration={
        "nlp_engine_name": "spacy",
        "models": [{"lang_code": language, "model_name": model_name}],
        "ner_model_configuration": {
            "model_to_presidio_entity_mapping": {
                "PER": "PERSON", "PERSON": "PERSON", "LOC": "LOCATION", "GPE": "LOCATION", "FAC": "LOCATION",
                "ORG": "ORGANIZATION", "DATE": "DATE_TIME",
            },
            "low_confidence_score_multiplier": 0.4,
            "low_score_entity_names": [],
            "labels_to_ignore": ["MISC", "NORP", "CARDINAL", "QUANTITY", "ORDINAL", "PERCENT", "MONEY", "TIME",
                                 "EVENT", "WORK_OF_ART", "LAW", "LANGUAGE", "PRODUCT"],
        },
    }).create_engine()

    case_sensitive = re.MULTILINE
    insensitive = re.MULTILINE | re.IGNORECASE

    def pattern(entity: str, name: str, patterns: list[tuple[str, float]], flags=case_sensitive):
        return PatternRecognizer(
            supported_entity=entity,
            name=name,
            supported_language=language,
            patterns=[Pattern(f"{name}_{i}", regex, score) for i, (regex, score) in enumerate(patterns)],
            global_regex_flags=flags,
        )

    registry = RecognizerRegistry(supported_languages=[language])
    spacy_entities = ["PERSON", "LOCATION", "ORGANIZATION"] + (["DATE_TIME"] if language == "en" else [])
    registry.add_recognizer(SpacyRecognizer(supported_language=language, supported_entities=spacy_entities))
    registry.add_recognizer(EmailRecognizer(supported_language=language))
    registry.add_recognizer(PhoneRecognizer(supported_language=language,
                                            supported_regions=("DE", "AT", "CH", "US", "GB", "IT", "FR", "NL", "PL")))
    registry.add_recognizer(IbanRecognizer(supported_language=language))
    registry.add_recognizer(CreditCardRecognizer(supported_language=language))
    registry.add_recognizer(IpRecognizer(supported_language=language))

    for recognizer in [
        pattern("DOB", "DobRecognizer", [(rf"\b{DOB_LABEL}(?:{DATE_ANY})", 0.95)], insensitive),
        pattern("ID_LABELED", "LabeledIdRecognizer", [
            (rf"\b{ID_LABEL}[A-Z0-9][A-Z0-9\-/\.]{{2,}}(?:[ ]\d[\dA-Z\-/\.]*)*", 0.95),
        ], insensitive),
        pattern("ADDRESS_LABELED", "LabeledAddressRecognizer", [(rf"\b{ADDRESS_LABEL}[^\n]+", 0.95)], insensitive),
        pattern("PHONE_LABELED", "LabeledPhoneRecognizer", [(rf"\b{PHONE_LABEL}{PHONE_NUMBER}", 0.95)], insensitive),
        pattern("PHONE_NUMBER", "InternationalPhoneRecognizer", [
            (r"(?:\+|\b00)\d{1,3}[ \-/]?(?:\(0\)[ ]?)?\d{2,5}(?:[ \-/]?\d{2,8}){1,4}\b", 0.7),
        ]),
        pattern("ID_NUMBER", "IdNumberRecognizer", [
            (r"\b[A-Z]\d{9}\b", 0.6),                    # German health insurance number (KVNR)
            (r"\b\d{2}\s?\d{6}\s?[A-Z]\s?\d{3}\b", 0.6),  # German social security number
            (r"\b\d{3}[-\s]\d{2}[-\s]\d{4}\b", 0.5),      # US SSN shape
            (r"\b\d{7,}\b", 0.5),                         # long numeric identifiers
        ]),
        pattern("PERSON_LABELED", "LabeledPersonRecognizer", [(rf"\b{PERSON_LABEL}{NAME}(?:[ ,]+{NAME}){{0,3}}", 0.9)]),
        pattern("PERSON_TITLED", "HonorificRecognizer", [(rf"\b{HONORIFIC}{NAME}(?:\s{NAME})?", 0.85)]),
        pattern("DOCTOR", "DoctorRecognizer", [(rf"\b{DOCTOR_ROLE}{DOCTOR_TITLE}{NAME}(?:\s{NAME})?", 0.9)]),
        pattern("HOSPITAL", "HospitalRecognizer", [
            (rf"\b(?:St\.|Sankt|Saint)\s+{CAP_WORD}(?:[\s-](?:Krankenhaus|Hospital|Klinik|Klinikum|Spital))?", 0.85),
            (r"\b[A-ZÄÖÜ][\wäöüß\-]*(?:klinikum|krankenhaus|klinik|kliniken|spital|hospital)\b", 0.85),
            (rf"\b(?:Universitätsklinikum|Universitätsklinik|Uniklinikum|Uniklinik|Klinikum|Krankenhaus|Klinik|Kliniken|"
             rf"Hospital|Spital|Medical Cent(?:er|re)|Infirmary|Clinic)\s+(?:(?:der|des|am|an der|im|of|rechts der|links der)\s+)?"
             rf"{CAP_WORD}(?:\s{CAP_WORD})?", 0.85),
            (rf"\b(?:{CAP_WORD}\s){{1,3}}(?:Hospital|Medical Cent(?:er|re)|Infirmary|Clinic)\b", 0.8),
            (rf"\b(?:Charité|Helios|Asklepios|Sana|Vivantes|Schön Klinik|Rhön|Ameos|Agaplesion|Mayo Clinic|Cleveland Clinic)"
             rf"(?:[\s-]{CAP_WORD}){{0,3}}", 0.85),
        ]),
        pattern("ADDRESS", "AddressRecognizer", [
            (r"\b[A-ZÄÖÜ][\wäöüß\-]*(?:straße|strasse|str\.|weg|gasse|platz|allee|ring|damm|ufer|chaussee)\s*\d{1,4}\s?[a-zA-Z]?\b", 0.85),
            (rf"\b(?:{CAP_WORD}\s)+(?:Straße|Strasse|Str\.|Weg|Gasse|Platz|Allee|Ring|Damm)\s*\d{{1,4}}\s?[a-zA-Z]?\b", 0.85),
            (r"\b\d{1,5}\s+(?:[A-Z][a-z]+\s){1,3}(?:Street|St\.|Road|Rd\.|Avenue|Ave\.|Lane|Ln\.|Drive|Boulevard|Blvd\.|Way|Court|Place)\b", 0.85),
            # Postal code + town on the same line (never across a line break).
            (r"\b(?:D-|A-|CH-)?\d{5}[ \t]+(?!(?:IE|I\.E\.|IU|Einheiten|Units)\b)[A-ZÄÖÜ][a-zäöüß][\wäöüß\-]+(?:[ \t](?:am|an der|im|bei)[ \t][A-ZÄÖÜ][\wäöüß\-]+)?", 0.7),
            (rf"\b(?:{CAP_WORD}[ \t]+)?[A-Z]{{1,2}}\d[A-Z\d]?[ \t]?\d[A-Z]{{2}}\b", 0.6),  # UK town + postcode
        ]),
        pattern("ORGANIZATION", "CompanyRecognizer", [
            (rf"\b(?:{CAP_WORD}\s){{1,4}}(?:GmbH(?: & Co\. KG)?|AG|KG|e\.V\.|Inc\.?|Ltd\.?|LLC|SE)(?=\W|$)", 0.85),
        ]),
        pattern("AGE", "AgeRecognizer", [
            (r"\b\d{1,3}[\s-]?(?:years?|yrs?)[\s-]?old\b", 0.9),
            (r"\b\d{1,3}[\s-]?(?:y/o|yo)\b", 0.8),
            (r"\baged?\s+\d{1,3}\b", 0.8),
            (r"\bage[:\s]+\d{1,3}\b", 0.8),
            (r"\b\d{1,3}[\s-]?jährige[rnms]?\b|\b\d{1,3}[\s-]?jährig\b", 0.9),
            (r"\b\d{1,3}\s?(?:Jahre|J\.)\s?alte?[rnms]?\b", 0.9),
            (r"\bAlter[:\s]+\d{1,3}(?:\s?(?:Jahre|J\.))?", 0.85),
            (r"\bim Alter von \d{1,3} Jahren\b", 0.85),
            (r"\bmit \d{1,3} Jahren\b", 0.8),
            (r"\bat (?:the )?age (?:of )?\d{1,3}\b", 0.8),
        ], insensitive),
        pattern("DATE_ABS", "DateRecognizer", DATE_PATTERNS, insensitive),
        pattern("DATE_PARTIAL", "PartialDateRecognizer", [(rf"\b{DATE_PARTIAL_LABEL}\d{{1,2}}\.\s?\d{{1,2}}\.(?!\s?\d)", 0.75)], insensitive),
        pattern("YEAR", "YearRecognizer", [
            (r"\b(?:19|20)\d{2}\b(?!\s?(?:mg|g|ml|l|IE|IU|µg|mcg|kcal|mmol|E|U|/|\.\d))", 0.5),
        ]),
    ]:
        registry.add_recognizer(recognizer)

    profession = PatternRecognizer(
        supported_entity="PROFESSION",
        name="ProfessionRecognizer",
        supported_language=language,
        deny_list=sorted(PROFESSIONS, key=len, reverse=True),
        deny_list_score=0.3,  # only kept when a context word (works as, Beruf...) raises the score
        context=PROFESSION_CONTEXT,
    )
    registry.add_recognizer(profession)

    return AnalyzerEngine(nlp_engine=nlp_engine, registry=registry, supported_languages=[language])


# ---------------------------------------------------------------------------
# 4. Replacements

PRIORITY = {
    "DOB": 1, "ID_LABELED": 1, "PERSON_LABELED": 1, "ADDRESS_LABELED": 1, "PHONE_LABELED": 1, "EMAIL_ADDRESS": 2, "DOCTOR": 3, "PERSON_TITLED": 3,
    # Explicit date formats beat the phone recognizer, which reads 03.03.2025 as a number.
    "HOSPITAL": 4, "DATE_ABS": 4, "DATE_PARTIAL": 4, "ADDRESS": 5, "IBAN_CODE": 5, "CREDIT_CARD": 5,
    "PHONE_NUMBER": 6, "IP_ADDRESS": 6, "ID_NUMBER": 7, "AGE": 8, "YEAR": 10, "PERSON": 11, "ORGANIZATION": 12,
    "LOCATION": 13, "DATE_TIME": 14, "PROFESSION": 15,
}

MONTHS = {
    "jan": 1, "januar": 1, "january": 1, "feb": 2, "februar": 2, "february": 2, "mar": 3, "mär": 3, "märz": 3,
    "maerz": 3, "march": 3, "apr": 4, "april": 4, "mai": 5, "may": 5, "jun": 6, "juni": 6, "june": 6, "jul": 7,
    "juli": 7, "july": 7, "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9, "okt": 10, "oct": 10,
    "oktober": 10, "october": 10, "nov": 11, "november": 11, "dez": 12, "dec": 12, "dezember": 12, "december": 12,
}
MONTH_NAMES = {
    "de": ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"],
    "en": ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
}


def document_offset_days(text: str, salt: bytes) -> int:
    """Fixed per document and installation, unpredictable without the salt.
    Always backwards (180-1095 days) so shifted dates never land in the future."""
    digest = hmac.new(salt, text.encode("utf-8"), hashlib.sha256).digest()
    return -(180 + int.from_bytes(digest[:4], "big") % 916)


def expand_year(token: str) -> int:
    year = int(token)
    if len(token) == 2:
        year += 2000 if year <= (dt.date.today().year % 100) + 1 else 1900
    return year


def fmt_year(year: int, width: int) -> str:
    return f"{year % 100:02d}" if width == 2 else str(year)


def slash_dates_day_first(text: str) -> bool:
    """Decide once per document how to read a/b/yyyy dates. Day-first unless
    the document clearly writes month-first (some second part > 12)."""
    pairs = [(int(a), int(b)) for a, b in re.findall(r"\b(\d{1,2})/(\d{1,2})/\d{2,4}\b", text)]
    if any(a > 12 for a, _ in pairs):
        return True
    return not any(b > 12 for _, b in pairs)


def shift_date(raw: str, offset: int, language: str, day_first: bool = True) -> str | None:
    """Shift one absolute date, keeping its format. None if it cannot be parsed."""
    delta = dt.timedelta(days=offset)
    try:
        m = re.fullmatch(r"(\d{1,2})(\.\s?)(\d{1,2})(\.\s?)(\d{2,4})", raw)
        if m:
            d = dt.date(expand_year(m[5]), int(m[3]), int(m[1])) + delta
            return f"{d.day:0{len(m[1])}d}{m[2]}{d.month:0{len(m[3])}d}{m[4]}{fmt_year(d.year, len(m[5]))}"
        m = re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{2,4})", raw)
        if m:
            a, b = int(m[1]), int(m[2])
            month_first = not day_first
            month, day = (a, b) if month_first else (b, a)
            d = dt.date(expand_year(m[3]), month, day) + delta
            first, second = (d.month, d.day) if month_first else (d.day, d.month)
            return f"{first:0{len(m[1])}d}/{second:0{len(m[2])}d}/{fmt_year(d.year, len(m[3]))}"
        m = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", raw)
        if m:
            return (dt.date(int(m[1]), int(m[2]), int(m[3])) + delta).isoformat()
        names = MONTH_NAMES[language]
        m = re.fullmatch(rf"(\d{{1,2}})(?:st|nd|rd|th)?(\.?)\s+({MONTH_RE})\s+(\d{{4}})", raw, re.IGNORECASE)
        if m:
            d = dt.date(int(m[4]), MONTHS[m[3].rstrip(".").lower()], int(m[1])) + delta
            return f"{d.day}{m[2]} {names[d.month - 1]} {d.year}"
        m = re.fullmatch(rf"({MONTH_RE})\s+(\d{{1,2}})(?:st|nd|rd|th)?(,?)\s+(\d{{4}})", raw, re.IGNORECASE)
        if m:
            d = dt.date(int(m[4]), MONTHS[m[1].rstrip(".").lower()], int(m[2])) + delta
            return f"{names[d.month - 1]} {d.day}{m[3]} {d.year}"
        m = re.fullmatch(rf"({MONTH_RE})\s+(\d{{4}})", raw, re.IGNORECASE)
        if m:
            d = dt.date(int(m[2]), MONTHS[m[1].rstrip(".").lower()], 15) + delta
            return f"{names[d.month - 1]} {d.year}"
        m = re.fullmatch(r"(\d{1,2})(\.\s?)(\d{1,2})\.", raw)
        if m:  # day and month only: shift inside a non-leap reference year
            d = dt.date(2001, int(m[3]), int(m[1])) + delta
            return f"{d.day:0{len(m[1])}d}{m[2]}{d.month:0{len(m[3])}d}."
        m = re.fullmatch(r"(?:19|20)\d{2}", raw)
        if m:
            return str(int(raw) + round(offset / 365.25))
    except (ValueError, KeyError):
        return None
    return None


def age_band(raw: str) -> str:
    def band(match: re.Match) -> str:
        age = int(match.group(0))
        return "90+" if age >= 90 else f"{age // 10 * 10}-{age // 10 * 10 + 9}"

    return re.sub(r"\d{1,3}", band, raw, count=1)


def keep_label(raw: str, label_re: str, placeholder: str) -> str:
    m = re.match(label_re, raw, re.IGNORECASE)
    return (m.group(0) if m else "") + placeholder


def replacement_for(entity: str, raw: str, offset: int, language: str, day_first: bool) -> str | None:
    """Return the replacement text, or None to leave the span untouched."""
    if entity == "DOB":
        return keep_label(raw, DOB_LABEL, "[DATE OF BIRTH]")
    if entity == "ID_LABELED":
        return keep_label(raw, ID_LABEL, "[ID]")
    if entity == "PERSON_LABELED":
        return keep_label(raw, PERSON_LABEL, "[PERSON]")
    if entity == "PERSON_TITLED":
        return keep_label(raw, HONORIFIC, "[PERSON]")
    if entity == "ADDRESS_LABELED":
        return keep_label(raw, ADDRESS_LABEL, "[ADDRESS]")
    if entity == "PHONE_LABELED":
        return keep_label(raw, PHONE_LABEL, "[PHONE]")
    if entity == "DATE_PARTIAL":
        m = re.match(DATE_PARTIAL_LABEL, raw, re.IGNORECASE)
        label = m.group(0) if m else ""
        shifted = shift_date(raw[len(label):], offset, language, day_first)
        return label + (shifted or "[DATE]")
    if entity in ("DATE_ABS", "YEAR"):
        return shift_date(raw, offset, language, day_first) or "[DATE]"
    if entity == "DATE_TIME":  # spaCy (English): shift absolute dates, keep durations like "3 weeks"
        shifted = shift_date(raw.strip(), offset, language, day_first)
        if shifted:
            return shifted
        has_absolute = re.search(r"\b(?:19|20)\d{2}\b", raw) or re.search(rf"\b{MONTH_RE}\s+\d", raw, re.IGNORECASE)
        return "[DATE]" if has_absolute else None
    if entity == "AGE":
        return age_band(raw)
    if entity == "PROFESSION":
        return PROFESSIONS.get(raw.lower(), "worker")
    if entity == "PERSON":
        word = raw.strip()
        if len(word) < 2 or looks_medical(word):
            return None
        return "[PERSON]"
    if entity == "ORGANIZATION":
        word = raw.strip()
        if word.isupper() or re.search(r"\d", word) or looks_medical(word) or NOT_ORGANIZATIONS.search(word):
            return None
        return "[ORGANIZATION]"
    if entity == "LOCATION":
        word = raw.strip()
        if word.lower() in COUNTRIES or looks_medical(word):
            return None  # country-level location is general enough
        return "[PLACE]"
    return {
        "DOCTOR": "[DOCTOR]", "HOSPITAL": "[HOSPITAL]", "ADDRESS": "[ADDRESS]", "EMAIL_ADDRESS": "[EMAIL]",
        "PHONE_NUMBER": "[PHONE]", "IBAN_CODE": "[ID]", "CREDIT_CARD": "[ID]", "IP_ADDRESS": "[ID]", "ID_NUMBER": "[ID]",
    }.get(entity, "[REDACTED]")


def hint(raw: str) -> str:
    """Describe the original without storing it."""
    return f"{raw[:1]}… ({len(raw)} chars)" if len(raw) > 1 else "(1 char)"


def anonymize(text: str, language: str, salt: bytes) -> tuple[str, dict]:
    model_name = spacy_model(language)
    analyzer = build_analyzer(language, model_name)
    results = analyzer.analyze(text=text, language=language, score_threshold=0.35)

    # Resolve overlaps: stronger entity type first, then longer span.
    ranked = sorted(results, key=lambda r: (PRIORITY.get(r.entity_type, 99), -(r.end - r.start), r.start))
    accepted = []
    for result in ranked:
        if any(result.start < other.end and other.start < result.end for other in accepted):
            continue
        accepted.append(result)
    accepted.sort(key=lambda r: r.start)

    offset = document_offset_days(text, salt)
    day_first = slash_dates_day_first(text)
    pieces, replacements, cursor = [], [], 0
    for result in accepted:
        raw = text[result.start:result.end]
        # A single word at the start of a line followed by ":" is a section heading, not a name.
        if (
            result.entity_type in ("PERSON", "ORGANIZATION", "LOCATION")
            and text[result.end:result.end + 1] == ":"
            and " " not in raw.strip()
            and (result.start == 0 or text[result.start - 1] == "\n")
        ):
            continue
        new = replacement_for(result.entity_type, raw, offset, language, day_first)
        if new is None or new == raw:
            continue
        pieces.append(text[cursor:result.start])
        pieces.append(new)
        cursor = result.end
        recognizer = (result.recognition_metadata or {}).get("recognizer_name", "")
        replacements.append({
            "type": result.entity_type,
            "replacement": new,
            "original": hint(raw),
            "position": result.start,
            "score": round(result.score, 2),
            "recognizer": recognizer,
        })
    pieces.append(text[cursor:])

    counts: dict[str, int] = {}
    for item in replacements:
        counts[item["type"]] = counts.get(item["type"], 0) + 1
    report = {
        "language": language,
        "spacy_model": model_name,
        "replacement_count": len(replacements),
        "counts_by_type": dict(sorted(counts.items())),
        "date_shift": {
            "dates_shifted": sum(counts.get(k, 0) for k in ("DATE_ABS", "DATE_PARTIAL", "YEAR", "DATE_TIME")),
            "note": "All absolute dates moved by one fixed per-document offset; intervals are preserved. Offset not stored.",
        },
        "replacements": replacements,
    }
    return "".join(pieces), report


# ---------------------------------------------------------------------------


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--salt-file", required=True)
    args = parser.parse_args()

    try:
        emit("progress", step="extracting")
        text, extraction = extract_text(args.input)
        text = re.sub(r"[ \t]+\n", "\n", text).strip()
        if len(text) < 40:
            raise UserError("No readable text found in the file.")

        emit("progress", step="anonymizing")
        language = detect_language(text)
        salt = open(args.salt_file, "rb").read()
        anonymized, report = anonymize(text, language, salt)
        report["extraction"] = extraction
        report["input_characters"] = len(text)
        emit("result", language=language, text=anonymized, report=report)
        return 0
    except UserError as exc:
        emit("error", message=str(exc))
    except OSError as exc:
        if "Can't find model" in str(exc) or "[E050]" in str(exc):
            emit("error", message="spaCy language model missing. Run: npm run setup:anonymizer")
        else:
            emit("error", message=f"Local anonymizer failed: {exc}")
    except Exception as exc:  # noqa: BLE001
        emit("error", message=f"Local anonymizer failed: {type(exc).__name__}: {exc}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
