"""Real-model check of the feedback coach: one OpenAI call per fixture (cached at
temperature 0, so re-runs are free). Not part of the unittest suite.

    cd backend && .venv/bin/python -m tests.feedback_live

Passes when every "good" fixture scores higher than every "poor" one.
"""

import sys

from ave_engine import create_app  # noqa: F401  (loads backend/.env)
from ave_engine.cases import CaseRepository
from ave_engine.feedback import FeedbackCoach
from ave_engine.llm import load_openai_settings

from .feedback_fixtures import FIXTURES, fixture_turns, load_fixture


def main() -> None:
    if load_openai_settings().mock:
        sys.exit("OPENAI_MOCK=1 is set: this check needs the real model.")
    coach = FeedbackCoach(CaseRepository(include_seed_cases=True))
    results = []
    for path in sorted(FIXTURES.glob("*.json")):
        fixture = load_fixture(path.stem)
        report = coach.report(fixture["scenario_id"], fixture_turns(fixture))
        results.append((path.stem, fixture, report))

    print(f"\n{'fixture':<16}{'expect':<8}{'total':<7}{'history':<9}{'comm.':<7}{'struct.':<9}facts full/vague/none")
    for name, fixture, report in results:
        facts = report["facts_covered"] + report["facts_missed"]
        count = lambda level: sum(f["level"] == level for f in facts)  # noqa: E731
        areas = report["area_scores"]
        print(f"{name:<16}{fixture['expect']:<8}{report['total_score']:<7}{areas['history']:<9}"
              f"{areas['communication']:<7}{areas['structure']:<9}{count('full')}/{count('vague')}/{count('none')}")

    for name, _, report in results:
        meta = report["meta"]
        print(f"\n{name}  ({meta['model']}, {meta['source']}, {meta['llm_ms']} ms)")
        print("  missed: " + (", ".join(f"{f['id']} {f['level']}" for f in report["facts_missed"]) or "none"))
        for criterion in report["communication"] + report["structure"]:
            print(f"  {criterion['label']:<28}{criterion['score']}/{criterion['max']}  [{criterion['method']}]")
        for index, tip in enumerate(report["tips"], 1):
            print(f"  tip {index}: {tip['tip']}\n         “{tip['quote']}”")

    good = [r["total_score"] for _, f, r in results if f["expect"] == "good"]
    poor = [r["total_score"] for _, f, r in results if f["expect"] == "poor"]
    passed = bool(good and poor) and min(good) > max(poor)
    print(f"\n{'PASS' if passed else 'FAIL'}: lowest good score {min(good, default='-')} "
          f"vs highest poor score {max(poor, default='-')}")
    sys.exit(0 if passed else 1)


if __name__ == "__main__":
    main()
