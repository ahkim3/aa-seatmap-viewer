// Airport IATA code loader, ranked search, and AA flight dataset lookup.
// Primary airport data: data/airports.json (generated from airports.csv)
// AA flight data: data/aa-flights.json (updated nightly via GitHub Actions)

window.IATA_CODES = [];
window.IATA_CODE_TO_NAME = {};
window.IATA_AIRPORTS = [];
window.IATA_BY_CODE = {};
window.IATA_CODES_READY = false;

window.AA_FLIGHTS = {};
window.AA_ROUTE_TO_FLIGHTS = {};
window.AA_FLIGHTS_META = { updatedAt: null, source: "", count: 0 };
window.AA_FLIGHTS_READY = false;

const AA_PRIORITY_HUBS = new Set([
    "DFW", "CLT", "MIA", "ORD", "PHX", "PHL", "DCA", "LAX", "JFK", "LGA",
    "BOS", "AUS", "RDU", "SFO", "SEA", "DEN", "ATL", "LAS", "MCO", "LHR",
    "HNL", "OGG", "SJC", "SAN", "EWR", "IAD", "BWI", "IAH", "MSP", "DTW",
]);

// Metro-city aliases for major airports whose CSV city column uses a suburb/municipality
const MAJOR_CITY_ALIASES = {
    ORD: "Chicago",
    MDW: "Chicago",
    JFK: "New York NYC",
    LGA: "New York NYC",
    EWR: "New York Newark NYC",
    LAX: "Los Angeles LA",
    DFW: "Dallas Fort Worth",
    DCA: "Washington DC",
    IAD: "Washington DC Dulles",
    BWI: "Baltimore Washington DC",
    MIA: "Miami",
    SFO: "San Francisco Bay Area",
    BOS: "Boston",
    SEA: "Seattle Tacoma",
    LHR: "London Heathrow",
    LGW: "London Gatwick",
    CDG: "Paris",
    HND: "Tokyo Haneda",
    NRT: "Tokyo Narita",
    ICN: "Seoul Incheon",
    SYD: "Sydney",
    EZE: "Buenos Aires",
};

let _iataLoadPromise = null;
let _aaFlightsLoadPromise = null;

function _registerAirports(entries) {
    window.IATA_CODES = [];
    window.IATA_CODE_TO_NAME = {};
    window.IATA_AIRPORTS = [];
    window.IATA_BY_CODE = {};

    for (const [code, name, city, country] of entries) {
        if (!/^[A-Z]{3}$/.test(code)) continue;
        const alias = MAJOR_CITY_ALIASES[code] || "";
        const airport = {
            code,
            name: name || "",
            city: city || "",
            country: country || "",
            alias,
            searchText: `${code} ${name || ""} ${city || ""} ${alias} ${country || ""}`.toLowerCase(),
            isHub: AA_PRIORITY_HUBS.has(code),
        };
        window.IATA_CODES.push(code);
        if (airport.name) window.IATA_CODE_TO_NAME[code] = airport.name;
        window.IATA_AIRPORTS.push(airport);
        window.IATA_BY_CODE[code] = airport;
    }
    window.IATA_CODES_READY = true;
}

