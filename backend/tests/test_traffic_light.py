"""Offline screening and publication checks. No live DB writes or alert delivery."""
import json
import sqlite3
import unittest
from contextlib import closing
from datetime import date, timedelta
from unittest.mock import patch

import numpy as np

import daily_forecast as job
from app.services.scientific_validation import VERSIONS
from app.services.traffic_light import screen


class Screening(unittest.TestCase):
    def setUp(self):
        self.metrics = dict(paired_count=1224, pearson=.942, category_agreement_percentage=92.5,
                            mae=.012, rmse=.035, maximum_absolute_difference=.74)
        self.e = dict(issue="2026-12-30", locations=34, environmental_values=8160,
                      gap_dates=[1, 2], targets=[1, 2, 3], metrics=self.metrics,
                      windows={k:dict(version=v, part="default") for k,v in VERSIONS.items()})
        self.days = [str(date(2026, 11, 16)+timedelta(days=i)) for i in range(36)]
        self.pairs = {d:np.full((2,34),.30) for d in self.days}
        self.old = {d:self.pairs[d].copy() for d in self.days[:-1]}
        self.previous = dict(issue="2026-12-29",metrics=self.metrics.copy())

    def decide(self):
        return screen(self.e, self.pairs, (self.previous,self.old))

    def test_green_amber_thresholds(self):
        self.assertEqual(self.decide()["decision"], "GREEN")
        self.metrics.update(pearson=.935,category_agreement_percentage=91)
        self.assertEqual(self.decide()["decision"], "AMBER")
        for k,v in dict(pearson=.929,category_agreement_percentage=89.99,mae=.0142,
                        rmse=.039,maximum_absolute_difference=.75).items():
            with self.subTest(k=k), patch.dict(self.metrics,{k:v}):
                self.assertEqual(self.decide()["decision"], "RED")
        self.previous["metrics"]["pearson"] = .96
        self.assertEqual(self.decide()["decision"], "RED")

    def test_new_and_revised(self):
        self.pairs[self.days[-1]][0,0] = .65
        self.assertEqual(self.decide()["decision"], "RED")
        self.pairs[self.days[-1]][0,0] = .30
        self.pairs[self.days[0]][0,0] = .31
        result = self.decide()
        self.assertEqual(result["decision"], "AMBER")
        self.assertEqual(result["revised_dates"], [self.days[0]])
        self.pairs[self.days[0]][0,0] = .99
        self.assertEqual(self.decide()["decision"], "RED")

    def test_red_even_when_aggregate_passes(self):
        self.pairs[self.days[-1]][0,:17] = .21
        self.assertEqual(self.decide()["decision"], "RED")
        for day in self.days[-7:]:
            self.pairs[day][0,:] = .335
        self.assertIn("Elevated MAE", self.decide()["blocks"][0])

    def test_missing_prior_gap_version_and_invalid(self):
        self.assertEqual(screen(self.e,self.pairs,None)["decision"], "RED")
        with patch.dict(self.previous,issue="2026-12-20"):
            self.assertEqual(self.decide()["decision"], "RED")
        with patch.dict(self.e,gap_dates=[1,2,3]):
            self.assertEqual(self.decide()["decision"], "RED")
        with patch.dict(self.e["windows"]["sst"],version="unknown"):
            self.assertEqual(self.decide()["decision"], "RED")
        with patch.dict(self.e,locations=33), self.assertRaises(ValueError):
            self.decide()
        self.pairs[self.days[-1]][0,0] = np.nan
        with self.assertRaises(ValueError):
            self.decide()

    def test_red_routes_alerts_without_publication(self):
        self.metrics["pearson"] = .7
        result = self.decide()
        with patch.object(job,"assess",return_value=result), patch.object(job,"publish") as publish, \
             patch.object(job.alerts,"record",return_value=1) as record, patch.object(job.alerts,"deliver") as send, \
             patch.object(job.Path,"read_bytes",return_value=b'{"evidence":{}}'):
            job.process(None,date(2026,12,30),job.BASE)
            publish.assert_not_called()
            self.assertEqual(record.call_args.args[2],"REVIEW")
            self.assertEqual(record.call_args.args[-1],("windows","email"))
            send.assert_called_once_with(1)

    @unittest.skipUnless((job.RUNS/"2026-12-30").exists(), "Archived snapshots unavailable")
    def test_amber_in_memory(self):
        self.publish_in_memory(date(2026,12,30), "AMBER", 99)

    @unittest.skipUnless((job.RUNS/"2026-12-25").exists(), "Archived snapshots unavailable")
    def test_green_in_memory(self):
        self.publish_in_memory(date(2026,12,25), "GREEN", 78)

    def publish_in_memory(self, issue, expected, disagreements):
        with closing(sqlite3.connect(":memory:")) as db, closing(sqlite3.connect(
                job.DB.as_uri()+"?mode=ro",uri=True)) as source:
            for table in ("forecasts","explanations","shap_values","live_reviews"):
                db.execute(source.execute("SELECT sql FROM sqlite_master WHERE name=?", (table,)).fetchone()[0])
            db.execute("INSERT INTO live_reviews VALUES (?,?)",source.execute(
                "SELECT * FROM live_reviews WHERE issue=?", (str(issue-timedelta(days=1)),)).fetchone())
            db.commit()
            folder = next((job.RUNS/str(issue)).glob("*/review.json")).parent
            with patch.object(job,"configured_policy",return_value=job.V2), \
                 patch.object(job,"today",return_value=issue), patch.object(job.alerts,"record") as events, \
                 patch.object(job.alerts,"deliver") as send, patch("builtins.input",side_effect=AssertionError):
                job.process(db,issue,folder)
                send.assert_not_called()
                self.assertEqual(events.call_args.args[2],"PUBLISHED")
            audit = json.loads(db.execute("SELECT audit_json FROM live_reviews WHERE issue=?",(str(issue),)).fetchone()[0])
            self.assertTrue(audit["automatic"])
            self.assertEqual(audit["screening"]["decision"],expected)
            self.assertEqual(audit["screening"]["unchanged_disagreements"],disagreements)
            for table in ("forecasts","shap_values","explanations"):
                self.assertEqual(db.execute("SELECT count(*) FROM "+table).fetchone()[0],102)
