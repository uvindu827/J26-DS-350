"""Persistent notification outbox independent of FastAPI and the forecast DB."""
from contextlib import closing
from datetime import datetime, timezone
from email.message import EmailMessage
import json
import os
from pathlib import Path
import smtplib
import sqlite3
import ssl
import subprocess
import time

BACKEND = Path(__file__).resolve().parents[2]
DB = BACKEND / "data/notifications.db"
CONFIG = BACKEND / "data/automation/mail.json"


def connect():
    db = sqlite3.connect(DB, timeout=15)
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE IF NOT EXISTS notifications(
          id INTEGER PRIMARY KEY, issue TEXT, snapshot TEXT, created TEXT,
          status TEXT, message TEXT, details TEXT, UNIQUE(issue,snapshot,status));
        CREATE TABLE IF NOT EXISTS deliveries(
          event INTEGER, channel TEXT, state TEXT, attempts INTEGER DEFAULT 0,
          next_try INTEGER DEFAULT 0, error TEXT, sent TEXT, PRIMARY KEY(event,channel));
        CREATE INDEX IF NOT EXISTS queue ON deliveries(state,next_try);
    """)
    return db


def windows(message):
    subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-File", str(BACKEND/"show_alert.ps1")],
                   env={**os.environ, "FISHGUARD_ALERT": message}, check=True, timeout=25,
                   capture_output=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def email(message):
    cfg = json.loads(CONFIG.read_text(encoding="utf-8-sig"))
    # Windows DPAPI protects the password for the scheduling user. Never pass it on the command line.
    cmd = ("$ErrorActionPreference='Stop'; $s=ConvertTo-SecureString $env:FG_CIPHER; "
           "$p=[Net.NetworkCredential]::new('', $s).Password; "
           "[Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p)))")
    import base64
    response = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd],
                              env={**os.environ, "FG_CIPHER": cfg["cipher"]}, capture_output=True,
                              check=True, timeout=15, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    password = base64.b64decode(response.stdout, validate=True).decode()
    mail = EmailMessage()
    mail["From"], mail["To"] = cfg["sender"], cfg["recipient"]
    mail["Subject"] = "FishGuard AI | " + message.split(" - ")[0]
    mail.set_content(message)
    context = ssl.create_default_context()
    port = int(cfg["port"])
    server = (smtplib.SMTP_SSL(cfg["host"], port, timeout=15, context=context) if port == 465
              else smtplib.SMTP(cfg["host"], port, timeout=15))
    with server:
        if port != 465:
            server.starttls(context=context)
        server.login(cfg["sender"], password)
        server.send_message(mail)


def now():
    return datetime.now(timezone.utc).isoformat()


def record(issue, snapshot, status, message, details=None, channels=()):
    with closing(connect()) as db, db:
        db.execute("INSERT OR IGNORE INTO notifications(issue,snapshot,created,status,message,details) VALUES(?,?,?,?,?,?)",
                   (str(issue),snapshot,now(),status,message,json.dumps(details or {}, allow_nan=False)))
        event = db.execute("SELECT id FROM notifications WHERE issue=? AND snapshot=? AND status=?",
                           (str(issue),snapshot,status)).fetchone()[0]
        if status == "PUBLISHED":
            db.execute("""UPDATE deliveries SET state='resolved' WHERE state='pending' AND event IN
                        (SELECT id FROM notifications WHERE issue=? AND status IN ('REVIEW','BLOCKED'))""", (str(issue),))
        for channel in channels:
            db.execute("INSERT OR IGNORE INTO deliveries(event,channel,state) VALUES(?,?,'pending')", (event,channel))
    return event


def deliver(event=None):
    with closing(connect()) as db:
        pending = db.execute("""SELECT d.*, n.issue,n.message,n.status FROM deliveries d
            JOIN notifications n ON n.id=d.event WHERE state='pending' AND next_try<=?
            AND (? IS NULL OR event=?) ORDER BY event LIMIT 30""", (time.time(), event, event)).fetchall()
        for row in pending:
            key = (row["event"],row["channel"])
            with db:
                if not db.execute("""UPDATE deliveries SET next_try=?, attempts=attempts+1
                    WHERE event=? AND channel=? AND state='pending' AND next_try<=?""",
                    (time.time()+300, *key, time.time())).rowcount:
                    continue
            text = f"{row['status']} {row['issue']} - {row['message']}"
            try:
                (windows if row["channel"] == "windows" else email)(text)
            except Exception as exc:
                error = "Email setup required" if row["channel"] == "email" and not CONFIG.exists() else type(exc).__name__
                with db:
                    db.execute("UPDATE deliveries SET next_try=?, error=? WHERE event=? AND channel=?",
                               (time.time()+900, error, *key))
            else:
                with db:
                    db.execute("UPDATE deliveries SET state='submitted',sent=?,error=NULL WHERE event=? AND channel=?",
                               (now(), *key))


def history(limit=20):
    with closing(connect()) as db:
        items = []
        for row in db.execute("SELECT id,issue,snapshot,created,status,message FROM notifications ORDER BY id DESC LIMIT ?", (limit,)):
            deliveries = db.execute("SELECT channel,state,attempts,error,sent FROM deliveries WHERE event=?", (row["id"],))
            items.append(dict(row, deliveries=[dict(d) for d in deliveries]))
        return items
