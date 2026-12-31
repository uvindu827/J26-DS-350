"""Daily local research job with provisional automatic screening and manual exceptions."""
import argparse
from app.services import notifications as alerts
from app.services.scientific_validation import evaluate, VERSION as V1
from app.services.traffic_light import screen, VERSION as V2
from contextlib import closing
from datetime import datetime, timezone, timedelta
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess

import numpy as np
import pandas as pd

from app.services.operational import align, forecast, sha
from copernicus_worker import BASE, ZONE, config, plan, save, validate_windows
from replay_dec23 import spatial_lookup, SNAPSHOT
from sync_research import (DB, FEATURES, LOW, HIGH, MODE, MODEL, SOURCE, ROOT,
                           derive, insert, references, require)

RUNS = BASE / "daily"
WORKER = BASE / "worker/Scripts/python.exe"
LIMITS = [
    "MY/NRT agreement does not establish interchangeability. Extreme differences can remain.",
    "Upstream initialization, CHL temporal processing and environmental forecast vintage are unverified.",
    "Availability does not prove assimilation cutoff or independent accuracy.",
    "Conditional research only. Not validated fisheries or navigation advice.",
]


def today():
    return datetime.now(ZONE).date()


def utc():
    return datetime.now(timezone.utc).isoformat()


def exists(db, issue):
    return db.execute("SELECT 1 FROM forecasts WHERE forecast_mode=? AND issue_date=? LIMIT 1",
                      (MODE, str(issue))).fetchone() is not None


def evidence(folder, issue, comparison=None):
    specs = config()["datasets"]
    windows = {k: plan(k, v, json.loads((folder / f"catalogue_{k}.json").read_bytes()), issue)
               for k, v in specs.items()}
    validate_windows(windows, issue)
    require(windows == json.loads((folder / "retrieval_plan.json").read_bytes()), "Window mismatch")
    files = json.loads((folder / "retrieval_manifest.json").read_bytes())
    for m in files:
        k = m["source"]
        require(all(m[key] == value for key, value in windows[k].items()), "Manifest calendar mismatch")
        require(m["request"]["dataset_id"] == specs[k]["dataset_id"], "Unexpected dataset")
        require(m["request"]["variables"] == specs[k]["variables"], "Unexpected variables")
        require(datetime.fromisoformat(m["completed"]).astimezone(ZONE).date() == issue, "Wrong retrieval day")
    locations = pd.read_csv(SOURCE / "visualization_locations.csv").set_index("location_id").sort_index()
    spatial = spatial_lookup(locations)
    dates, state, metrics = align(folder, locations, pd.Timestamp(issue), comparison=comparison)
    require(state.shape == (48, 34, 6), "Coverage")
    last = pd.Timestamp(windows["chl_nrt"]["end"])
    known = dates <= last
    require(np.isfinite(state[known,:,0]).all() and np.isnan(state[~known,:,0]).all(), "CHL coverage")
    require((state[known,:,0] > 0).all() and (state[:,:,2:] >= 0).all(), "Invalid marine concentrations")
    start = max(windows[k]["start"] for k in ("chl_my", "chl_nrt"))
    pairs = len(pd.date_range(start, windows["chl_my"]["end"])) * 34
    require(metrics["paired_count"] == pairs, "Partial MY/NRT overlap")
    protected = pd.read_csv(SNAPSHOT / "protected_integrity_check.csv")
    artifacts = {}
    for name in ("feature_median_imputer.joblib", "feature_standard_scaler.joblib", "xgboost_final_tuned_candidate.json"):
        artifacts[name] = sha(MODEL / name)
        require(artifacts[name] in set(protected.sha256), name)
    refs = references(ROOT)
    summary = dict(issue=str(issue), windows=windows, metrics=metrics, locations=34,
                   gap_dates=dates[(~known) & (dates <= pd.Timestamp(issue))].strftime("%Y-%m-%d").tolist(),
                   targets=dates[-3:].strftime("%Y-%m-%d").tolist(), environmental_values=8160,
                   manifest=sha(folder / "retrieval_manifest.json"), models=artifacts,
                   reference_hashes=refs[2:], limitations=LIMITS,
                   aligned_sha256=hashlib.sha256(state.tobytes()).hexdigest(),
                   catalogues={k: sha(folder / f"catalogue_{k}.json") for k in specs})
    return summary, (dates, state, spatial, refs)


