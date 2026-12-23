#!/usr/bin/env python3
"""Update data/aa-flights.json with American Airlines (AA) flights and schedules.

Layered, $0 data sources (all optional/resilient so a single upstream hiccup
never wipes existing data):

1. US DOT BTS Marketing Carrier On-Time Performance (public domain, no API key):
   Downloads the latest monthly ZIP from https://transtats.bts.gov/PREZIP/,
   filters to Marketing_Airline_Network == "AA" (covering BOTH mainline AA and
   American Eagle regional affiliates), and extracts scheduled local departure
   and arrival gate times (CRSDepTime/CRSArrTime) and block duration.

2. AirLabs Routes API (optional, free tier, set AIRLABS_API_KEY):
   Supplements international AA routes & scheduled times via
   GET https://airlabs.co/api/v9/routes?airline_iata=AA.

3. OpenSky Network (optional zero-key supplement for international AAL flights):
   Fetches recent AAL callsigns from the last 24h when reachable.
"""

from __future__ import annotations

import base64
import csv
import io
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

ROOT = Path(__file__).resolve().parent.parent
CSV_PATH = ROOT / "airports.csv"
OUT_PATH = ROOT / "data" / "aa-flights.json"

# Mainline AA (AAL) + wholly-owned American Eagle carriers (Envoy ENY, PSA JIA, Piedmont PDT)
AAL_CALLSIGN_RE = re.compile(r"^(?:AAL|ENY|JIA|PDT)0*([1-9]\d{0,3})$")
IATA_RE = re.compile(r"^[A-Z]{3}$")
BTS_PREZIP_BASE = "https://transtats.bts.gov/PREZIP/"
BTS_FILE_PREFIX = "On_Time_Marketing_Carrier_On_Time_Performance_Beginning_January_2018_"
BTS_ZIP_HREF_RE = re.compile(
    r"On_Time_Marketing_Carrier_On_Time_Performance_\(?Beginning_January_2018\)?_(\d{4})_(\d{1,2})\.zip"
)

RETENTION_DAYS = 120
WINDOW_SECONDS = 7200
HOURS_LOOKBACK = 24
REQUEST_TIMEOUT_SECONDS = 30
USER_AGENT = "aa-seatmap-viewer/1.0 (+https://github.com/ahkim3/aa-seatmap-viewer)"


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


def tz_abbr_for_airport(tz_name: str | None, ref_dt: datetime | None = None) -> str:
    if not tz_name:
        return ""
    try:
        tz = ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        return ""
    dt = (ref_dt or datetime.now(timezone.utc)).astimezone(tz)
    return dt.tzname() or ""


def format_local_hhmm(ts: int | None, tz_name: str | None) -> tuple[str, str]:
    if not ts:
        return "", ""
    try:
        tz = ZoneInfo(tz_name) if tz_name else timezone.utc
    except ZoneInfoNotFoundError:
        tz = timezone.utc
    dt = datetime.fromtimestamp(ts, tz=tz)
    return dt.strftime("%H:%M"), dt.tzname() or ""


def format_bts_hhmm(raw: str | None) -> str:
    """Convert BTS HHMM string (e.g. '700', '1420', '2400') to 'HH:MM'."""
    digits = re.sub(r"\D", "", str(raw or ""))
    if not digits:
        return ""
    padded = digits.zfill(4)[-4:]
    hh, mm = int(padded[:2]), int(padded[2:])
    if hh == 24 and mm == 0:
        return "00:00"
    if 0 <= hh <= 23 and 0 <= mm <= 59:
        return f"{hh:02d}:{mm:02d}"
    return ""


def load_existing() -> dict:
    if not OUT_PATH.exists():
        return {"updatedAt": None, "source": "", "flights": {}}
    try:
        data = json.loads(OUT_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("flights"), dict):
            return data
    except (json.JSONDecodeError, OSError) as exc:
        print(f"Warning: could not parse existing {OUT_PATH}: {exc}", file=sys.stderr)
    return {"updatedAt": None, "source": "", "flights": {}}


