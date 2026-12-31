"""Admin workflow tests. Only temporary databases receive writes."""
from contextlib import closing
from datetime import date
import json
from pathlib import Path
import re
import secrets
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
import admin
from app.services import admin_operations as ops

job = ops.job
ISSUE = date(2026,12,31)


class AdminTests(unittest.TestCase):
    def setUp(self):
        password = secrets.token_urlsafe()
        salt = secrets.token_hex(16)
        self.credentials = dict(username="tester",salt=salt,digest=admin.password_hash(password,salt))
        self.client = TestClient(admin.create_app(self.credentials),base_url=admin.ORIGIN,
                                 client=("127.0.0.1",52111),headers={"Origin":admin.ORIGIN})
        self.login = dict(username="tester",password=password)

    def authenticate(self):
        page = self.client.post("/login",data=self.login)
        self.assertIn("Daily forecast",page.text)
        return re.search('name="csrf" value="([^"]+)"',page.text)[1]

    def test_access(self):
        from app.main import app
        self.assertEqual(TestClient(app).get("/api/research/notifications").status_code,404)
        for path in ["/","/notifications","/history","/review"]:
            self.assertEqual(self.client.get(path).url.path,"/login")
        self.assertEqual(self.client.get("/",headers={"Host":"example.invalid"}).status_code,403)
        self.assertEqual(self.client.post("/login",data=self.login,headers={"Origin":"http://localhost:8081"}).status_code,403)
        for _ in range(5):
            self.assertIn("Incorrect",self.client.post("/login",data=dict(username="tester",password="wrong")).text)
        self.assertIn("Too many",self.client.post("/login",data=self.login).text)

    def test_setup(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"admin.json"
            password = secrets.token_urlsafe()
            with patch.object(admin,"CREDENTIALS",path),patch("builtins.input",return_value="local"),patch.object(admin,"getpass",return_value=password):
                admin.configure()
            self.assertNotIn(password,path.read_text())
            data = json.loads(path.read_bytes())
            self.assertEqual(admin.password_hash(password,data["salt"]),data["digest"])

    @unittest.skipUnless((job.RUNS/str(ISSUE)).exists(),"December 31 archive required")
    def test_manual(self):
        with tempfile.TemporaryDirectory() as temp:
            data = Path(temp)/"forecast.db"
            alerts = Path(temp)/"alerts.db"
            for original,copy in [(job.DB,data),(ops.alerts.DB,alerts)]:
                with closing(sqlite3.connect(original.as_uri()+"?mode=ro",uri=True)) as source, closing(sqlite3.connect(copy)) as target:
                    source.backup(target)
            with closing(sqlite3.connect(data)) as db, db:
                for table in ["forecasts","shap_values","explanations"]:
                    db.execute(f"DELETE FROM {table} WHERE forecast_mode=? AND issue_date=?",(job.MODE,str(ISSUE)))
                db.execute("DELETE FROM live_reviews WHERE issue=?",(str(ISSUE),))
            with closing(sqlite3.connect(alerts)) as db, db:
                db.execute("DELETE FROM notifications WHERE issue=? AND status='PUBLISHED'",(str(ISSUE),))
            with patch.object(job,"DB",data),patch.object(ops.alerts,"DB",alerts),patch.object(job,"today",return_value=ISSUE),patch.object(job,"configured_policy",return_value=job.V2),patch.object(ops.alerts,"deliver") as delivery:
                csrf = self.authenticate()
                c = self.client
                self.assertIn("Review needed",c.get("/").text)
                self.assertIn("submitted",c.get("/notifications").text)
                self.assertIn("2026-12-30",c.get("/history").text)
                review = c.get("/review")
                self.assertIn("RED",review.text)
                ticket = re.search('name="ticket" value="([^"]+)"',review.text)[1]
                form = dict(csrf=csrf,ticket=ticket,reviewer="Offline fixture",rationale="Offline test <script>",
                            confirm="APPROVE",acknowledge="yes")
                self.assertEqual(c.post("/approve",data={**form,"csrf":"bad"}).status_code,403)
                for k in ["confirm","rationale","reviewer","acknowledge"]:
                    self.assertIn("Review interrupted",c.post("/approve",data={**form,k:""}).text)
                self.assertIn("Review interrupted",c.post("/approve",data={**form,"ticket":"old"}).text)
                with patch.object(job,"today",return_value=date(2027,1,1)):
                    self.assertIn("Review interrupted",c.post("/approve",data=form).text)
                with closing(sqlite3.connect(data)) as db:
                    self.assertFalse(job.exists(db,ISSUE))
                page = c.post("/approve",data=form)
                self.assertIn("Offline test &lt;script&gt;",page.text)
                self.assertIn("102 predictions",page.text)
                self.assertIn("Already published",c.get("/review").text)
                self.assertIn("Review interrupted",c.post("/approve",data=form).text)
                with closing(sqlite3.connect(data)) as db:
                    audit = ops.publication(db,ISSUE)
                    self.assertEqual(audit["admin_account"],"tester")
                    self.assertEqual(audit["screening"]["decision"],"RED")
                    self.assertFalse(audit["automatic"])
                    for table in ["forecasts","shap_values","explanations"]:
                        self.assertEqual(db.execute(f"SELECT count(*) FROM {table} WHERE issue_date=?",(str(ISSUE),)).fetchone()[0],102)
                delivery.assert_not_called()
                c.post("/logout",data=dict(csrf=csrf))
                self.assertEqual(c.get("/history").url.path,"/login")
