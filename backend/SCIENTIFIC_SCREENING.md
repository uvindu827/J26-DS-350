# Daily scientific screening

The Windows task still runs daily_forecast.py fetch at 08:00 Sri Lanka time.
It reads the policy switch on every invocation. From backend, inspect it with

```powershell
.\.venv\Scripts\python.exe daily_forecast.py status
.\.venv\Scripts\python.exe notification_job.py history
```

The local, Git-ignored file data/automation/automatic-v1.enabled retains its
original name for compatibility. Its exact content selects conditional-screen-v2
or conditional-screen-v1. Remove the .enabled suffix to disable automatic publication.
Missing or unrecognized settings require manual approval. Restarting the API is unnecessary.
Existing published issues and pending reviews are never automatically reprocessed.

## Actions and audit

* Green publishes automatically for conditional research use.
* Amber publishes automatically with the reasons in notification history and
  live_reviews.audit_json. Inspect the SCREENED message for warnings.
* Red holds publication, queues Windows and email REVIEW alerts, and still runs
  prospective comparison when retrieval succeeded. Investigate the reasons and use
  daily_forecast.py review before local midnight only if scientifically justified.
* Integrity, coverage, nonfinite inputs or inference failures block the operation.
  BLOCKED and VALIDATION_FAILED alerts remain enabled. A failed publication rolls
  back the forecast, SHAP, explanation and approval transaction.

Raw snapshots and previous approval digests must remain available. The comparison
uses the most recent earlier published issue. Missing history, history older than
seven days, a regressed overlap end date, fewer than seven unchanged overlap days,
or more than three revised days triggers Red. A shared day counts as unchanged
only if both aligned CHL vectors are identical at all 34 locations. Any revision
rechecks the whole day. Newly overlapping observations can lag the latest NRT
input by days. MY/NRT agreement does not verify the accuracy of those fresh inputs.

## Provisional limits

All v1 rules remain active. Only correlation and classification agreement may
enter Amber below the original minima. Hold below r = 0.93 or 90% agreement,
or when declines exceed 0.01 or 2 percentage points since the prior approval.
The v1 MAE, RMSE, maximum discrepancy, pair count, two-day gap, product version
and part requirements remain binding. A latest seven-overlap-day MAE above
0.030 mg/m³ also holds the issue.

For each new or revised day, trigger the highest applicable level. Errors are
in mg/m³. A direct Low versus High disagreement triggers Red.

| Metric | Amber above | Red above |
|---|---:|---:|
| MAE | 0.039 | 0.055 |
| RMSE | 0.049 | 0.090 |
| Maximum absolute difference | 0.127 | 0.300 |
| Disagreements among 34 locations | 6 | 16 |

Daily warning cutoffs approximate the 90th percentiles of the 32 overlap
days in the Dec 23 snapshot. The seven-day MAE maximum there was 0.02271.
Red limits and decline margins are provisional engineering choices informed
by these distributions and the observed December reviews. They are not
independently calibrated sensitivity or false-alarm guarantees. Monitor new
alerts, missed anomalies, drift and prospective performance separately.

## Reproducible checks

```powershell
.\.venv\Scripts\python.exe backtest_screening.py
.\.venv\Scripts\python.exe -m unittest discover -s tests -p test_traffic_light.py
```

The replay reads approved rows and local inputs without sending alerts or
publishing. Dec 17–23, 2026 summaries support only v1 checks. Dec 24 uses the
archived Dec 23 notebook snapshot as its predecessor. Later issues use earlier
approved snapshots. Replay uses actual historical approvals, without simulating
a changed downstream approval history. The first seven scheduled runs yielded
four Green (Dec 24–27) and three Amber (Dec 28–30). No real Red event was
available. Synthetic tests exercise the hold conditions. The overlapping
windows and known outcomes limit claims about future behavior.
