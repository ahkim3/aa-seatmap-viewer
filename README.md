# aa-seatmap-viewer

View the current seat map of any American Airlines flight — hosted on GitHub Pages with zero backend cost.

## Features
- **Airport Autocomplete**: Search 9,800+ airports by 3-letter IATA code, city, or airport name (`data/airports.json`).
- **AA Flight & Route Suggestions**: Enter an AA flight number to auto-fill its known route, or pick an origin/destination pair to see known AA flights on that route (`data/aa-flights.json`).
- **Scheduled Flight Data Pipeline (GitHub Actions)**: `.github/workflows/update-flight-data.yml` refreshes `data/aa-flights.json` from US DOT BTS public data (plus optional AirLabs / OpenSky supplements).
- **Smart Validation**: Date picker with quick chips (`Today`, `Tomorrow`, `+7d`), booking-window warnings, IATA validation, and origin ≠ destination checks.
- **Search History & Favorites**: Saved locally in `localStorage` with pinning, one-click form reload, direct seat-map launch, and shareable URLs.

## Local Preview
```bash
python3 -m http.server 8000
```
Open `http://localhost:8000` in your browser.
