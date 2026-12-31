"""Private operational queries and manual review. Never schedule retrieval from HTTP."""
from contextlib import closing
from datetime import datetime
from hashlib import sha256
import json
import sqlite3

import daily_forecast as job
from app.services import notifications as alerts


def local_time(value):
    if not value:
        return "—"
    return datetime.fromisoformat(value).astimezone(job.ZONE).strftime("%d %b %Y · %H:%M:%S")


def read(path):
    db = sqlite3.connect(path.as_uri()+"?mode=ro",uri=True,timeout=5)
    db.row_factory = sqlite3.Row
    db.execute("BEGIN")
    return closing(db)


def notifications(issue=None,offset=0):
    params = (str(issue),) if issue else ()
    where = " WHERE issue=?" if issue else ""
    events = []
    with read(alerts.DB) as db:
        rows = db.execute("SELECT id,issue,created,status,message FROM notifications"+where+
                          " ORDER BY id DESC LIMIT 51 OFFSET ?",(*params,offset)).fetchall()
        for row in rows[:50]:
            deliveries = db.execute("SELECT channel,state,attempts,sent FROM deliveries WHERE event=?",
                                    (row["id"],)).fetchall()
            events.append(dict(row,deliveries=deliveries))
    return dict(events=events,issue=issue,offset=offset,more=len(rows)>50)


def publication(db,issue):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='live_reviews'").fetchone():
        return None
    row = db.execute("SELECT audit_json FROM live_reviews WHERE issue=?",(str(issue),)).fetchone()
    return json.loads(row[0]) if row else None


def current(issue):
    parent = job.RUNS/str(issue)
    folders = sorted(p for p in parent.glob("*") if p.is_dir())
    if not folders:
        return None
    folder = folders[-1]
    if (folder/"failed.json").exists() or not (folder/"review.json").is_file():
        return None
    with read(alerts.DB) as db:
        event = db.execute("""SELECT status,snapshot FROM notifications WHERE issue=? AND
            status IN ('STARTED','REVIEW','BLOCKED','PUBLISHED') ORDER BY id DESC LIMIT 1""",
            (str(issue),)).fetchone()
    if event and event["status"]=="REVIEW" and event["snapshot"]==folder.name:
        return folder
    return None


def overview():
    issue = job.today()
    events = notifications(issue)["events"]
    with read(job.DB) as db:
        latest = db.execute("SELECT max(issue_date) FROM forecasts WHERE forecast_mode=?",(job.MODE,)).fetchone()[0]
        published = job.exists(db,issue)
        audit = publication(db,issue)
        summary = targets(db,latest)
        total = db.execute("SELECT count(DISTINCT issue_date) FROM forecasts WHERE forecast_mode=?",(job.MODE,)).fetchone()[0]
    lifecycle = next((e["status"] for e in events if e["status"] in ("STARTED","BLOCKED","REVIEW","SCREENED")),None)
    pending = not published and current(issue) is not None
    status = ("Published" if published else "Review needed" if pending else
              {"STARTED":"Retrieval started","SCREENED":"Screened","BLOCKED":"Blocked","REVIEW":"Check snapshot"}
              .get(lifecycle,"No run recorded"))
    return dict(issue=issue,latest=latest,status=status,pending=pending,audit=audit,targets=summary,
                events=events[:6],total=total,policy=job.configured_policy() or "Manual only",
                checked=job.utc(),validation=next((e["status"] for e in events if e["status"] in
                    ("VALIDATED","VALIDATION_FAILED")), "Pending"))


def targets(db,issue):
    return db.execute("""SELECT target_date,forecast_horizon,count(*) AS cells,
        avg(predicted_chl) AS mean,min(predicted_chl) AS low,max(predicted_chl) AS high,
        sum(productivity_category='Low') AS low_count,sum(productivity_category='Medium') AS medium_count,
        sum(productivity_category='High') AS high_count FROM forecasts
        WHERE forecast_mode=? AND issue_date=? GROUP BY target_date,forecast_horizon ORDER BY target_date""",
        (job.MODE,str(issue))).fetchall()


def history(issue):
    with read(job.DB) as db:
        issues = db.execute("""SELECT issue_date,count(*) AS cells,min(target_date) AS first,max(target_date) AS last
            FROM forecasts WHERE forecast_mode=? GROUP BY issue_date ORDER BY issue_date DESC""",(job.MODE,)).fetchall()
        if issue is None:
            audits = {}
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='live_reviews'").fetchone():
                audits = {r[0]:json.loads(r[1]) for r in db.execute("SELECT issue,audit_json FROM live_reviews")}
            return dict(issues=issues,audits=audits)
        audit = publication(db,issue)
        points = db.execute("""SELECT target_date, location_id,latitude,longitude,predicted_chl,productivity_category,
            lower_chl,upper_chl,dominant_group FROM forecasts WHERE forecast_mode=? AND issue_date=?
            ORDER BY target_date,location_id""",(job.MODE,str(issue))).fetchall()
        summary = targets(db,issue)
        counts = [db.execute(f"SELECT count(*) FROM {table} WHERE forecast_mode=? AND issue_date=?",
                             (job.MODE,str(issue))).fetchone()[0] for table in ("shap_values","explanations")]
    evidence = {}
    if audit:
        path = job.RUNS/str(issue)/audit["snapshot"]/"review.json"
        if path.is_file() and job.sha(path)==audit["review_sha256"]:
            evidence = json.loads(path.read_bytes())["evidence"]
    return dict(issue=issue,audit=audit,points=points,targets=summary,counts=counts,
                evidence=evidence,screen=audit["screening"] if audit else None)


def inspect_pending(db,issue,folder):
    job.require(issue==job.today() and folder and not job.exists(db,issue),"Not pending")
    path = folder/"review.json"
    saved = path.read_bytes()
    pairs = {}
    review,_ = job.review_data(folder,issue,pairs)
    job.require(json.loads(saved)==json.loads(json.dumps(review)),"Changed evidence")
    screen = job.assess(db,issue,folder,review,pairs)
    digest = sha256(saved).hexdigest()
    ticket = sha256(json.dumps([str(issue),folder.name,digest,screen,job.LIMITS,job.configured_policy()],
                               sort_keys=True,allow_nan=False).encode()).hexdigest()
    return review["evidence"],screen,digest,ticket


def review():
    issue = job.today()
    with read(job.DB) as db:
        if job.exists(db,issue):
            return dict(issue=issue,message="Already published. The decision is recorded in forecast history.")
        folder = current(issue)
        if not folder:
            return dict(issue=issue,message="No eligible pending review today. Check notifications for retrieval or integrity failures.")
        try:
            evidence,screen,_,ticket = inspect_pending(db,issue,folder)
        except Exception:
            return dict(issue=issue,message="Snapshot verification failed. Publication is blocked. Inspect the local retrieval logs.")
    return dict(issue=issue,snapshot=folder.name,evidence=evidence,screen=screen,
                ticket=ticket,limitations=job.LIMITS)


def approve(ticket,reviewer,rationale,account):
    issue = job.today()
    folder = current(issue)
    with closing(sqlite3.connect(job.DB.as_uri()+"?mode=rw",uri=True)) as db:
        _,screen,digest,expected = inspect_pending(db,issue,folder)
        job.require(ticket==expected and folder==current(issue),"Reopen review")
        job.publish(db,issue,folder,expected=screen,admin_review=(reviewer,rationale,account,digest))
    job.notify(issue,folder.name,"PUBLISHED","102 forecasts published after manual review. "+screen["decision"],screen)
    return issue
