"""Provisional operational screening. Limits reflect Dec 17-23 conditional reviews."""
import math

VERSION = "conditional-screen-v1"
LIMITS = {
    "paired_count": (884, None),
    "pearson": (0.93956, 1.0),
    "category_agreement_percentage": (92.08, 100),
    "mae": (0, 0.014168),
    "rmse": (0, 0.038663),
    "maximum_absolute_difference": (0, 0.747023),
}
VERSIONS = {"chl_my": "202611", "chl_nrt": "202311", "sst": "202406",
            "sss": "202406", "nutrients": "202311"}


def evaluate(evidence):
    """Run only after file, calendar, spatial, provenance and model checks."""
    if evidence["locations"] != 34 or evidence["environmental_values"] != 8160 or len(evidence["targets"]) != 3:
        raise ValueError("Incomplete research coverage")
    reasons = []
    for key, (low, high) in LIMITS.items():
        value = evidence["metrics"][key]
        if not math.isfinite(value):
            raise ValueError(f"Nonfinite {key}")
        if value < low or high is not None and value > high:
            reasons.append(f"{key}={value:.8g} outside {low} to {high}" if high is not None
                           else f"{key}={value} below {low}")
    if len(evidence["gap_dates"]) > 2:
        reasons.append("CHL observation delay exceeds two days")
    for name, version in VERSIONS.items():
        source = evidence["windows"][name]
        if source["version"] != version or source["part"] != "default":
            reasons.append(f"{name} product version or part changed")
    return {"policy": VERSION, "decision": "REVIEW" if reasons else "PASS", "reasons": reasons,
            "limits": LIMITS, "max_gap_days": 2, "versions": VERSIONS}
