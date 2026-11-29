"""Choosing a D-ID face for a patient. No D-ID calls."""

import os
from pathlib import Path
import tempfile
import unittest

# Before any ave_engine import, as in the other test files (the API module reads them once).
_TMP = tempfile.mkdtemp(prefix="ave-avatars-test-")
os.environ["OPENAI_MOCK"] = "1"
os.environ["AVE_INCLUDE_SEED_CASES"] = "1"
os.environ.setdefault("OPENAI_USAGE_LOG", str(Path(_TMP) / "usage.jsonl"))
os.environ.setdefault("OPENAI_CACHE_DIR", str(Path(_TMP) / "cache"))

from ave_engine.avatars import pick_presenter, presenter_sex  # noqa: E402


def presenter(pid, gender, name, greenscreen=False):
    return {"presenter_id": pid, "gender": gender, "name": name, "is_greenscreen": greenscreen}


# Owen is the only older man; Sophia is a woman whose outfit D-ID labels "male".
PRESENTERS = [
    presenter("owen-1", "male", "Owen "),
    presenter("sophia-1", "male", "Sophia"),
    presenter("sophia-2", "female", "Sophia"),
    presenter("darren-1", "male", "Darren"),
    presenter("flora-1", "female", "Flora"),
]


class PresenterTest(unittest.TestCase):
    def test_known_actor_sex_beats_a_wrong_did_label(self):
        self.assertEqual(presenter_sex(PRESENTERS[1]), "female")
        self.assertEqual(presenter_sex({"name": "Somebody New", "gender": "male"}), "male")

    def test_an_older_man_never_gets_a_female_face(self):
        # Owen is taken by another case, so the closest age is no longer a man.
        chosen = pick_presenter(PRESENTERS, "male", {"owen-1"}, "case-graham", target_age=64)
        self.assertEqual(chosen["presenter_id"], "darren-1")

    def test_an_older_woman_gets_the_closest_female_face(self):
        chosen = pick_presenter(PRESENTERS, "female", set(), "case-1", target_age=60)
        self.assertEqual(chosen["presenter_id"], "flora-1")


if __name__ == "__main__":
    unittest.main()
