"""Copernicus worker. Catalogue inspection never downloads NetCDF data."""
import argparse
import hashlib
import json
from datetime import datetime, timezone, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

BASE = Path(__file__).resolve().parent / "data/automation"
CONFIG = BASE / "reusable_daily_workflow/20261216T090018730957Z/workflow_configuration.json"
ZONE = ZoneInfo("Asia/Colombo")
UNITS = {"CHL": "milligram m-3", "so": "1e-3", "thetao": "degrees_C",
         "no3": "mmol m-3", "po4": "mmol m-3", "si": "mmol m-3"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def config():
    require(hashlib.sha256(CONFIG.read_bytes()).hexdigest() ==
            "561e14660c0c23d3f5d564c5197c208625bd9de9a3840e44193e3bc84c509df4", "Workflow configuration changed")
    return json.loads(CONFIG.read_bytes())


def walk(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from walk(child)
    elif isinstance(value, list):
        for child in value:
            yield from walk(child)


def plan(source, spec, catalogue, issue):
    matches = [d for d in walk(catalogue) if d.get("dataset_id") == spec["dataset_id"]]
    require(len(matches) == 1, source + ": dataset ambiguous or absent")
    candidates = []
    for version in matches[0]["versions"]:
        for part in version["parts"]:
            if part.get("retired_date"):
                continue
            grids = set()
            names = set()
            for service in part["services"]:
                if "arco" not in service["service_name"].lower():
                    continue
                for variable in service["variables"]:
                    name = variable["short_name"]
                    if name not in spec["variables"]:
                        continue
                    time, = [c for c in variable["coordinates"] if c["coordinate_id"] == "time"]
                    require("milliseconds since 1970" in time["coordinate_unit"].lower(), "Time unit")
                    lo, hi = time["minimum_value"], time["maximum_value"]
                    step = 86400000
                    require(lo % step == hi % step == 0 and hi >= lo, "Daily UTC calendar")
                    if time.get("values"):
                        require(time["values"] == list(range(int(lo), int(hi)+1, step)), "Irregular dates")
                    else:
                        require(time["step"] == step, "Daily cadence")
                    grids.add(tuple(datetime.fromtimestamp(x / 1000, timezone.utc).date() for x in (lo, hi)))
                    names.add(name)
            if grids:
                require(len(grids) == 1 and names == set(spec["variables"]), "Conflicting catalogue " + source)
                candidates.append((version["label"], part["name"], *grids.pop()))
    require(len(candidates) == 1, "Ambiguous product version: " + source)
    version, part, lo, hi = candidates[0]
    start, end = issue - timedelta(days=44), issue + timedelta(days=3)
    if source.startswith("chl"):
        start, end = max(start, lo), min(issue, hi)
    require(lo <= start <= end <= hi, f"{source}: unavailable for {start} through {end}, latest {hi}")
    return dict(start=str(start), end=str(end), days=(end-start).days+1, version=version, part=part)


def validate_windows(windows, issue):
    my, nrt = windows["chl_my"], windows["chl_nrt"]
    require(my["start"] == str(issue-timedelta(days=44)) and
            my["start"] <= nrt["start"] <= my["end"] <= nrt["end"], "CHL overlap or history missing")
    require(nrt["end"] >= str(issue-timedelta(days=14)), "Insufficient CHL history for 30-day lag")


def save(path, data):
    with path.open("x", encoding="utf8") as stream:
        json.dump(data, stream, indent=2, allow_nan=False)


def retrieve(folder, issue):
    import copernicusmarine as cm
    c = config()
    windows = {}
    for source, spec in c["datasets"].items():
        raw = cm.describe(dataset_id=spec["dataset_id"], disable_progress_bar=True).model_dump(mode="json")
        if folder:
            save(folder / f"catalogue_{source}.json", raw)
        windows[source] = plan(source, spec, raw, issue)
        print(source, windows[source], flush=True)
    validate_windows(windows, issue)
    if not folder:
        return
    save(folder / "retrieval_plan.json", windows)
    require(cm.login(check_credentials_valid=True), "Copernicus login missing or invalid")
    raw_dir = folder / "raw_netcdf"
    raw_dir.mkdir()
    manifest = []
    for source, spec in c["datasets"].items():
        require(datetime.now(ZONE).date() == issue, "Issue expired")
        window = windows[source]
        path = raw_dir / (source + ".nc")
        kwargs = dict(**spec, **c["regional_bounds"], dataset_version=window["version"],
                      start_datetime=window["start"]+"T00:00:00", end_datetime=window["end"]+"T23:59:59",
                      output_directory=str(raw_dir), output_filename=path.name)
        if window["part"] != "default":
            kwargs.update(dataset_part=window["part"])
        if not source.startswith("chl"):
            kwargs.update(minimum_depth=0.0, maximum_depth=1.0)
        started = datetime.now(timezone.utc).isoformat()
        cm.subset(**kwargs)
        manifest.append(dict(source=source, path=path.name, sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                             units={v: UNITS[v] for v in spec["variables"]}, started=started,
                             completed=datetime.now(timezone.utc).isoformat(), request=kwargs, **window))
    require(datetime.now(ZONE).date() == issue, "Issue expired")
    save(folder / "retrieval_manifest.json", manifest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--folder", type=Path)
    args = parser.parse_args()
    today = datetime.now(ZONE).date()
    if args.folder:
        require(args.folder.parent.name == str(today), "Wrong issue folder")
    retrieve(args.folder, today)
