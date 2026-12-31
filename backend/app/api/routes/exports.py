"""Bounded, read-only research snapshots. All files in a bundle share one transaction."""
from contextlib import contextmanager, closing
from datetime import date, datetime, timezone, timedelta
from hashlib import sha256
from io import BytesIO
import json
import sqlite3
from typing import Literal
from zipfile import ZipFile, ZIP_DEFLATED

import numpy as np
import pandas as pd
from fastapi import APIRouter, HTTPException, Query, Request, Response

from app.api.routes.research import DB, FIELDS, KEY, Mode, OP
from app.services.forecast_service import HISTORY

router = APIRouter(prefix="/api/research/exports", tags=["Research exports"])


@contextmanager
def snapshot(path):
    if not path.is_file():
        raise HTTPException(503, "Archive unavailable")
    with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        yield db


def bundle(request, name, tables, **methods):
    manifest = dict(schema="fishguard-1", created_utc=datetime.now(timezone.utc).isoformat(),
                    request=request.url.path, parameters=dict(request.query_params),
                    software=dict(pandas=pd.__version__, numpy=np.__version__),
                    units=dict(chl="mg/m³", sst="°C", sss="10⁻³", nutrients="mmol/m³",
                               coordinates="decimal degrees", shap="log1p(CHL)"),
                    notes="UTF-8 CSV. Blank means unavailable. Reference CHL is not verified in-situ ground truth. IDs are grid-specific.",
                    methods=methods, files={})
    out = BytesIO()
    with ZipFile(out, "w", ZIP_DEFLATED) as archive:
        for key, frame in tables.items():
            filename = key+".csv"
            data = frame.to_csv(index=False, lineterminator="\n").encode()
            archive.writestr(filename, data)
            manifest["files"][filename] = dict(rows=len(frame), sha256=sha256(data).hexdigest())
        archive.writestr("manifest.json", json.dumps(manifest, indent=2, allow_nan=False))
    return Response(out.getvalue(), media_type="application/zip", headers={
        "Content-Disposition": f'attachment; filename="fishguard-{name}.zip"', "Cache-Control":"no-store"})


@router.get("/forecast")
def forecast(request: Request, issue: date, mode: Mode = OP):
    fields = FIELDS + """, prediction_timestamp_utc, prediction_type, archive_created_at_utc,
        reference_role, independent_observation_verified, predicted_log1p_chl, base_value_log1p,
        Biological_shap_log1p, Physical_shap_log1p, Nutrient_shap_log1p, Temporal_shap_log1p,
        Spatial_shap_log1p, low_medium_boundary, medium_high_boundary, source_checkpoint_sha256"""
    tables = {}
    with snapshot(DB) as db:
        for table, cols in [("forecasts", fields), ("shap_values", "*"), ("explanations", "*")]:
            tables[table] = pd.read_sql_query(
                f"SELECT {cols} FROM {table} WHERE forecast_mode=? AND issue_date=? ORDER BY forecast_horizon,location_id",
                db, params=(mode, issue.isoformat()))
        f = tables["forecasts"]
        if f.empty:
            raise HTTPException(404, "Unknown issue")
        keys = KEY.split(",")
        if (f.groupby("forecast_horizon").location_id.nunique().to_dict() != {1:34,2:34,3:34}
                or any(len(t) != 102 or not t[keys].equals(f[keys]) for t in tables.values())):
            raise HTTPException(409, "Incomplete or inconsistent issue")
        if mode == OP:
            tables["references"] = pd.read_sql_query(
                "SELECT * FROM prospective_matches WHERE issue_date=? ORDER BY forecast_horizon,location_id,product,version",
                db, params=(issue.isoformat(),))
    return bundle(request, issue, tables, source="marine_research.db", mode=mode, join=keys,
                  references="Operational matches are separate by product/version. Missing matches are pending or ineligible.",
                  shap="Add individual contributions to base_value_log1p. Grouped contributions summarize the same features.")


