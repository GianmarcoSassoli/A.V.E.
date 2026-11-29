"""Session store and progress tests. No API calls.

    cd backend && .venv/bin/python -m unittest tests.test_sessions -v
"""

import json
import os
from pathlib import Path
import tempfile
import unittest

_TMP = tempfile.mkdtemp(prefix="ave-sessions-test-")
os.environ.setdefault("OPENAI_MOCK", "1")
os.environ.setdefault("AVE_INCLUDE_SEED_CASES", "1")
os.environ.setdefault("OPENAI_USAGE_LOG", str(Path(_TMP) / "usage.jsonl"))
os.environ.setdefault("OPENAI_CACHE_DIR", str(Path(_TMP) / "cache"))
os.environ.setdefault("AVE_SESSIONS_DIR", str(Path(_TMP) / "sessions"))

from ave_engine.sessions import SessionStore, one_line_summary, progress  # noqa: E402


def report(total, areas, covered=(), missed=()):
    return {
        "total_score": total,
        "area_scores": dict(zip(("history", "communication", "structure"), areas)),
        "facts_covered": [{"id": f"C{i}", "topic": t, "evidence": "my words"} for i, t in enumerate(covered)],
        "facts_missed": [{"id": f"M{i}", "topic": t, "suggested_question": "?"} for i, t in enumerate(missed)],
    }


def session(sid, scenario, created, rep):
    return {"id": sid, "scenario_id": scenario, "created_at": created, "total_score": rep["total_score"], "report": rep}


class ProgressTest(unittest.TestCase):
    def setUp(self):
        self.sessions = [
            session("s1", "a", "2026-11-01T10:00:00", report(40, (30, 50, 40), ["pain"], ["Medication", "allergies"])),
            session("s2", "b", "2026-11-02T10:00:00", report(60, (60, 60, 60), ["pain", "medication"], ["allergies"])),
            session("s3", "a", "2026-11-03T10:00:00", report(70, (80, 60, 70), ["pain", "allergies"], ["medication"])),
        ]

    def test_averages_use_latest_session_per_patient(self):
        result = progress(self.sessions)
        self.assertEqual(result["sessionCount"], 3)
        self.assertEqual(result["patientsPractised"], 2)
        self.assertEqual(result["averageScore"], 65)  # (70 + 60) / 2
        self.assertEqual(result["areaAverages"], {"history": 70, "communication": 60, "structure": 65})
        self.assertEqual(result["firstAverageScore"], 50)  # (40 + 60) / 2
        self.assertEqual(result["firstAreaAverages"], {"history": 45, "communication": 55, "structure": 50})

    def test_improvement_over_retried_patients_only(self):
        result = progress(self.sessions)
        self.assertEqual(result["improvement"], 30)
        self.assertEqual(result["retriedPatients"], 1)
        self.assertIsNone(progress(self.sessions[:2])["improvement"])

    def test_missed_topics_ranked_by_miss_rate(self):
        topics = progress(self.sessions)["missedTopics"]
        self.assertEqual(topics[0], {"topic": "allergies", "missed": 2, "sessions": 3})
        self.assertEqual(topics[1], {"topic": "medication", "missed": 2, "sessions": 3})
        self.assertNotIn("pain", [t["topic"] for t in topics])

    def test_removed_cases_are_dropped(self):
        result = progress(self.sessions, playable_ids={"b"})
        self.assertEqual(result["sessionCount"], 1)
        self.assertEqual(result["averageScore"], 60)

    def test_empty(self):
        result = progress([])
        self.assertEqual(result["sessionCount"], 0)
        self.assertIsNone(result["averageScore"])
        self.assertEqual(result["areaAverages"], {"history": None, "communication": None, "structure": None})


class StoreTest(unittest.TestCase):
    def test_summary_carries_area_scores_and_fact_counts(self):
        store = SessionStore(Path(tempfile.mkdtemp(dir=_TMP)))
        store.save("a", [{"role": "student", "text": "Hi"}], report(50, (40, 60, 50), ["pain"], ["fever", "cough"]))
        [item] = store.list()
        self.assertEqual(item["areaScores"], {"history": 40, "communication": 60, "structure": 50})
        self.assertEqual((item["factsCovered"], item["factsTotal"]), (1, 3))
        self.assertNotIn("report", item)
        self.assertNotIn("turns", item)


class SummaryTest(unittest.TestCase):
    def test_history_summary(self):
        line = one_line_summary(report(50, (40, 60, 50), ["pain"], ["fever"]))
        self.assertEqual(line, "Uncovered 1 of 2 case facts; strongest in communication, weakest in history taking.")

    def test_bad_news_summary_uses_its_area_labels(self):
        rep = {**report(50, (40, 60, 50), ["support"], ["fears"]), "kind": "bad_news",
               "area_labels": {"history": "Patient's perspective", "communication": "Delivering the news", "structure": "SPIKES steps"}}
        self.assertEqual(one_line_summary(rep), "Found out 1 of 2 things about the patient's view; "
                                                "strongest in delivering the news, weakest in patient's perspective.")


class EndpointTest(unittest.TestCase):
    def test_progress_endpoint(self):
        from ave_engine import create_app

        response = create_app().test_client().get("/api/v1/progress")
        self.assertEqual(response.status_code, 200)
        data = response.get_json()["data"]
        for key in ("sessionCount", "averageScore", "areaAverages", "trend", "missedTopics"):
            self.assertIn(key, data)
        self.assertNotIn("truth", json.dumps(data))


if __name__ == "__main__":
    unittest.main()
