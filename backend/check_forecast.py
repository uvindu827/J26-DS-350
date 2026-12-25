"""Read-only verification of one published operational issue, including SHAP and explanations."""
import argparse
from contextlib import closing
from datetime import date, timedelta
import math
import sqlite3

from sync_research import DB, MODE, FEATURES, GROUPS, KEY, LOW, HIGH, require


def check_issue(db, issue):
    if issue == "latest":
        issue = db.execute("SELECT max(issue_date) FROM forecasts WHERE forecast_mode=?", (MODE,)).fetchone()[0]
    require(issue is not None, "No operational issues")
    issued = date.fromisoformat(issue)
    locations = {r[0]: tuple(r[1:]) for r in db.execute("SELECT location_id,latitude,longitude FROM locations")}
    require(len(locations) == 34, "Location count")
    for table in ("forecasts", "shap_values", "explanations"):
        count = db.execute(f"SELECT count(*) FROM {table} WHERE forecast_mode=? AND issue_date=?",
                           (MODE, issue)).fetchone()[0]
        require(count == 102, f"{issue}: {count}/102 rows in {table}")
    join = ",".join(KEY)
    cursor = db.execute(f"""SELECT * FROM forecasts JOIN explanations USING ({join})
        JOIN shap_values USING ({join}) WHERE forecast_mode=? AND issue_date=?
        ORDER BY forecast_horizon, location_id""", (MODE, issue))
    cursor.row_factory = sqlite3.Row
    seen, result = set(), {}
    for r in cursor:
        h, loc = r["forecast_horizon"], r["location_id"]
        require(h in (1,2,3) and (loc,h) not in seen, "Duplicate or invalid horizon")
        seen.add((loc,h))
        require(locations.get(loc) == (r["latitude"],r["longitude"]), "Coordinate mismatch")
        require(r["target_date"] == str(issued + timedelta(days=h)), "Target mismatch")
        chl = r["predicted_chl"]
        require(math.isfinite(chl) and 0 <= r["lower_chl"] <= chl <= r["upper_chl"] < math.inf, "Interval")
        category = "Low" if chl < LOW else "High" if chl > HIGH else "Medium"
        require(category == r["productivity_category"] and r["chl_unit"] == "mg/m3", "Category or units")
        require(r["simple_explanation"] and r["scientific_explanation"], "Missing explanation")
        for names in (FEATURES, [g + "_shap_log1p" for g in GROUPS]):
            value = math.expm1(r["base_value_log1p"] + math.fsum(r[k] for k in names))
            require(abs(value - chl) < 5e-6, "SHAP mismatch")
        summary = result.setdefault(h, dict(target=r["target_date"], Low=0, Medium=0, High=0))
        summary[category] += 1
    require(len(seen) == 102, "Incomplete five-key join")
    return issue, result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("issue", nargs="?", default="latest", help="YYYY-MM-DD or latest")
    args = parser.parse_args()
    with closing(sqlite3.connect(DB.as_uri()+"?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        issue, summary = check_issue(db, args.issue)
        print(issue, "PASS: 102 forecasts, 102 SHAP rows, 102 explanations")
        for h, counts in summary.items():
            print("Day", h, counts)