def merge_route(
    flights: dict[str, list[dict]],
    flight_num: str,
    origin: str,
    dest: str,
    seen_date: str,
    dep_time: str = "",
    dep_tz: str = "",
    arr_time: str = "",
    arr_tz: str = "",
    duration_min: int | None = None,
    count_add: int = 1,
) -> None:
    if origin == dest or not IATA_RE.match(origin) or not IATA_RE.match(dest):
        return
    clean_num = str(flight_num).strip().lstrip("0")
    if not clean_num.isdigit() or not (1 <= int(clean_num) <= 9999):
        return

    routes = flights.setdefault(clean_num, [])
    for entry in routes:
        if entry.get("o") == origin and entry.get("d") == dest:
            if seen_date >= entry.get("s", "") or entry.get("seed"):
                if seen_date:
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
                    entry["dur"] = int(duration_min)
                entry.pop("seed", None)
            entry["c"] = max(int(entry.get("c", 1)), count_add)
            return

    record: dict = {"o": origin, "d": dest, "s": seen_date, "c": count_add}
    if dep_time:
        record["dep"] = dep_time
    if dep_tz:
        record["dtz"] = dep_tz
    if arr_time:
        record["arr"] = arr_time
    if arr_tz:
        record["atz"] = arr_tz
    if duration_min and 15 <= duration_min <= 1200:
        record["dur"] = int(duration_min)
    routes.append(record)


