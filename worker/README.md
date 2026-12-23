# AA Seat Map Live API (Cloudflare Worker)

A lightweight, $0 Cloudflare Worker that proxies on-demand American Airlines
schedule lookups to AirLabs without exposing `AIRLABS_API_KEY` in client-side
GitHub Pages code. Responses are cached at the Cloudflare edge for 24 hours.

## Endpoints
- `GET /api/flight?number=3354` — current AA routes & scheduled gate times for a flight number
- `GET /api/route?origin=ORD&dest=COU` — current AA flights operating a route

## Deploy in 2 Minutes (Free Tier)

### Option A: CLI (`wrangler`)
```bash
cd worker
npx wrangler login
npx wrangler secret put AIRLABS_API_KEY   # paste your AirLabs key
npx wrangler deploy
```

### Option B: Cloudflare Dashboard (No CLI needed)
1. Go to **Cloudflare Dashboard → Workers & Pages → Create → Create Worker** and name it `aa-seatmap-api`.
2. Paste the contents of `worker/index.js` and click **Deploy**.
3. Under **Settings → Variables and Secrets**, add:
   - **Secret**: `AIRLABS_API_KEY` = your AirLabs API key
   - **Variable**: `ALLOWED_ORIGINS` = `https://aa.andrewkim.tech,https://ahkim3.github.io,http://localhost:8000,http://127.0.0.1:8000`

## Connect to the Frontend
Copy your deployed Worker URL (e.g. `https://aa-seatmap-api.<your-subdomain>.workers.dev`) into `config.js`:

```js
window.APP_CONFIG = {
    LIVE_API_BASE_URL: "https://aa-seatmap-api.<your-subdomain>.workers.dev",
};
```
