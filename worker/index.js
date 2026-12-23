/**
 * Cloudflare Worker proxy for AA Seat Map Finder.
 *
 * Keeps AIRLABS_API_KEY secret on the edge and caches on-demand AirLabs route
 * lookups for 24 hours so the 1,000 req/month free tier covers thousands of
 * user searches.
 *
 * Endpoints:
 *   GET /api/flight?number=3354
 *   GET /api/route?origin=ORD&dest=COU
 */

const CACHE_TTL_SECONDS = 60 * 60 * 24; // 24 hours
const IATA_RE = /^[A-Z]{3}$/;
const FLIGHT_RE = /^[1-9]\d{0,3}$/;

function getCorsHeaders(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowedRaw = (env.ALLOWED_ORIGINS || "").trim();
    let allowOrigin = "";

    if (!allowedRaw || allowedRaw === "*") {
        allowOrigin = "*";
    } else {
        const allowed = allowedRaw.split(",").map((s) => s.trim()).filter(Boolean);
        if (allowed.includes(origin)) {
            allowOrigin = origin;
        } else if (!origin) {
            allowOrigin = allowed[0];
        }
    }

    const headers = {
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        Vary: "Origin",
    };
    if (allowOrigin) {
        headers["Access-Control-Allow-Origin"] = allowOrigin;
    }
    return headers;
}

function jsonResponse(body, status, corsHeaders, extraHeaders = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            ...corsHeaders,
            ...extraHeaders,
        },
    });
}

function normalizeRouteRow(r) {
    const origin = String(r.dep_iata || "").trim().toUpperCase();
    const destination = String(r.arr_iata || "").trim().toUpperCase();
    const flightNumber = String(r.flight_number || "").trim().replace(/^0+/, "");
    if (!IATA_RE.test(origin) || !IATA_RE.test(destination) || origin === destination) {
        return null;
    }
    return {
        flightNumber,
        origin,
        destination,
        dep: String(r.dep_time || "").trim().slice(0, 5),
        arr: String(r.arr_time || "").trim().slice(0, 5),
        durationMin: typeof r.duration === "number" ? Math.round(r.duration) : null,
        days: Array.isArray(r.days) ? r.days : [],
    };
}

function dedupeRoutes(rows) {
    const seen = new Map();
    for (const raw of rows) {
        const item = normalizeRouteRow(raw);
        if (!item) continue;
        const key = `${item.flightNumber}|${item.origin}|${item.destination}|${item.dep}`;
        if (!seen.has(key)) {
            seen.set(key, item);
        }
    }
    return Array.from(seen.values()).sort((a, b) => {
        if (a.dep && b.dep && a.dep !== b.dep) return a.dep.localeCompare(b.dep);
        return Number(a.flightNumber) - Number(b.flightNumber);
    });
}

async function fetchAirlabs(params, env) {
    if (!env.AIRLABS_API_KEY) {
        throw new Error("AIRLABS_API_KEY secret is not configured");
    }
    const qs = new URLSearchParams({
        airline_iata: "AA",
        ...params,
        api_key: env.AIRLABS_API_KEY,
    });
    const upstream = await fetch(`https://airlabs.co/api/v9/routes?${qs.toString()}`, {
        headers: { "User-Agent": "aa-seatmap-viewer-worker/1.0" },
    });
    if (!upstream.ok) {
        throw new Error(`Upstream AirLabs HTTP ${upstream.status}`);
    }
    const data = await upstream.json();
    if (data && data.error) {
        throw new Error(data.error.message || "AirLabs API error");
    }
    return Array.isArray(data?.response) ? data.response : [];
}

export default {
    async fetch(request, env, ctx) {
        const corsHeaders = getCorsHeaders(request, env);

        if (request.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: corsHeaders });
        }
        if (request.method !== "GET") {
            return jsonResponse({ error: "Method not allowed" }, 405, corsHeaders);
        }

        const url = new URL(request.url);
        const path = url.pathname.replace(/\/+$/, "");

        let cacheKeyUrl = null;
        let queryKind = null;
        let queryParams = null;

        if (path === "/api/flight") {
            const num = (url.searchParams.get("number") || "").trim().replace(/^0+/, "");
            if (!FLIGHT_RE.test(num)) {
                return jsonResponse(
                    { error: "Invalid flight number (expected 1-9999)" },
                    400,
                    corsHeaders
                );
            }
            queryKind = "flight";
            queryParams = { number: num };
            cacheKeyUrl = `${url.origin}/api/flight?number=${encodeURIComponent(num)}`;
        } else if (path === "/api/route") {
            const origin = (url.searchParams.get("origin") || "").trim().toUpperCase();
            const dest = (url.searchParams.get("dest") || "").trim().toUpperCase();
            if (!IATA_RE.test(origin) || !IATA_RE.test(dest) || origin === dest) {
                return jsonResponse(
                    { error: "Invalid origin or destination IATA code" },
                    400,
                    corsHeaders
                );
            }
            queryKind = "route";
            queryParams = { origin, dest };
            cacheKeyUrl = `${url.origin}/api/route?origin=${origin}&dest=${dest}`;
        } else if (path === "" || path === "/health") {
            return jsonResponse({ ok: true, service: "aa-seatmap-api" }, 200, corsHeaders);
        } else {
            return jsonResponse({ error: "Not found" }, 404, corsHeaders);
        }

        // 1. Check Cloudflare Edge Cache
        const cache = caches.default;
        const cacheKey = new Request(cacheKeyUrl, { method: "GET" });
        const cached = await cache.match(cacheKey);
        if (cached) {
            const hitHeaders = new Headers(cached.headers);
            for (const [k, v] of Object.entries(corsHeaders)) {
                hitHeaders.set(k, v);
            }
            hitHeaders.set("X-Cache", "HIT");
            return new Response(cached.body, { status: cached.status, headers: hitHeaders });
        }

        // 2. Fetch live from AirLabs
        try {
            let payload;
            if (queryKind === "flight") {
                const rawRows = await fetchAirlabs({ flight_number: queryParams.number }, env);
                const routes = dedupeRoutes(rawRows).map(({ origin, destination, dep, arr, durationMin, days }) => ({
                    origin,
                    destination,
                    dep,
                    arr,
                    durationMin,
                    days,
                }));
                payload = {
                    flightNumber: queryParams.number,
                    source: "airlabs",
                    routes,
                };
            } else {
                const rawRows = await fetchAirlabs(
                    { dep_iata: queryParams.origin, arr_iata: queryParams.dest },
                    env
                );
                const flights = dedupeRoutes(rawRows).map(({ flightNumber, dep, arr, durationMin, days }) => ({
                    flightNumber,
                    dep,
                    arr,
                    durationMin,
                    days,
                }));
                payload = {
                    origin: queryParams.origin,
                    destination: queryParams.dest,
                    source: "airlabs",
                    flights,
                };
            }

            const cacheHeaders = {
                "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
                "X-Cache": "MISS",
            };
            const response = jsonResponse(payload, 200, corsHeaders, cacheHeaders);
            ctx.waitUntil(cache.put(cacheKey, response.clone()));
            return response;
        } catch (err) {
            return jsonResponse(
                { error: "Failed to fetch live flight schedule" },
                502,
                corsHeaders
            );
        }
    },
};
