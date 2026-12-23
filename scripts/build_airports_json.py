#!/usr/bin/env python3
"""Build compact data/airports.json from airports.csv.

Outputs a JSON array of [code, name, city, country] tuples for fast client-side
airport search and autocomplete without relying on client-side CSV parsing.
"""

import csv
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CSV_PATH = ROOT / "airports.csv"
OUT_PATH = ROOT / "data" / "airports.json"
IATA_RE = re.compile(r"^[A-Z]{3}$")


def main() -> None:
    airports: list[list[str]] = []
    seen: set[str] = set()

    with CSV_PATH.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            code = (row.get("code") or "").strip().upper()
            if not IATA_RE.match(code) or code in seen:
                continue
            name = (row.get("name") or "").strip()
            city = (row.get("city") or "").strip()
            country = (row.get("country") or "").strip().upper()
            if not name:
                continue
            seen.add(code)
            airports.append([code, name, city, country])

    airports.sort(key=lambda item: item[0])
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(
        json.dumps(airports, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"Wrote {len(airports)} airports to {OUT_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
