"""Read-only views of the verified research archive."""
import sqlite3
from collections import Counter
from contextlib import closing
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query

router = APIRouter(prefix="/api/research", tags=["Research archive"])


@router.get("/notifications")
def notifications(limit: int = Query(default=20, ge=1, le=100)):
    from app.services.notifications import history
    return history(limit)


DB = Path(__file__).resolve().parents[3] / "data" / "marine_research.db"
Mode = Literal["historical_conditional_simulation", "prospective_operational"]
OP = "prospective_operational"


@router.get("/validation")
def validation(through: date | None = None):
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    from prospective import summary
    cutoff = through or datetime.now(ZoneInfo("Asia/Colombo")).date() - timedelta(days=1)
    if not DB.is_file():
        raise HTTPException(503, "Archive unavailable")
    with closing(sqlite3.connect(DB.as_uri() + "?mode=ro", uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='prospective_matches'").fetchone():
            raise HTTPException(503, "No validation run yet")
        return summary(db, cutoff)


FIELDS = """forecast_mode, issue_date, target_date, location_id, forecast_horizon,
latitude, longitude, predicted_chl, chl_unit, productivity_category,
actual_chl_reference, reference_source, lower_chl, upper_chl, uncertainty_status,
forecast_run_id, model_sha256, effective_lead_days, possible_categories"""
WHERE = " FROM forecasts WHERE forecast_mode=? AND issue_date=? AND forecast_horizon=?"
KEY = "forecast_mode,issue_date,target_date,location_id,forecast_horizon"


def rows(sql, args=()):
    if not DB.is_file():
        raise HTTPException(503, "Research archive unavailable. Run import_research.py.")
    with closing(sqlite3.connect(DB.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        result = [dict(row) for row in db.execute(sql, args)]
    if not result:
        raise HTTPException(404, "No matching archived forecast")
    return result


@router.get("/locations")
def locations():
    return rows("SELECT * FROM locations ORDER BY location_id")


@router.get("/forecasts/issues")
def issues(mode: Mode):
    return [r["issue_date"] for r in rows(
        "SELECT DISTINCT issue_date FROM forecasts WHERE forecast_mode=? ORDER BY issue_date DESC",
        (mode,))]


@router.get("/visualization/3d")
@router.get("/forecasts/frame")
def frame(mode: Mode, issue_date: date, horizon: int = Query(ge=1, le=3)):
    """Return observed grid coordinates and forecast values, without interpolation."""
    points = rows("SELECT " + FIELDS + WHERE + " ORDER BY location_id",
                  (mode, str(issue_date), horizon))
    if mode == OP:
        attach_references(points, str(issue_date), horizon)
    return points


def attach_references(points, issue=None, horizon=None):
    by_key = {(p["issue_date"], p["forecast_horizon"], p["location_id"], p["target_date"]): p
              for p in points}
    with closing(sqlite3.connect(DB.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        available = db.execute("SELECT 1 FROM sqlite_master WHERE type='view' AND name='prospective_matches'").fetchone()
        for point in points:
            point["references"] = [] if available else None
        if available:
            sql = """SELECT issue_date,forecast_horizon,location_id,target_date,product,version,
                     reference_chl,reference_category,signed_error FROM prospective_matches"""
            if issue:
                sql += " WHERE issue_date=? AND forecast_horizon=?"
            for row in db.execute(sql + " ORDER BY product,version", (issue, horizon) if issue else ()):
                point = by_key.get(row[:4])
                if point is not None:
                    point["references"].append(dict(zip(row.keys()[2:], row[2:])))


@router.get("/forecasts/timeline")
def timeline(mode: Mode):
    """One complete grid per target date, using the latest available issuance."""
    points = rows("""WITH ranked AS (
        SELECT issue_date, forecast_horizon, target_date,
               row_number() OVER (PARTITION BY target_date ORDER BY issue_date DESC, forecast_horizon) AS priority
        FROM forecasts WHERE forecast_mode=?
        GROUP BY target_date, issue_date, forecast_horizon
        HAVING count(*)=34 AND count(DISTINCT location_id)=34
    )
    SELECT issue_date, forecast_horizon, target_date, location_id, latitude, longitude,
           predicted_chl, productivity_category, lower_chl, upper_chl, actual_chl_reference
    FROM forecasts JOIN ranked USING(issue_date, forecast_horizon, target_date)
    WHERE forecast_mode=? AND priority=1 ORDER BY target_date,location_id""", (mode, mode))
    if mode == OP:
        attach_references(points)
    frames = {}
    for p in points:
        issue, day = p.pop("issue_date"), p.pop("forecast_horizon")
        entry = frames.setdefault(p["target_date"], dict(target=p["target_date"],
                                  issue=issue, day=day, points=[]))
        entry["points"].append(p)
    return list(frames.values())


@router.get("/productivity")
def productivity(mode: Mode, issue_date: date, horizon: int = Query(ge=1, le=3)):
    counts = Counter(r["productivity_category"] for r in frame(mode, issue_date, horizon))
    return {name: counts[name] for name in ("Low", "Medium", "High")}


@router.get("/forecasts/latest")
def latest():
    """Latest archived operational issue, never a live prediction."""
    issue = issues(OP)[0]
    return {"issue_date": issue, "archived": True, "forecasts": rows(
        "SELECT " + FIELDS + " FROM forecasts WHERE forecast_mode=? AND issue_date=? "
        "ORDER BY forecast_horizon, location_id", (OP, issue))}


@router.get("/explainability")
def explanation(mode: Mode, issue_date: date, target_date: date, location_id: str,
                horizon: int = Query(ge=1, le=3)):
    args = (mode, str(issue_date), str(target_date), location_id, horizon)
    match = " WHERE forecast_mode=? AND issue_date=? AND target_date=? AND location_id=? AND forecast_horizon=?"
    result = rows("SELECT " + FIELDS + """, base_value_log1p, Biological_shap_log1p,
        Physical_shap_log1p, Nutrient_shap_log1p, Temporal_shap_log1p, Spatial_shap_log1p,
        simple_explanation, scientific_explanation, explanation_provenance, natural_language_status
        FROM forecasts JOIN explanations USING (""" + KEY + ")" + match, args)[0]
    shap = rows("SELECT * FROM shap_values" + match, args)[0]
    result["individual_shap_log1p"] = {k: v for k, v in shap.items() if k not in KEY.split(",")}
    return result