def rows(inputs, folder, review):
    dates, state, spatial, refs = inputs
    summary = review["evidence"]
    issue = pd.Timestamp(summary["issue"])
    last = summary["windows"]["chl_nrt"]["end"]
    result = {"forecasts": [], "explanations": [], "shap_values": []}
    stamp = utc()
    for day, raw, imputed, scaled, log, chl, vectors in forecast(dates, state, spatial, MODEL):
        require(np.isfinite(chl).all() and np.isfinite(vectors).all(), "Invalid inference")
        np.testing.assert_allclose(vectors.astype(float).sum(axis=1), log, atol=1e-5, rtol=0)
        horizon = (day - issue).days
        if horizon <= 0:
            continue
        for n, (loc, pred) in enumerate(zip(spatial.index, chl)):
            key = dict(forecast_mode=MODE, issue_date=str(issue.date()), target_date=str(day.date()),
                       location_id=loc, forecast_horizon=horizon)
            point = review["coordinates"][loc]
            row = dict(**key, **point, predicted_chl=float(pred), predicted_log1p_chl=float(log[n]),
                       chl_unit="mg/m3", productivity_category="Low" if pred < LOW else "High" if pred > HIGH else "Medium",
                       forecast_run_id=folder.name, model_sha256=summary["models"]["xgboost_final_tuned_candidate.json"],
                       effective_lead_days=(day-pd.Timestamp(last)).days, prediction_type="future_forecast",
                       prediction_timestamp_utc=stamp, archive_created_at_utc=stamp, snapshot_id=folder.name,
                       archive_key=f"{issue.date()}|{day.date()}|{loc}", evaluation_status="PENDING_REFERENCE",
                       low_medium_boundary=LOW, medium_high_boundary=HIGH, upstream_initialization_verified=0,
                       chl_temporal_processing_verified=0, source_checkpoint_sha256=summary["manifest"],
                       persistence_source_date=last, persistence_source="NRT",
                       persistence_chl=float(state[dates.get_loc(last), n, 0]))
            values = dict(zip(FEATURES, map(float, vectors[n,:-1])))
            extra, text = derive(row, values, float(vectors[n,-1]), *refs[:2])
            extra["enhanced_provenance"] = "backend_recursive_xgboost_frozen_margins"
            result["forecasts"].append({**row, **extra})
            result["shap_values"].append({**key, **values})
            result["explanations"].append({**key, **text})
    require(all(len(batch) == 102 for batch in result.values()), "Incomplete issue")
    return result


def review_data(folder, issue, comparison=None):
    summary, inputs = evidence(folder, issue, comparison)
    coords = pd.read_csv(SOURCE / "visualization_locations.csv").set_index("location_id").to_dict("index")
    return dict(evidence=summary, coordinates=coords), inputs


def previous_publication(db, issue, coordinates):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='live_reviews'").fetchone():
        return None
    row = db.execute("SELECT issue,audit_json FROM live_reviews WHERE issue<? ORDER BY issue DESC LIMIT 1",
                     (str(issue),)).fetchone()
    if not row:
        return None
    day, payload = row
    audit = json.loads(payload)
    folder = RUNS / day / audit["snapshot"]
    path = folder / "review.json"
    require(sha(path) == audit["review_sha256"], "Previous approval hash mismatch")
    saved = json.loads(path.read_bytes())
    old = saved["evidence"]
    require(old["issue"] == day and saved["coordinates"] == coordinates, "Previous grid mismatch")
    require(sha(folder / "retrieval_manifest.json") == old["manifest"], "Previous manifest changed")
    pairs = {}
    locations = pd.DataFrame.from_dict(coordinates, orient="index").sort_index()
    _, _, metrics = align(folder, locations, pd.Timestamp(day), comparison=pairs)
    require(metrics == old["metrics"], "Previous comparison changed")
    return old, pairs


