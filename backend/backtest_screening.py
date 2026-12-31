"""Read-only replay of archived MY/NRT decisions. No publishing or alert delivery."""
import json
import sqlite3
from contextlib import closing
from datetime import date

import pandas as pd

import daily_forecast as job


def replay(db):
    # Older notebooks retained summaries, so only the original aggregate checks are reproducible.
    for path in sorted((job.BASE / "reusable_daily_workflow").glob("*/conditional_approval_audit/*.json")):
        if "2026-12-17" <= path.name[:10] <= "2026-12-23":
            e = json.loads(path.read_bytes())["evidence"]
            legacy = job.evaluate(dict(metrics=e["compatibility_metrics"], locations=34,
                targets=e["issue_plan"]["target_dates"], windows=e["source_windows"],
                gap_dates=[None]*(e["gap_rows"]//34), environmental_values=e["environmental_values"]))
            print(path.name[:10], legacy["decision"], "v1 calibration only")
    for day, payload in db.execute("SELECT issue,audit_json FROM live_reviews ORDER BY issue"):
        audit = json.loads(payload)
        folder = job.RUNS / day / audit["snapshot"]
        path = folder / "review.json"
        issue = date.fromisoformat(day)
        pairs = {}
        review, _ = job.review_data(folder, issue, pairs)
        job.require(job.sha(path) == audit["review_sha256"] and
                    json.loads(json.dumps(review)) == json.loads(path.read_bytes()), "Audit mismatch "+day)
        if day == "2026-12-24":
            # Bridge the notebook-to-live transition using the actual Dec 23 raw snapshot.
            previous = {}
            grid = pd.DataFrame.from_dict(review["coordinates"], orient="index").sort_index()
            _, _, metrics = job.align(job.SNAPSHOT, grid, pd.Timestamp("2026-12-23"), comparison=previous)
            result = job.screen(review["evidence"], pairs, (dict(issue="2026-12-23", metrics=metrics), previous))
        else:
            result = job.assess(db, issue, folder, review, pairs, policy=job.V2)
        yield day, result


if __name__ == "__main__":
    with closing(sqlite3.connect(job.DB.as_uri()+"?mode=ro",uri=True)) as connection:
        for day, result in replay(connection):
            print(day, result["baseline"]["decision"], "->", result["decision"],
                  "unchanged", result["unchanged_pairs"], "prior disagreements", result["unchanged_disagreements"],
                  "week MAE", round(result["latest_week_mae"],6), result["reasons"])
