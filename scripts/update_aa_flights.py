#!/usr/bin/env python3
"""Update data/aa-flights.json with recent American Airlines (AAL) flights.

Pulls recent flights from the free OpenSky Network API across sliding 2-hour
windows over the past 24 hours, maps ICAO airport codes to IATA codes and
local time zones using airports.csv, extracts approximate local departure/arrival
times and flight duration, and merges results into data/aa-flights.json.

Optional environment variables for higher OpenSky rate limits:
  OPENSKY_USERNAME / OPENSKY_PASSWORD
"""

from __future__ import annotations

import base64
import csv
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

ROOT = Path(__file__).resolve().parent.parent
CSV_PATH = ROOT / "airports.csv"
OUT_PATH = ROOT / "data" / "aa-flights.json"

AAL_CALLSIGN_RE = re.compile(r"^AAL0*([1-9]\d{0,3})$")
IATA_RE = re.compile(r"^[A-Z]{3}$")
RETENTION_DAYS = 90
WINDOW_SECONDS = 7200  # OpenSky /flights/all allows max 2-hour intervals
HOURS_LOOKBACK = 24
REQUEST_TIMEOUT_SECONDS = 25


def load_airport_metadata() -> tuple[dict[str, str], dict[str, str]]:
    """Return (icao_to_iata, iata_to_tz) from airports.csv."""
    icao_to_iata: dict[str, str] = {}
    iata_to_tz: dict[str, str] = {}
    with CSV_PATH.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            code = (row.get("code") or "").strip().upper()
            icao = (row.get("icao") or "").strip().upper()
            tz_name = (row.get("time_zone") or "").strip()
            if IATA_RE.match(code):
                if len(icao) == 4:
                    icao_to_iata[icao] = code
                if tz_name:
                    iata_to_tz[code] = tz_name
    return icao_to_iata, iata_to_tz


def format_local_hhmm(ts: int | None, tz_name: str | None) -> tuple[str, str]:
    """Convert Unix timestamp to (HH:MM, TZ_ABBR) in the airport's local time zone."""
    if not ts:
        return "", ""
    try:
        tz = ZoneInfo(tz_name) if tz_name else timezone.utc
    except ZoneInfoNotFoundError:
        tz = timezone.utc
    dt = datetime.fromtimestamp(ts, tz=tz)
    return dt.strftime("%H:%M"), dt.tzname() or ""


def load_existing() -> dict:
    if not OUT_PATH.exists():
        return {"updatedAt": None, "source": "OpenSky Network", "flights": {}}
    try:
        data = json.loads(OUT_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("flights"), dict):
            return data
    except (json.JSONDecodeError, OSError) as exc:
        print(f"Warning: could not parse existing {OUT_PATH}: {exc}", file=sys.stderr)
    return {"updatedAt": None, "source": "OpenSky Network", "flights": {}}


def fetch_opensky_window(begin: int, end: int) -> list[dict]:
    url = f"https://opensky-network.org/api/flights/all?begin={begin}&end={end}"
    headers = {"User-Agent": "aa-seatmap-viewer/1.0 (+https://github.com/ahkim3/aa-seatmap-viewer)"}
    user = os.environ.get("OPENSKY_USERNAME", "").strip()
    pw = os.environ.get("OPENSKY_PASSWORD", "").strip()
    if user and pw:
        token = base64.b64encode(f"{user}:{pw}".encode("utf-8")).decode("ascii")
        headers["Authorization"] = f"Basic {token}"

    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
        return payload if isinstance(payload, list) else []


def merge_observation(
    flights: dict[str, list[dict]],
    flight_num: str,
    origin: str,
    dest: str,
    seen_date: str,
    dep_time: str,
    dep_tz: str,
    arr_time: str,
    arr_tz: str,
    duration_min: int | None,
) -> None:
    if origin == dest:
        return
    routes = flights.setdefault(flight_num, [])
    for entry in routes:
        if entry.get("o") == origin and entry.get("d") == dest:
            if seen_date >= entry.get("s", ""):
                entry["s"] = seen_date
                if dep_time:
                    entry["dep"] = dep_time
                if dep_tz:
                    entry["dtz"] = dep_tz
                if arr_time:
                    entry["arr"] = arr_time
                if arr_tz:
                    entry["atz"] = arr_tz
                if duration_min and 15 <= duration_min <= 1200:
                    entry["dur"] = duration_min
                entry.pop("seed", None)
            entry["c"] = int(entry.get("c", 1)) + 1
            return

    record: dict = {"o": origin, "d": dest, "s": seen_date, "c": 1}
    if dep_time:
        record["dep"] = dep_time
    if dep_tz:
        record["dtz"] = dep_tz
    if arr_time:
        record["arr"] = arr_time
    if arr_tz:
        record["atz"] = arr_tz
    if duration_min and 15 <= duration_min <= 1200:
        record["dur"] = duration_min
    routes.append(record)


