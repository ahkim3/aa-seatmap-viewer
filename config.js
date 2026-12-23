// Runtime configuration for AA Flight Seat Map Finder.
// Set LIVE_API_BASE_URL to your deployed Cloudflare Worker URL
// (e.g. "https://aa-seatmap-api.<your-subdomain>.workers.dev") to enable
// live on-demand AirLabs schedule lookups. Leave empty "" to use only the
// static data/aa-flights.json dataset.
window.APP_CONFIG = {
    LIVE_API_BASE_URL: "https://aa-seatmap-api.aa-andrewkim.workers.dev",
};
