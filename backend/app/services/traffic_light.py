"""Provisional v2 publication gate. Keep the original screen as a warning baseline."""
from datetime import date, timedelta

import numpy as np

from .scientific_validation import evaluate

VERSION = "conditional-screen-v2"
# Research guardrails, not accuracy guarantees. See SCIENTIFIC_SCREENING.md.
GUARDS = {
    "pearson_min": 0.93, "agreement_min": 90.0,
    "pearson_drop": 0.01, "agreement_drop_pp": 2.0,
    "daily_mae": 0.055, "daily_rmse": 0.09, "daily_max": 0.30,
    "daily_mismatches": 16, "week_mae": 0.030,
    "max_revised_days": 3, "max_history_age": 7,
}
WARN = {"mae": 0.039, "rmse": 0.049, "maximum": 0.127, "mismatches": 6}


def daily_stats(pair):
    if pair.shape != (2, 34) or not np.isfinite(pair).all() or (pair <= 0).any():
        raise ValueError("Invalid MY/NRT daily pairs")
    diff = pair[0] - pair[1]
    categories = np.where(pair < 0.2126709519, 0, np.where(pair > 0.4330995018, 2, 1))
    shifts = np.abs(categories[0] - categories[1])
    return dict(mae=float(np.abs(diff).mean()), rmse=float(np.sqrt(np.mean(diff**2))),
                maximum=float(np.abs(diff).max()), mismatches=int(np.count_nonzero(shifts)),
                extreme=int((shifts == 2).sum()))


def screen(evidence, current, prior):
    baseline = evaluate(evidence)
    metrics = evidence["metrics"]
    guards = GUARDS
    blocks, warnings = [], []
    for reason in baseline["reasons"]:
        if reason.startswith(("pearson=", "category_agreement_percentage=")):
            warnings.append(reason)
        else:
            blocks.append(reason)
    if not guards["pearson_min"] <= metrics["pearson"] <= 1:
        blocks.append("Correlation outside conditional range")
    if not guards["agreement_min"] <= metrics["category_agreement_percentage"] <= 100:
        blocks.append("Classification agreement outside conditional range")
    dates = sorted(current)
    if not dates or len(dates)*34 != metrics["paired_count"]:
        raise ValueError("Unverified comparison coverage")
    stats = {d: daily_stats(current[d]) for d in dates}
    week = float(np.mean([stats[d]["mae"] for d in dates[-7:]]))
    if week > guards["week_mae"]:
        blocks.append("Elevated MAE across latest seven overlapping days")
    previous, old = None, {}
    if prior is None:
        blocks.append("No verified previous publication for comparison")
    else:
        previous, old = prior
        age = (date.fromisoformat(evidence["issue"]) - date.fromisoformat(previous["issue"])).days
        if not 1 <= age <= guards["max_history_age"] or not old or max(old) > dates[-1]:
            blocks.append("Missing, stale or regressed comparison history")
        if previous["metrics"]["pearson"] - metrics["pearson"] > guards["pearson_drop"]:
            blocks.append("Abrupt correlation decline")
        if (previous["metrics"]["category_agreement_percentage"] -
                metrics["category_agreement_percentage"] > guards["agreement_drop_pp"]):
            blocks.append("Abrupt classification agreement decline")
    revised = [d for d in dates if d in old and not np.array_equal(old[d], current[d])]
    added = [d for d in dates if d not in old]
    if len(revised) > guards["max_revised_days"]:
        blocks.append("Widespread revisions to approved history")
    elif revised:
        warnings.append("Revised overlap days re-screened")
    fresh = {d: stats[d] for d in sorted(added + revised)}
    for day, values in fresh.items():
        if (values["extreme"] or values["mae"] > guards["daily_mae"]
                or values["rmse"] > guards["daily_rmse"]
                or values["maximum"] > guards["daily_max"]
                or values["mismatches"] > guards["daily_mismatches"]):
            blocks.append(f"{day}: significant new or revised product disagreement")
        elif any(values[k] > threshold for k, threshold in WARN.items()):
            warnings.append(f"{day}: elevated new or revised product disagreement")
    unchanged = [d for d in dates if d not in fresh]
    if len(unchanged) < 7:
        blocks.append("Insufficient unchanged history")
    level = "RED" if blocks else "AMBER" if warnings else "GREEN"
    return dict(policy=VERSION, decision=level, reasons=blocks+warnings, blocks=blocks,
                warnings=warnings, baseline=baseline, guards=guards, daily_warnings=WARN, metrics=metrics,
                previous_issue=previous["issue"] if previous else None,
                unchanged_pairs=len(unchanged)*34,
                unchanged_disagreements=sum(stats[d]["mismatches"] for d in unchanged),
                added_dates=added, revised_dates=revised, daily=fresh, latest_week_mae=week)