def assess(db, issue, folder, review, pairs=None, policy=None):
    if (policy or configured_policy()) != V2:
        return evaluate(review["evidence"])
    if pairs is None:
        pairs = {}
        recomputed, _ = review_data(folder, issue, pairs)
        require(json.loads(json.dumps(recomputed)) == review, "Review changed")
    try:
        prior = previous_publication(db, issue, review["coordinates"])
    except (OSError, ValueError, KeyError) as exc:
        print("Previous comparison unavailable:", exc)
        prior = None
    return screen(review["evidence"], pairs, prior)


def allowed(decision):
    return decision["decision"] in ("GREEN", "AMBER", "PASS")


def publish(db, issue, folder, automatic=False, expected=None, *, admin_review=None):
    pairs = {}
    review, inputs = review_data(folder, issue, pairs)
    path = folder / "review.json"
    require(json.loads(path.read_bytes()) == json.loads(json.dumps(review)), "Review changed")
    decision = assess(db, issue, folder, review, pairs)
    require(expected is None or expected == decision, "Screening changed before publication")
    if admin_review is not None:
        require(not automatic and expected is not None, "Manual screening required")
        name, reason, account, digest = admin_review
        require(name and reason and account and digest == sha(path), "Review changed")
        require(not (folder/"failed.json").exists(), "Failed snapshot")
    elif automatic:
        require(allowed(decision) and configured_policy() == decision["policy"] and auto_enabled(),
                "Automatic approval unavailable")
        name = "FishGuard automated screening"
        reason = decision["decision"] + " · Conditional research only. " + "; ".join(decision["reasons"])
    else:
        print(json.dumps(dict(evidence=review["evidence"], screening=decision), indent=2))
        name = input("Reviewer full name: ").strip()
        reason = input("Scientific rationale for conditional acceptance: ").strip()
        approval = input("Acknowledge all limitations and approve this issue? Type APPROVE: ")
        require(name and reason and approval == "APPROVE", "Not approved")
        require(review_data(folder, issue)[0]["evidence"] == review["evidence"], "Snapshot changed")
    require(today() == issue, "Expired snapshot")
    audit = dict(issue=str(issue), snapshot=folder.name, reviewer=name, rationale=reason,
                 automatic=automatic, screening=decision, review_sha256=sha(path),
                 approved_utc=utc(), limitations=LIMITS)
    if admin_review is not None:
        audit.update(admin_account=account, review_channel="local_admin")
    with db:
        db.execute("BEGIN IMMEDIATE")
        require(not exists(db, issue), "Already archived")
        if admin_review is not None:
            require(sha(path)==digest and sorted(folder.parent.glob("*/review.json"))[-1]==path
                    and not (folder/"failed.json").exists(), "Stale review")
        db.execute("CREATE TABLE IF NOT EXISTS live_reviews(issue TEXT PRIMARY KEY, audit_json TEXT NOT NULL)")
        db.execute("INSERT INTO live_reviews VALUES (?,?)", (str(issue), json.dumps(audit)))
        for table, batch in rows(inputs, folder, review).items():
            insert(db, table, batch)
        if automatic:
            require(configured_policy() == decision["policy"], "Automatic policy changed")
        require(today() == issue, "Issue deadline expired")
    print("Published 102 forecasts for", issue)
    return decision


def configured_policy():
    flag = BASE / "automatic-v1.enabled"
    return flag.read_text(encoding="utf-8-sig").strip() if flag.is_file() else ""


def auto_enabled():
    return configured_policy() in (V1, V2)


def notify(issue, snapshot, status, message, details=None):
    channels = ("windows", "email") if status in ("BLOCKED", "REVIEW", "VALIDATION_FAILED") else ()
    try:
        event = alerts.record(issue, snapshot, status, message, details, channels)
        if channels:
            alerts.deliver(event)
    except Exception as exc:
        print("Notification storage failure:", type(exc).__name__)
        try:
            alerts.windows(f"{issue} {status}: {message}")
        except Exception:
            pass
        with (BASE / "notification-fallback.log").open("a", encoding="utf8") as stream:
            print(utc(), issue, snapshot, status, message, file=stream)


