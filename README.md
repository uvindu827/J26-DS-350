# J26-DS-350
Repository For Research Project

## Component 2 research archive

From `backend` with the Python environment in `requirements.txt` active, place the seven
December 20 exports listed in `import_research.py` in `data/research/`. Run
`python import_research.py` once. It checks the frozen files and creates
`data/marine_research.db`. It refuses to overwrite an existing archive.
Both inputs and database are local and ignored by Git. The PP1 CSVs stay in `data/`.

Run `python -m unittest discover -s tests -p test_research_archive.py` to check the
archive and PP1 dates API. Start the backend with `python -m uvicorn app.main:app`.
See http://127.0.0.1:8000/docs for request parameters. In a separate terminal
from `frontend`, run `npm run web` and open the three-day forecast archive on Home.

The latest endpoint returns the last **archived** issue. The initial snapshot ends December 20, 2026.
The 3D endpoint returns grid points only. Join explanations using mode, issue date,
target date, location ID and horizon. SHAP values are on the log1p CHL scale.
Operational intervals are provisional.

### Append daily exports

From `backend`, keep matching complete issue folders under
`data/incremental/forecasts/YYYY-MM-DD/` and `data/incremental/shap/YYYY-MM-DD/`.
Under `data/incremental/reference/`, keep the committed `grouped_shap/` mapping and
`uncertainty/` calibration CSVs with their reports and COMMITTED.json markers.

1. Run `python sync_research.py` to rehearse on a temporary copy and check repeatability.
2. Run `python sync_research.py --apply` to create a timestamped local SQLite backup
   and append all new issues in a single transaction. Existing issue fingerprints must match.
3. Run `python -m unittest discover -s tests -p test_research_archive.py`.
   Reopen the archive view to fetch the latest dates.

The command replays saved raw feature rows through the trusted local imputer, scaler,
XGBoost model and native SHAP contributions. It does not retrieve ocean data, rebuild
lag features, approve scientific evidence or issue new forecasts.

### Requirements for generating forecasts

#### December 23 offline regression

From `backend` in the activated virtual environment, install `python -m pip install -r requirements-replay.txt`.
Run `python replay_dec23.py` or `python -m unittest discover -s tests -p test_operational.py`.
The replay needs the initial research exports, the December 21–23 incremental exports,
both reference sets, trusted local model artifacts and the December 23 regional snapshot below.
The data is Git-ignored. No Copernicus login, database write or live controller execution is involved.

The replay checks the linked retrieval, alignment, feature and recursion reports against
the archive and SHAP commits. It reconstructs the fixed spatial lookup from earlier
issues and checks the original SHA-256. It aligns five NetCDF products for 34 locations,
uses NRT CHL during overlap, estimates December 22–23 recursively and predicts December
24–26. Saved December 23 feature rows are regression references only. Absolute tolerances
are 1e-8 for aligned values, 1e-7 for features, 5e-6 mg/m³ for CHL and 1e-5 for SHAP.
This tests reproduction of archived outputs, not accuracy against later observations.

#### Live workflow prerequisites

Use the Google Drive directory under `final_tuned_candidate/operational_forecasting/daily_operational_pipeline/`.
Stage these folders under `backend/data/automation/`, keeping their relative paths.

- `reusable_daily_workflow/` including the 29B conditional controller and referenced
  start, forecasting and scientific review controllers. Exclude credentials and tokens.
- `regional_snapshots/20261223T060833879726Z/` including alignment, reconstructed
  features, recursive forecasts and source reports for a December 23 offline replay.

Inspect the controllers' file dependencies before running them. Cell 29-C pins
`reusable_daily_workflow/29B_conditional_20261216T151252867704Z/conditional_daily_workflow.py`
to SHA-256 `fe6aab92a37aacd823887763eca49f3878204f7ad3f15f953c92bc5c426de8bb`.
Use a separate worker environment matching the notebook runtime and secure local
Copernicus authentication. Preserve the issue deadline, retrieval authorization,
reviewer approval and commit checks. Validate a complete offline replay before
scheduling new issues. Never publish a replay as a prospective forecast.

### Daily Copernicus job on Windows

Run these commands from `backend` using the Windows account that runs the scheduled task.
Keep the replay dependencies in `.venv`. On a fresh installation create the separate
retrieval environment with `.\.venv\Scripts\python.exe -m venv data/automation/worker`,
then run `.\data\automation\worker\Scripts\python.exe -m pip install -r requirements-retrieval.txt`.
Keep the December 23 replay fixtures, December 21–22 static feature inputs, and the
original workflow configuration in place. The job verifies their fingerprints.

1. Run `.\data\automation\worker\Scripts\copernicusmarine.exe login` privately.
2. Run `.\data\automation\worker\Scripts\python.exe copernicus_worker.py` for a public catalogue check only.
3. On a new machine register `.\schedule_retrieval.ps1` once. The Windows task runs
   `.\.venv\Scripts\python.exe daily_forecast.py fetch` at 08:00 Sri Lanka local time.
   Stay signed in. A missed start runs when available. The job uses the current issue
   only, never backfills, and skips existing issues. Retry a failed fetch manually
   with the same command after addressing login, network or coverage problems.
4. Run `.\.venv\Scripts\python.exe daily_forecast.py status`. Inspect the run folder
   under `data/automation/daily/YYYY-MM-DD/`, especially the log, retrieval manifest,
   source windows, compatibility metrics and limitations in `review.json`.
5. For an issue awaiting review, run `.\.venv\Scripts\python.exe daily_forecast.py review` before Sri Lanka midnight.
   Only approve after scientific review. The job checks the snapshot again, records
   reviewer identity and rationale in SQLite, and commits the predictions, SHAP and
   explanations together. A declined review writes no forecasts. Check the latest
   archive in the dashboard. Avoid issuing the same date independently in Colab.

