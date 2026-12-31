"""Read-only views of the verified research archive."""
import json
import sqlite3
from collections import Counter
from contextlib import closing
from datetime import date
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query

router = APIRouter(prefix="/api/research", tags=["Research archive"])


DB = Path(__file__).resolve().parents[3] / "data" / "marine_research.db"
Mode = Literal["historical_conditional_simulation", "prospective_operational"]
OP = "prospective_operational"


def last_job():
    """Return only the latest issue's lifecycle state, never private alert text."""
    from app.services.notifications import DB as events
    if not events.is_file():
        return None
    try:
        with closing(sqlite3.connect(events.as_uri()+"?mode=ro", uri=True, timeout=1)) as db:
            row = db.execute("""SELECT issue,status FROM notifications
                WHERE status IN ('STARTED','SCREENED','PUBLISHED','REVIEW','BLOCKED','DECLINED')
                ORDER BY issue DESC,id DESC LIMIT 1""").fetchone()
            if not row:
                return None
            validation = db.execute("""SELECT status FROM notifications WHERE issue=?
                AND status IN ('VALIDATED','VALIDATION_FAILED') ORDER BY id DESC LIMIT 1""",
                                    (row[0],)).fetchone()
            return dict(issue=row[0], status=row[1], validation=validation[0] if validation else None)
    except sqlite3.Error:
        return None


@router.get("/publication")
def publication(issue_date: date):
    """Separate the selected publication's recorded decision from later job events."""
    if not DB.is_file():
        raise HTTPException(503, "Research archive unavailable")
    with closing(sqlite3.connect(DB.as_uri()+"?mode=ro", uri=True)) as db:
        horizons = db.execute("""SELECT forecast_horizon, count(*), count(DISTINCT location_id)
            FROM forecasts WHERE forecast_mode=? AND issue_date=?
            GROUP BY forecast_horizon ORDER BY forecast_horizon""", (OP, str(issue_date))).fetchall()
        if not horizons:
            raise HTTPException(404, "No operational publication for this date")
        review = None
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='live_reviews'").fetchone():
            row = db.execute("SELECT audit_json FROM live_reviews WHERE issue=?", (str(issue_date),)).fetchone()
            if row:
                audit = json.loads(row[0])
                result = audit["screening"]
                review = dict(automatic=audit["automatic"], approved_utc=audit["approved_utc"],
                              policy=result["policy"], decision=result["decision"],
                              reasons=result.get("reasons", []))
    return dict(issue=str(issue_date), complete=horizons == [(1,34,34),(2,34,34),(3,34,34)],
                review=review, latest_job=last_job())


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


@router.get("/forecasts/dashboard")
def dashboard(view: Literal["latest", "archive"]):
    """Split complete issues before ranking targets, so overlapping leads remain accessible."""
    points = rows("""
        WITH grids AS (
            SELECT forecast_mode,issue_date,target_date,forecast_horizon
            FROM forecasts
            WHERE forecast_horizon BETWEEN 1 AND 3
              AND target_date=date(issue_date,'+'||forecast_horizon||' days')
            GROUP BY forecast_mode,issue_date,target_date,forecast_horizon
            HAVING count(*)=34 AND count(DISTINCT location_id)=34
        ), complete AS (
            SELECT forecast_mode,issue_date FROM grids
            GROUP BY forecast_mode,issue_date HAVING count(*)=3
        ), latest AS (
            SELECT max(issue_date) AS newest FROM complete WHERE forecast_mode=?
        ), ranked AS (
            SELECT grids.*, row_number() OVER (
                PARTITION BY target_date ORDER BY issue_date DESC, forecast_mode DESC
            ) AS priority
            FROM grids JOIN complete USING(forecast_mode,issue_date) CROSS JOIN latest
            WHERE (forecast_mode=? AND issue_date IS newest)=?
        )
        SELECT forecast_mode,issue_date,forecast_horizon,target_date,location_id,latitude,longitude,
               predicted_chl,productivity_category,lower_chl,upper_chl,actual_chl_reference,prediction_type
        FROM ranked JOIN forecasts USING(forecast_mode,issue_date,forecast_horizon,target_date)
        WHERE priority=1 ORDER BY target_date,location_id
    """, (OP, OP, int(view=="latest")))
    attach_references([p for p in points if p["forecast_mode"]==OP])
    frames = {}
    for p in points:
        target = p["target_date"]
        mode, issue, day = p.pop("forecast_mode"), p.pop("issue_date"), p.pop("forecast_horizon")
        backfill = p.pop("prediction_type")=="retrospective_backfill"
        if target not in frames:
            frames[target] = dict(target=target, mode=mode, issue=issue, day=day, backfill=backfill, points=[])
        frames[target]["points"].append(p)
    return list(frames.values())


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