@router.get("/validation")
def validation(request: Request, through: date, horizon: int = Query(0, ge=0, le=3)):
    from prospective import metrics, LOW, HIGH
    with snapshot(DB) as db:
        pairs = pd.read_sql_query("""SELECT * FROM prospective_matches WHERE target_date<=?
            AND (?=0 OR forecast_horizon=?) ORDER BY product,version,target_date,issue_date,location_id""",
            db, params=(through.isoformat(), horizon, horizon))
        due = db.execute("""SELECT count(*) FROM forecasts WHERE forecast_mode=? AND target_date<=?
            AND (?=0 OR forecast_horizon=?)""", (OP,through.isoformat(),horizon,horizon)).fetchone()[0]
    if pairs.empty:
        raise HTTPException(404, "No eligible pairs")
    if pairs.duplicated(["product","version","issue_date","target_date","location_id","forecast_horizon"]).any():
        raise HTTPException(409, "Duplicate reference matches")
    scores = [dict(product=p, version=v, due=due, unmatched_due=due-len(group), **metrics(group))
              for (p,v), group in pairs.groupby(["product","version"])]
    return bundle(request, "validation", dict(matches=pairs, scores=pd.json_normalize(scores)),
                  source="marine_research.db/prospective_matches", horizon=horizon, medium_inclusive=[LOW,HIGH],
                  eligibility="Issued before target day in Sri Lanka and before retrieval. Horizon 0 pools all leads. Errors = prediction minus reference.")


TOWNS = ["Galle (SW)", "Galle (SW)", "Galle", "Dodanduwa", "Hikkaduwa", "Ambalangoda", "Kosgoda",
         "Bentota", "Beruwala", "Kalutara", "Wadduwa", "Panadura", "Mount Lavinia", "Colombo"]


def observations(db, where, params):
    frame = pd.read_sql_query("""SELECT date, latitude, longitude, data_split, actual_chl_mg_m3,
        predicted_chl_mg_m3, abs(predicted_chl_mg_m3-actual_chl_mg_m3) AS absolute_error_mg_m3,
        productivity_class, sst, sss, nitrate, phosphate, silicate FROM observations WHERE """
        + where + " ORDER BY date,latitude,longitude", db, params=params)
    if frame.empty:
        raise HTTPException(404, "No observations")
    row = (frame.latitude*12).round().astype(int)-70
    col = (frame.longitude*12).round().astype(int)-952
    index = row.clip(upper=6)*9 + (row-6).clip(lower=0)*6 + col+1
    frame["location_id"] = index.map("LOC_{:03}".format)
    frame["landmark"] = row.map(dict(enumerate(TOWNS)))
    frame["region"] = np.where(row<8,"Southern","Western")
    return frame


@router.get("/historical")
def historical(request: Request, day: date, ids: str = Query(pattern=r"^LOC_[0-9]{3}(,LOC_[0-9]{3}){0,101}$")):
    with snapshot(HISTORY) as db:
        frame = observations(db, "date=?", (day.isoformat(),))
    wanted = set(ids.split(","))
    if not wanted.issubset(frame.location_id):
        raise HTTPException(422, "Unknown grid cell")
    return bundle(request, day, dict(observations=frame[frame.location_id.isin(wanted)]),
                  source="history.db/observations", locations="Approximate coastal landmarks")


def trend_tables(daily, threshold):
    series = daily.set_index(pd.to_datetime(daily.date)).actual_chl_mg_m3
    monthly = series.resample("MS").agg(["mean","count"])
    x = monthly["mean"].where(monthly["count"] >= .8*monthly.index.days_in_month)
    monthly["mean"] = x
    groups = x.groupby(x.index.month)
    monthly["baseline"] = groups.transform("mean")
    monthly["baseline_years"] = groups.transform("count")
    monthly["expected"] = monthly.index.days_in_month
    delta = monthly["anomaly"] = x-monthly.baseline
    sd = monthly["baseline_sd"] = groups.transform("std")
    z = monthly["z"] = delta/sd.where(sd>0)
    monthly["flag"] = np.select([z>=threshold,z<=-threshold,z.notna()],["high","low","normal"],default="")
    monthly["rolling_12_month"] = x.rolling(12).mean()
    slope = float(np.polyfit(np.flatnonzero(delta.notna()),delta.dropna(),1)[0])*120 if delta.count()>1 else None
    return monthly.reset_index(), slope