### Provisional automatic publication and alerts

The existing local switch `data/automation/automatic-v1.enabled` selects a policy
by its contents. Use `conditional-screen-v2` for [Green/Amber/Red screening](backend/SCIENTIFIC_SCREENING.md)
or `conditional-screen-v1` for the original policy. Rename the file to
`automatic-v1.disabled` to require manual review for every future issue. An existing
pending review always stays manual. The scheduled action remains `fetch`.

The original provisional screen uses seven overlapping conditional reviews from December
17–23, 2026. These cases are calibration examples, not independent validation.
Require full coverage, unchanged versions/parts, at most two missing trailing CHL
days, at least 884 pairs, Pearson r ≥ 0.93956, category agreement ≥ 92.08%,
MAE ≤ 0.014168, RMSE ≤ 0.038663 and maximum discrepancy ≤ 0.747023 mg/m³.
These measure MY/NRT consistency. Under v1 a warning pauses the job. Under v2
Green and Amber publish conditionally, with Amber warnings recorded in SQLite.
Red requires manual review. Forecast accuracy is evaluated separately.
Technical failures block publication. The model and source limitations still apply.
SQLite `live_reviews` records mode, limits and rationale with each new issue.

The separate local `data/notifications.db` stores decisions and delivery attempts
even if the forecast database is unavailable. From `backend`, use
`.\.venv\Scripts\python.exe notification_job.py history` or
the Notifications tab in the private admin console. The public notification
history endpoint was retired. REVIEW and BLOCKED
events queue Windows and SMTP alerts. Normal success stays in history only.
Submitted means accepted by Windows or the SMTP server, not confirmed receipt.
If SQLite itself fails, check `data/automation/notification-fallback.log`.

### Local admin console

From the backend directory run `.\.venv\Scripts\python.exe admin.py` in a terminal.
On the first launch choose a username and a unique password of at least 15 characters.
Open [FishGuard Admin](http://127.0.0.1:8011/) on this computer. Use the exact address.
The console runs independently of Expo, the public API and the scheduled tasks.
Keep its terminal open while using the console. Stop it with Ctrl+C.

One local account is stored under `%LOCALAPPDATA%\FishGuard\admin.json` with a
salted scrypt password hash. To replace the account, stop the server and run
`.\.venv\Scripts\python.exe admin.py --reset-password`. A new login invalidates the
previous session. Sessions expire after 30 minutes without requests or two hours total. Overview
refreshes every two minutes, so sign out before leaving the computer.
This local HTTP console is for the trusted Windows account only. Keep it on loopback.

Scientific review is available for today's pending REVIEW event before Sri Lanka
midnight. Check the product windows, policy limits, discrepancies and limitations.
Leave the issue pending if acceptance is unjustified. Approval requires reviewer
name, rationale, acknowledgment and typing APPROVE. The original screen, account
and decision are recorded with the publication. Consult Forecast history if a
submission is interrupted. The terminal review workflow remains available.

On a new Windows account, run `.\configure_mail.ps1` interactively. The SMTP app
password is encrypted with Windows DPAPI for the current user. Keep local configuration
outside Git. This PC has a Gmail recipient preset and setup submits a test message.
Register `.\schedule_notifications.ps1` once per machine for 15-minute retries.
Both scheduled jobs require a signed-in Windows user. A sleeping or powered-off
machine cannot alert until it resumes. Retry only handles notifications, not failed
retrievals. Inspect and resolve retrieval errors before rerunning the fetch command.

### Check a published issue and compare prospective forecasts

From `backend`, run `.\.venv\Scripts\python.exe check_forecast.py` for the latest saved
issue, or append a date such as `2026-12-24` to verify that exact issue. The command
checks the 102 five-key joins, coordinates, horizons, intervals, classes, explanation
text and individual/grouped SHAP reconstruction. It reads SQLite directly.

Run `.\.venv\Scripts\python.exe prospective.py --through 2026-12-22` for the cumulative
report by product, version and horizon. Omit the date option to use yesterday in
Sri Lanka. Add `--export data/matches.csv` to write a new, non-overwriting CSV.
The API provides `GET /api/research/validation?through=2026-12-22`.

On the Forecast tab, open **Forecast verification** to inspect the selected
issue's original approval and compare model performance with persistence.
`GET /api/research/publication?issue_date=2026-12-30` returns public approval
metadata, three-day grid completeness and the latest recorded job state.
Older issues without a local audit display an archive label. A manual approval
after REVIEW retains that original screening result. Later policy changes do
not reclassify past issues. Job status comes from logged events, not a scheduler
heartbeat. If the laptop misses an entire execution there may be no new event.

Performance figures cover the operational archive through yesterday in Sri Lanka
and can be filtered by forecast day. They are independent of the displayed
location, issue and map filters. MY and NRT are reported separately.

After a successful daily fetch and screening, the backend indexes available CHL
references for earlier target dates, even if this issue is held for review. It saves
`validation.json` alongside the retrieval and records the run in the notification
history. A comparison failure is separate from forecast publication. Use
`prospective.py --update` to rescan local daily snapshots after a failed comparison.
The first indexed valid value for a product/version/date/location is retained.
The `prospective_matches` view joins these references to all qualifying original
forecasts. Use this view for current matches rather than original issue-time status.
No extrapolation or predicted gap values are used as references. NRT and MY are
satellite-derived products, not independent field observations. Repeated horizons
share targets. Metrics are descriptive and each pair has equal weight.