def process(db, issue, folder, manual=False):
    review = json.loads((folder / "review.json").read_bytes())
    decision = assess(db, issue, folder, review)
    label = decision["decision"]
    summary = label + (": " + "; ".join(decision["reasons"]) if decision["reasons"] else "")
    notify(issue, folder.name, "SCREENED", summary, decision)
    if not manual and (not allowed(decision) or not auto_enabled()):
        reason = summary if auto_enabled() else "Automation disabled. " + summary
        notify(issue, folder.name, "REVIEW", reason + ". Run daily_forecast.py review before midnight Sri Lanka time.", decision)
        print("Pending review:", folder)
        return
    publish(db, issue, folder, automatic=not manual, expected=decision)
    print("Screening:", decision["decision"], *decision["reasons"])
    notify(issue, folder.name, "PUBLISHED", "102 forecasts published after " +
           ("manual review. " if manual else "automated screening. ") + decision["decision"], decision)


def validate_previous(db, issue, folder):
    """Keep retrospective comparisons out of today's inputs and approval decision."""
    try:
        from prospective import update, summary
        cutoff = issue - timedelta(days=1)
        added = update(db, folder, cutoff)
        results = summary(db, cutoff)
        save(folder / "validation.json", results)
        notify(issue, folder.name, "VALIDATED", f"Indexed {added} new CHL reference values.", results)
    except Exception as exc:
        notify(issue, folder.name, "VALIDATION_FAILED",
               "Prior forecast comparison failed. Inspect validation_failed.json. Today's publication is separate.")
        print("Validation failed:", exc)
        try:
            save(folder / "validation_failed.json", dict(at=utc(), error=type(exc).__name__, message=str(exc)))
        except OSError:
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["fetch", "review", "status"])
    args = parser.parse_args()
    issue = today()
    try:
        run(issue, args.action)
    except Exception as exc:
        if args.action != "status":
            if str(exc) == "Not approved":
                notify(issue, utc(), "DECLINED", "No approval recorded. Forecast remains unpublished.")
            else:
                reason = str(exc)[:140] if isinstance(exc, ValueError) else type(exc).__name__
                if isinstance(exc, subprocess.CalledProcessError):
                    reason = "Copernicus retrieval failed. Check connectivity, login and product availability"
                notify(issue, utc(), "BLOCKED", f"{reason}. Check daily_forecast.py status and local run logs.")
        raise


def run(issue, action):
    if action == "status":
        print("Configured automatic policy:", configured_policy() if auto_enabled() else "disabled")
    parent = RUNS / str(issue)
    parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(DB.as_uri()+"?mode=rw", uri=True)) as db:
        if exists(db, issue):
            print(issue, "already archived. Skipping.")
            if action == "status":
                row = db.execute("SELECT audit_json FROM live_reviews WHERE issue=?", (str(issue),)).fetchone()
                if row:
                    audit = json.loads(row[0])
                    result = audit["screening"]
                    print("Automatic" if audit["automatic"] else "Manual", result["policy"],
                          result["decision"], *result["reasons"])
            return
        pending = sorted(parent.glob("*/review.json"))
        if pending:
            folder = pending[-1].parent
            if action == "status":
                print("Pending review:", folder)
                print(assess(db, issue, folder, json.loads((folder / "review.json").read_bytes())))
            elif action == "review":
                process(db, issue, folder, manual=True)
            else:
                print("Existing snapshot retained for manual review:", folder)
            return
        if action != "fetch":
            failures = sorted(parent.glob("*/failed.json"))
            if failures:
                print("Last failure:", failures[-1].read_text(encoding="utf8"))
                print("Check", failures[-1].parent / "retrieval.log")
            else:
                print("No completed retrieval for", issue)
            return
        folder = parent / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        folder.mkdir()
        notify(issue, folder.name, "STARTED", "Retrieval started.")
        try:
            with (folder / "retrieval.log").open("x", encoding="utf8") as stream:
                subprocess.run([str(WORKER), str(Path(__file__).with_name("copernicus_worker.py")),
                                "--folder", str(folder)], stdin=subprocess.DEVNULL, stdout=stream,
                               stderr=subprocess.STDOUT, timeout=3600, check=True)
            review, _ = review_data(folder, issue)
            require(today() == issue, "Expired retrieval")
            save(folder / "review.json", review)
            process(db, issue, folder)
            validate_previous(db, issue, folder)
        except Exception as exc:
            save(folder / "failed.json", dict(at=utc(), failure=type(exc).__name__, message=str(exc)))
            raise


if __name__ == "__main__":
    main()