# --- Source 1: US DOT BTS Marketing Carrier On-Time Performance ---
def discover_bts_candidates() -> list[tuple[int, int, str]]:
    """Find the newest BTS Marketing Carrier ZIPs from /PREZIP/ listing, with fallback."""
    found: list[tuple[int, int, str]] = []
    try:
        req = urllib.request.Request(BTS_PREZIP_BASE, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
            html = resp.read().decode("utf-8", errors="replace")
        seen_files: set[str] = set()
        for match in BTS_ZIP_HREF_RE.finditer(html):
            filename = match.group(0)
            if filename in seen_files:
                continue
            seen_files.add(filename)
            found.append((int(match.group(1)), int(match.group(2)), f"{BTS_PREZIP_BASE}{filename}"))
        found.sort(key=lambda item: (item[0], item[1]), reverse=True)
        if found:
            return found[:4]
    except (urllib.error.URLError, TimeoutError) as exc:
        print(f"BTS directory listing skipped ({exc}); trying direct monthly URLs.", file=sys.stderr)

    now = datetime.now(timezone.utc)
    year, month = now.year, now.month
    for _ in range(8):
        month -= 1
        if month == 0:
            month = 12
            year -= 1
        url = f"{BTS_PREZIP_BASE}{BTS_FILE_PREFIX}{year}_{month}.zip"
        found.append((year, month, url))
    return found


def fetch_bts_latest(
    flights: dict[str, list[dict]],
    iata_to_tz: dict[str, str],
    last_bts_month: str | None = None,
) -> tuple[int, str | None]:
    """Download the latest monthly BTS Marketing Carrier ZIP and merge AA flights."""
    now = datetime.now(timezone.utc)
    candidate_urls = discover_bts_candidates()
    if candidate_urls and last_bts_month:
        newest_y, newest_m, _ = candidate_urls[0]
        newest_label = f"{newest_y}-{newest_m:02d}"
        if newest_label == last_bts_month:
            print(f"BTS ({newest_label}): already ingested; skipping download.")
            return 0, last_bts_month

    zip_path: Path | None = None
    chosen_label = ""
    try:
        for y, m, url in candidate_urls:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            try:
                with urllib.request.urlopen(req, timeout=90) as resp:
                    if resp.status != 200:
                        continue
                    with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp:
                        while True:
                            chunk = resp.read(1024 * 256)
                            if not chunk:
                                break
                            tmp.write(chunk)
                        zip_path = Path(tmp.name)
                        chosen_label = f"{y}-{m:02d}"
                        break
            except (urllib.error.URLError, TimeoutError) as exc:
                print(f"BTS candidate {y}-{m:02d} failed: {exc}", file=sys.stderr)
                continue

        if not zip_path:
            print("BTS: no recent monthly ZIP reachable; skipping.", file=sys.stderr)
            return 0, last_bts_month

        # Aggregate (flight_num, origin, dest) -> counters of (dep, arr, dur, last_date)
        dep_counts: dict[tuple[str, str, str], Counter] = defaultdict(Counter)
        arr_counts: dict[tuple[str, str, str], Counter] = defaultdict(Counter)
        dur_totals: dict[tuple[str, str, str], list[int]] = defaultdict(list)
        last_dates: dict[tuple[str, str, str], str] = {}
        freq: Counter = Counter()

        with zipfile.ZipFile(zip_path, "r") as zf:
            csv_names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
            if not csv_names:
                return 0, last_bts_month
            with zf.open(csv_names[0], "r") as raw_f:
                reader = csv.reader(io.TextIOWrapper(raw_f, encoding="utf-8", errors="replace"))
                header = next(reader, None)
                if not header:
                    return 0, last_bts_month
                col = {name.strip(): idx for idx, name in enumerate(header)}

                carrier_idx = col.get("Marketing_Airline_Network", col.get("Reporting_Airline"))
                fnum_idx = col.get("Flight_Number_Marketing_Airline", col.get("Flight_Number_Reporting_Airline"))
                origin_idx = col.get("Origin")
                dest_idx = col.get("Dest")
                dep_idx = col.get("CRSDepTime")
                arr_idx = col.get("CRSArrTime")
                dur_idx = col.get("CRSElapsedTime")
                date_idx = col.get("FlightDate")

                if None in (carrier_idx, fnum_idx, origin_idx, dest_idx):
                    print("BTS: expected columns missing from CSV header.", file=sys.stderr)
                    return 0, last_bts_month

                for row in reader:
                    if len(row) <= max(carrier_idx, fnum_idx, origin_idx, dest_idx):
                        continue
                    if row[carrier_idx].strip().upper() != "AA":
                        continue

                    fnum = row[fnum_idx].strip().lstrip("0")
                    origin = row[origin_idx].strip().upper()
                    dest = row[dest_idx].strip().upper()
                    if not fnum.isdigit() or not IATA_RE.match(origin) or not IATA_RE.match(dest) or origin == dest:
                        continue

                    key = (fnum, origin, dest)
                    freq[key] += 1

                    if dep_idx is not None and dep_idx < len(row):
                        dep = format_bts_hhmm(row[dep_idx])
                        if dep:
                            dep_counts[key][dep] += 1
                    if arr_idx is not None and arr_idx < len(row):
                        arr = format_bts_hhmm(row[arr_idx])
                        if arr:
                            arr_counts[key][arr] += 1
                    if dur_idx is not None and dur_idx < len(row) and row[dur_idx]:
                        try:
                            dur_val = int(round(float(row[dur_idx])))
                            if 15 <= dur_val <= 1200:
                                dur_totals[key].append(dur_val)
                        except ValueError:
                            pass
                    if date_idx is not None and date_idx < len(row):
                        fdate = row[date_idx].strip()
                        if fdate and fdate > last_dates.get(key, ""):
                            last_dates[key] = fdate

        merged = 0
        for key, cnt in freq.items():
            fnum, origin, dest = key
            dep = dep_counts[key].most_common(1)[0][0] if dep_counts[key] else ""
            arr = arr_counts[key].most_common(1)[0][0] if arr_counts[key] else ""
            durs = dur_totals[key]
            dur = sorted(durs)[len(durs) // 2] if durs else None
            seen_date = last_dates.get(key) or now.strftime("%Y-%m-%d")
            merge_route(
                flights,
                fnum,
                origin,
                dest,
                seen_date=seen_date,
                dep_time=dep,
                dep_tz=tz_abbr_for_airport(iata_to_tz.get(origin), now),
                arr_time=arr,
                arr_tz=tz_abbr_for_airport(iata_to_tz.get(dest), now),
                duration_min=dur,
                count_add=cnt,
            )
            merged += 1

        print(f"BTS ({chosen_label}): merged {merged} AA mainline + Eagle routes.")
        return merged, chosen_label
    finally:
        if zip_path and zip_path.exists():
            zip_path.unlink(missing_ok=True)


# --- Source 2: Optional AirLabs Routes API (international + global schedules) ---
def fetch_airlabs_routes(flights: dict[str, list[dict]], iata_to_tz: dict[str, str]) -> int:
    api_key = os.environ.get("AIRLABS_API_KEY", "").strip()
    if not api_key:
        return 0

    now = datetime.now(timezone.utc)
    today = now.strftime("%Y-%m-%d")
    merged = 0
    offset = 0
    page_size = 500

    for page in range(40):
        url = (
            f"https://airlabs.co/api/v9/routes?airline_iata=AA"
            f"&limit={page_size}&offset={offset}&api_key={api_key}"
        )
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            print(f"AirLabs offset={offset} skipped: {exc}", file=sys.stderr)
            break

        if isinstance(payload, dict) and payload.get("error"):
            print(f"AirLabs API error at offset={offset}: {payload['error']}", file=sys.stderr)
            break

        rows = payload.get("response") if isinstance(payload, dict) else None
        if not isinstance(rows, list) or not rows:
            break

        for r in rows:
            fnum = str(r.get("flight_number") or "").strip()
            origin = str(r.get("dep_iata") or "").strip().upper()
            dest = str(r.get("arr_iata") or "").strip().upper()
            dep = str(r.get("dep_time") or "").strip()[:5]
            arr = str(r.get("arr_time") or "").strip()[:5]
            dur = r.get("duration")
            merge_route(
                flights,
                fnum,
                origin,
                dest,
                seen_date=today,
                dep_time=dep,
                dep_tz=tz_abbr_for_airport(iata_to_tz.get(origin), now),
                arr_time=arr,
                arr_tz=tz_abbr_for_airport(iata_to_tz.get(dest), now),
                duration_min=int(dur) if isinstance(dur, (int, float)) else None,
                count_add=50,
            )
            merged += 1

        req_meta = payload.get("request") if isinstance(payload, dict) else None
        if isinstance(req_meta, dict) and req_meta.get("has_more") is False:
            break
        if len(rows) < 50:
            break
        offset += len(rows)
        time.sleep(0.4)

    print(f"AirLabs: merged {merged} AA routes.")
    return merged


# --- Source 3: OpenSky Network (international & live Eagle callsigns) ---
def fetch_opensky_recent(
    flights: dict[str, list[dict]],
    icao_to_iata: dict[str, str],
    iata_to_tz: dict[str, str],
) -> int:
    now = datetime.now(timezone.utc)
    end_ts = int((now - timedelta(hours=2)).timestamp())
    start_ts = end_ts - HOURS_LOOKBACK * 3600

    headers = {"User-Agent": USER_AGENT}
    user = os.environ.get("OPENSKY_USERNAME", "").strip()
    pw = os.environ.get("OPENSKY_PASSWORD", "").strip()
    if user and pw:
        token = base64.b64encode(f"{user}:{pw}".encode("utf-8")).decode("ascii")
        headers["Authorization"] = f"Basic {token}"

    observed = 0
    cursor = start_ts
    while cursor < end_ts:
        win_end = min(cursor + WINDOW_SECONDS, end_ts)
        url = f"https://opensky-network.org/api/flights/all?begin={cursor}&end={win_end}"
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
                rows = json.loads(resp.read().decode("utf-8"))
            if isinstance(rows, list):
                for row in rows:
                    callsign = (row.get("callsign") or "").strip().upper()
                    match = AAL_CALLSIGN_RE.match(callsign)
                    if not match:
                        continue
                    origin = icao_to_iata.get((row.get("estDepartureAirport") or "").strip().upper())
                    dest = icao_to_iata.get((row.get("estArrivalAirport") or "").strip().upper())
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
                    merge_route(
                        flights,
                        match.group(1),
                        origin,
                        dest,
                        seen_date=seen_date,
                        dep_time=dep_time,
                        dep_tz=dep_tz,
                        arr_time=arr_time,
                        arr_tz=arr_tz,
                        duration_min=dur_min,
                        count_add=1,
                    )
                    observed += 1
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            print(f"OpenSky {cursor}-{win_end} skipped: {exc}", file=sys.stderr)
        cursor = win_end
        time.sleep(0.5)

    print(f"OpenSky: merged {observed} AA/Eagle observations.")
    return observed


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
            # Prefer most recently observed month first (so live OpenSky beats 2-month-old BTS
            # when AA reassigns a flight number), then higher frequency within the same month.
            fresh.sort(
                key=lambda r: (
                    str(r.get("s", ""))[:7],
                    int(r.get("c", 1)),
                    str(r.get("s", "")),
                ),
                reverse=True,
            )
            cleaned[flight_num] = fresh[:4]
    return dict(sorted(cleaned.items(), key=lambda kv: int(kv[0])))


def main() -> None:
    icao_to_iata, iata_to_tz = load_airport_metadata()
    data = load_existing()
    flights: dict[str, list[dict]] = data.get("flights", {})
    last_bts_month = data.get("btsMonth")

    sources_used: list[str] = []
    bts_count, new_bts_month = fetch_bts_latest(flights, iata_to_tz, last_bts_month)
    if bts_count > 0 or new_bts_month:
        sources_used.append("US DOT BTS")
    if fetch_airlabs_routes(flights, iata_to_tz) > 0:
        sources_used.append("AirLabs")
    if fetch_opensky_recent(flights, icao_to_iata, iata_to_tz) > 0:
        sources_used.append("OpenSky")

    now = datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=RETENTION_DAYS)).strftime("%Y-%m-%d")
    pruned = prune_stale(flights, cutoff)

    output = {
        "updatedAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "btsMonth": new_bts_month,
        "source": " + ".join(sources_used) if sources_used else data.get("source", "Seed"),
        "flights": pruned,
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(
        json.dumps(output, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"Saved {len(pruned)} unique AA flight numbers to {OUT_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
