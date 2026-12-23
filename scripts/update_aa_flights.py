#!/usr/bin/env python3
"""Update data/aa-flights.json with recent American Airlines (AAL) flights.

Pulls recent flights from the free OpenSky Network API across sliding 2-hour
windows over the past 24 hours, maps ICAO airport codes to IATA codes using
airports.csv, and merges results into data/aa-flights.json (pruning entries
older than RETENTION_DAYS).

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

ROOT = Path(__file__).resolve().parent.parent
CSV_PATH = ROOT / "airports.csv"
OUT_PATH = ROOT / "data" / "aa-flights.json"

AAL_CALLSIGN_RE = re.compile(r"^AAL0*([1-9]\d{0,3})$")
IATA_RE = re.compile(r"^[A-Z]{3}$")
RETENTION_DAYS = 90
WINDOW_SECONDS = 7200  # OpenSky /flights/all allows max 2-hour intervals
HOURS_LOOKBACK = 24
REQUEST_TIMEOUT_SECONDS = 25


def load_icao_to_iata() -> dict[str, str]:
    mapping: dict[str, str] = {}
    with CSV_PATH.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            code = (row.get("code") or "").strip().upper()
            icao = (row.get("icao") or "").strip().upper()
            if IATA_RE.match(code) and len(icao) == 4:
                mapping[icao] = code
    return mapping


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
) -> None:
    if origin == dest:
        return
    routes = flights.setdefault(flight_num, [])
    for entry in routes:
        if entry.get("o") == origin and entry.get("d") == dest:
            if seen_date > entry.get("s", ""):
                entry["s"] = seen_date
            entry["c"] = int(entry.get("c", 1)) + 1
            return
    routes.append({"o": origin, "d": dest, "s": seen_date, "c": 1})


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
    icao_to_iata = load_icao_to_iata()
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
                last_seen_ts = row.get("lastSeen") or win_end
                seen_date = datetime.fromtimestamp(last_seen_ts, tz=timezone.utc).strftime("%Y-%m-%d")
                merge_observation(flights, match.group(1), origin, dest, seen_date)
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