def aggregate(daily, interval, predicted, complete):
    variables = ["chl","sst","sss","nitrate","phosphate","silicate"]
    data = daily.assign(chl=daily.predicted_chl_mg_m3 if predicted else daily.actual_chl_mg_m3).dropna(subset=["chl"])
    dates = pd.to_datetime(data.date)
    if interval == "Seasonal":
        month = dates.dt.month
        data["year"] = dates.dt.year + (month==12).astype(int)
        data["season"] = np.select([month.between(3,4),month.between(5,9),month.between(10,11)],
                                    ["Mar-Apr","May-Sep","Oct-Nov"], default="Dec-Feb")
        year = data.year
        data["expected"] = np.where(data.season=="Dec-Feb",90+((year%4==0)&(year!=2100)).astype(int),
                                    np.where(data.season=="May-Sep",153,61))
        keys = ["year","season","expected"]
    else:
        data["period"] = data.date.str.slice(0, {"Daily":10,"Monthly":7,"Yearly":4}[interval])
        data["expected"] = {"Daily":1,"Monthly":dates.dt.days_in_month,"Yearly":365+dates.dt.is_leap_year.astype(int)}[interval]
        keys = ["period","expected"]
    groups = data.groupby(keys,sort=False)
    series = groups[variables].mean().assign(days=groups.size()).reset_index()
    tables = {}
    if interval=="Seasonal":
        if complete:
            series = series[series.days==series.expected]
        seasons = series.groupby("season")
        tables["seasonal_summary"] = seasons[variables].mean().assign(years=seasons.size()).reset_index()
    if series.empty:
        raise HTTPException(404, "No matching periods")
    values = series[variables]
    valid = values.notna().astype(int)
    counts = valid.T @ valid
    correlations = values.corr(min_periods=3)
    tables["series"] = series
    tables["correlations"] = pd.DataFrame([
        dict(x=x,y=y,n=counts.loc[x,y],pearson=correlations.loc[x,y]) for x in variables for y in variables])
    return tables


@router.get("/analysis")
def analysis(request: Request, lat: float, lon: float, end: date, days: int = Query(ge=1,le=11000),
             interval: Literal["Daily","Monthly","Yearly","Seasonal","Trend"]="Daily",
             predicted: bool=False, complete: bool=False, threshold: float=Query(2,gt=0,le=10)):
    if interval=="Trend" and (predicted or end!=date(2025,12,31) or days!=10346):
        raise HTTPException(422, "Trends require full reference history")
    if end.year<1997 or end.year>2025:
        raise HTTPException(422, "Outside historical range")
    start = end-timedelta(days=days-1)
    with snapshot(HISTORY) as db:
        daily = observations(db, """(latitude,longitude) = (SELECT latitude,longitude FROM observations
            WHERE latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ? LIMIT 1)
            AND date BETWEEN ? AND ?""", (lat-1e-5,lat+1e-5,lon-1e-5,lon+1e-5,start.isoformat(),end.isoformat()))
    tables = dict(daily=daily)
    methods = dict(source="history.db/observations", chl="prediction" if predicted else "reference",
                   interval=interval, start=start.isoformat(), end=end.isoformat())
    if interval=="Trend":
        tables["monthly"], methods["slope_mg_m3_per_decade"] = trend_tables(daily,threshold)
        methods.update(threshold_sd=threshold, trend="80% monthly coverage. Calendar-month baseline and sample SD. OLS on anomalies by elapsed month.")
    else:
        tables.update(aggregate(daily,interval,predicted,complete))
        methods.update(complete_seasons=complete, aggregation="Available CHL days, unscaled means. Dec assigned to next year. Seasonal summary weights years equally. Pearson uses pairwise complete periods, minimum 3.")
    return bundle(request, interval, tables, **methods)
