# FishGuard research exports (schema fishguard-1)

Keep the original ZIP with your analysis and record the repository commit and any local changes. The ZIP is a data snapshot. It does not contain model weights or retrain the model. Repeating a request later may yield additional reference matches.

| Control | Export scope |
| --- | --- |
| Forecast | The selected issue, all 34 cells and all three horizons. Map filters do not subset an issue. Join forecasts, SHAP and explanations on the five keys in the manifest. Operational reference matches may have several products per key. |
| Forecast verification | All eligible operational pairs through the indicated target date and selected horizon, grouped by reference product and version. Horizon 0 pools leads, so the same reference may count several times. |
| Historical results | The selected day and matching location IDs, in grid order. Landmarks are approximate. Use coordinates when comparing grids. |
| Analysis | One cell and inclusive period. Daily source records preserve all splits. Series and correlations use the chosen CHL source and aggregation. All five environmental variables are included for the matrix and scatter plots. The displayed factor and chart view are recorded for context. |
| Trends and anomalies | One cell and the full reference history, independently of comparison dates. Monthly rows report coverage, baseline, sample SD, anomalies, flags and trailing means. |

## Reproducing a result

1. Read manifest.json. Reissue its GET request with the saved parameters against the same database snapshot and code revision. Compare the SHA-256 of each CSV. ZIP timestamps may differ.
2. Treat product versions and location IDs as text. Blank concentrations are missing. Historical predictions start in the test split. For prediction analysis, only dates with predictions enter the series. Do not combine conditional simulations with prospective scores.
3. For an independent check, group matches.csv by product and version. Average absolute_error for model MAE. For persistence MAE average the absolute difference between persistence_chl and reference_chl. Each row carries the retrieval timestamp and raw data hash.
4. For trend verification, regress valid monthly anomalies against elapsed calendar months including gaps. Multiply the monthly slope by 120 for change per decade. Anomaly flags are descriptive.

Run this Python check from the directory containing the downloaded ZIPs. It verifies internal consistency, not authorship.

```python
from pathlib import Path
from zipfile import ZipFile
from hashlib import sha256
import csv, io, json

for path in Path.cwd().glob("fishguard-*.zip"):
    with ZipFile(path) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        for name, meta in manifest["files"].items():
            data = archive.read(name)
            assert sha256(data).hexdigest() == meta["sha256"], name
            assert sum(1 for _ in csv.DictReader(io.StringIO(data.decode()))) == meta["rows"], name
        print(path, "verified")
```

## Unified forecast archive

The dashboard selects the newest complete operational issue for Latest 3 days. Forecast archive includes every earlier operational issue and all historical simulations. The timeline selects the newest issue within that view for each target. Use Older, Newer and Day 1–3 to inspect overlapping forecasts. A single target can appear in both views with different issue dates.

The 16 issues from 2026-11-29 through 2026-12-14 are retrospective simulations. Each uses 45 days ending on its issue day, then recursive CHL and environmental covariates for three targets. Target MY CHL is reserved for evaluation. The approved 28C-A panel is retained through 2026-12-01. The extension uses the December 31 snapshot from December 2 through 17. Environmental vintages and upstream temporal processing do not establish what was available at issue time. Exclude these issues from prospective validation.

For local reconstruction from backend, retain the six approved files in data/historical_backfill/approved, two reconstruction files in data/historical_backfill/reconstruction and the original December 31 snapshot. Run the following with the existing model, reference artifacts and populated research database.

```powershell
.\.venv\Scripts\python.exe backfill_history.py
.\.venv\Scripts\python.exe backfill_history.py --apply
```

The first command tests an in-memory copy. The second creates a local backup before inserting all three tables in one transaction. Both verify already-installed rows without replacing them. The script is specific to this gap and source snapshot. Keep local data and backups outside Git.