function _parseCsvAirports(csv) {
    const entries = [];
    const lines = csv.split(/\r?\n/).filter(Boolean);
    for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(",");
        const code = cols[0]?.replace(/"/g, "").trim().toUpperCase();
        const name = cols[2]?.replace(/"/g, "").trim() || "";
        const country = cols[9]?.replace(/"/g, "").trim().toUpperCase() || "";
        const city = cols[10]?.replace(/"/g, "").trim() || "";
        if (/^[A-Z]{3}$/.test(code)) {
            entries.push([code, name, city, country]);
        }
    }
    return entries;
}

window.loadIataCodes = function () {
    if (window.IATA_CODES_READY) return Promise.resolve();
    if (_iataLoadPromise) return _iataLoadPromise;

    _iataLoadPromise = fetch("data/airports.json")
        .then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
        })
        .then((rows) => {
            _registerAirports(rows);
        })
        .catch(() =>
            fetch("airports.csv")
                .then((res) => {
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    return res.text();
                })
                .then((csv) => {
                    _registerAirports(_parseCsvAirports(csv));
                })
        )
        .catch((err) => {
            _iataLoadPromise = null;
            console.warn("Failed to load airport data:", err);
        });

    return _iataLoadPromise;
};

window.isValidAirportCode = function (code) {
    if (!code) return false;
    const normalized = String(code).trim().toUpperCase();
    return /^[A-Z]{3}$/.test(normalized) && Boolean(window.IATA_BY_CODE[normalized]);
};

window.getAirportInfo = function (code) {
    if (!code) return null;
    return window.IATA_BY_CODE[String(code).trim().toUpperCase()] || null;
};

window.getAirportName = function (code) {
    const info = window.getAirportInfo(code);
    if (!info) return "";
    if (info.city && !info.name.toLowerCase().includes(info.city.toLowerCase())) {
        return `${info.name} (${info.city}${info.country ? ", " + info.country : ""})`;
    }
    return info.country ? `${info.name} (${info.country})` : info.name;
};

window.searchAirports = function (query, limit = 8) {
    const q = String(query || "").trim().toLowerCase();
    if (!q || !window.IATA_CODES_READY) return [];

    const scored = [];
    for (const airport of window.IATA_AIRPORTS) {
        const codeLower = airport.code.toLowerCase();
        const cityLower = airport.city.toLowerCase();
        const nameLower = airport.name.toLowerCase();
        const aliasLower = (airport.alias || "").toLowerCase();
        let score = -1;

        if (codeLower === q) {
            score = 1000;
        } else if (codeLower.startsWith(q)) {
            score = 700;
        } else if (cityLower.startsWith(q) || aliasLower.startsWith(q)) {
            score = 500;
        } else if (nameLower.startsWith(q)) {
            score = 450;
        } else if (airport.searchText.includes(q)) {
            score = 200;
        }

        if (score > 0) {
            if (airport.isHub) score += 80;
            if (airport.country === "US") score += 20;
            scored.push({ airport, score });
        }
    }

    scored.sort((a, b) => b.score - a.score || a.airport.code.localeCompare(b.airport.code));
    return scored.slice(0, limit).map((item) => item.airport);
};

window.loadAaFlights = function () {
    if (window.AA_FLIGHTS_READY) return Promise.resolve();
    if (_aaFlightsLoadPromise) return _aaFlightsLoadPromise;

    _aaFlightsLoadPromise = fetch("data/aa-flights.json")
        .then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
        })
        .then((payload) => {
            const flights = (payload && typeof payload.flights === "object") ? payload.flights : {};
            window.AA_FLIGHTS = flights;
            window.AA_ROUTE_TO_FLIGHTS = {};

            let count = 0;
            for (const [flightNum, routes] of Object.entries(flights)) {
                if (!Array.isArray(routes)) continue;
                count += 1;
                for (const route of routes) {
                    if (!route || !route.o || !route.d) continue;
                    const key = `${route.o}-${route.d}`;
                    if (!window.AA_ROUTE_TO_FLIGHTS[key]) {
                        window.AA_ROUTE_TO_FLIGHTS[key] = [];
                    }
                    window.AA_ROUTE_TO_FLIGHTS[key].push({
                        flightNumber: flightNum,
                        dep: route.dep || "",
                        depTz: route.dtz || "",
                        arr: route.arr || "",
                        arrTz: route.atz || "",
                        durationMin: route.dur || null,
                    });
                }
            }

            for (const key of Object.keys(window.AA_ROUTE_TO_FLIGHTS)) {
                window.AA_ROUTE_TO_FLIGHTS[key].sort((a, b) => {
                    if (a.dep && b.dep && a.dep !== b.dep) {
                        return a.dep.localeCompare(b.dep);
                    }
                    return Number(a.flightNumber) - Number(b.flightNumber);
                });
            }

            window.AA_FLIGHTS_META = {
                updatedAt: payload.updatedAt || null,
                source: payload.source || "",
                count,
            };
            window.AA_FLIGHTS_READY = true;
        })
        .catch((err) => {
            _aaFlightsLoadPromise = null;
            console.warn("Failed to load AA flight dataset:", err);
        });

    return _aaFlightsLoadPromise;
};

window.getRoutesForFlight = function (flightNumber) {
    const clean = String(flightNumber || "").trim().replace(/^0+/, "");
    if (!clean || !window.AA_FLIGHTS_READY) return [];
    const routes = window.AA_FLIGHTS[clean];
    if (!Array.isArray(routes)) return [];
    return routes.map((r) => ({
        origin: r.o,
        destination: r.d,
        lastSeen: r.s || "",
        count: r.c || 1,
        dep: r.dep || "",
        depTz: r.dtz || "",
        arr: r.arr || "",
        arrTz: r.atz || "",
        durationMin: r.dur || null,
        seed: Boolean(r.seed),
    }));
};

window.getFlightsForRoute = function (origin, destination) {
    if (!origin || !destination || !window.AA_FLIGHTS_READY) return [];
    const key = `${String(origin).trim().toUpperCase()}-${String(destination).trim().toUpperCase()}`;
    return window.AA_ROUTE_TO_FLIGHTS[key] || [];
};

if (typeof module !== "undefined") {
    module.exports = {
        loadIataCodes: window.loadIataCodes,
        isValidAirportCode: window.isValidAirportCode,
        getAirportInfo: window.getAirportInfo,
        getAirportName: window.getAirportName,
        searchAirports: window.searchAirports,
        loadAaFlights: window.loadAaFlights,
        getRoutesForFlight: window.getRoutesForFlight,
        getFlightsForRoute: window.getFlightsForRoute,
    };
}