def prune_stale(flights: dict[str, list[dict]], cutoff_date: str) -> dict[str, list[dict]]:
    cleaned: dict[str, list[dict]] = {}
    for flight_num, routes in flights.items():
        fresh = [
            r for r in routes
            if isinstance(r, dict)
            and IATA_RE.match(str(r.get("o", "")))
            and IATA_RE.match(str(r.get("d", "")))
            and r.get("o") != r.get("d")
            and (r.get("seed") or str(r.get("s", "")) >= cutoff_date)
        ]
        if fresh:
            fresh.sort(key=lambda r: (-int(r.get("c", 1)), r.get("o", ""), r.get("d", "")))
            cleaned[flight_num] = fresh[:5]
    return dict(sorted(cleaned.items(), key=lambda kv: int(kv[0])))


def main() -> None:
    icao_to_iata, iata_to_tz = load_airport_metadata()
    data = load_existing()
    flights: dict[str, list[dict]] = data.get("flights", {})

    now = datetime.now(timezone.utc)
    # OpenSky batch flights are typically finalized ~2 hours behind real time
    end_ts = int((now - timedelta(hours=2)).timestamp())
    start_ts = end_ts - HOURS_LOOKBACK * 3600

    observed = 0
    windows_ok = 0
    cursor = start_ts
    while cursor < end_ts:
        win_end = min(cursor + WINDOW_SECONDS, end_ts)
        try:
            rows = fetch_opensky_window(cursor, win_end)
            windows_ok += 1
            for row in rows:
                callsign = (row.get("callsign") or "").strip().upper()
                match = AAL_CALLSIGN_RE.match(callsign)
                if not match:
                    continue
                dep_icao = (row.get("estDepartureAirport") or "").strip().upper()
                arr_icao = (row.get("estArrivalAirport") or "").strip().upper()
                origin = icao_to_iata.get(dep_icao)
                dest = icao_to_iata.get(arr_icao)
                if not origin or not dest or origin == dest:
                    continue

                first_seen = row.get("firstSeen")
                last_seen = row.get("lastSeen")
                seen_ts = last_seen or first_seen or win_end
                seen_date = datetime.fromtimestamp(seen_ts, tz=timezone.utc).strftime("%Y-%m-%d")

                dep_time, dep_tz = format_local_hhmm(first_seen, iata_to_tz.get(origin))
                arr_time, arr_tz = format_local_hhmm(last_seen, iata_to_tz.get(dest))
                dur_min = (
                    int(round((last_seen - first_seen) / 60))
                    if first_seen and last_seen and last_seen > first_seen
                    else None
                )

                merge_observation(
                    flights,
                    match.group(1),
                    origin,
                    dest,
                    seen_date,
                    dep_time,
                    dep_tz,
                    arr_time,
                    arr_tz,
                    dur_min,
                )
                observed += 1
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            print(f"Window {cursor}-{win_end} skipped: {exc}", file=sys.stderr)
        cursor = win_end
        time.sleep(1.0)

    cutoff = (now - timedelta(days=RETENTION_DAYS)).strftime("%Y-%m-%d")
    pruned = prune_stale(flights, cutoff)

    output = {
        "updatedAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "OpenSky Network (AAL callsigns)",
        "flights": pruned,
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(
        json.dumps(output, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(
        f"Completed: {windows_ok} windows OK, {observed} AAL observations merged, "
        f"{len(pruned)} unique AA flight numbers saved to {OUT_PATH.relative_to(ROOT)}"
    )


if __name__ == "__main__":
    main()
