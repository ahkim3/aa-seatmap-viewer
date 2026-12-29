// AA Flight Seat Map Finder — App Logic

const AA_BASE_URL = "https://www.aa.com/seats/view";
const FLIGHTAWARE_BASE_URL = "https://www.flightaware.com/live/flight/AAL";
const HISTORY_STORAGE_KEY = "aa_seatmap_history_v1";
const MAX_HISTORY_ITEMS = 12;
const AA_BOOKING_WINDOW_DAYS = 331;

// --- DOM References ---
const formEl = document.getElementById("seatViewForm");
const flightInput = document.getElementById("flightNumber");
const dateInput = document.getElementById("departureDate");
const dateHintEl = document.getElementById("dateHint");
const originInput = document.getElementById("originAirport");
const destInput = document.getElementById("destinationAirport");
const originNameEl = document.getElementById("originAirportName");
const destNameEl = document.getElementById("destinationAirportName");
const swapBtn = document.getElementById("swapAirportsBtn");
const flightSuggestionBar = document.getElementById("flightSuggestionBar");
const routeFlightsBar = document.getElementById("routeFlightsBar");
const routeFlightsLabel = document.getElementById("routeFlightsLabel");
const routeFlightsList = document.getElementById("routeFlightsList");
const openInNewTabCheckbox = document.getElementById("openInNewTab");
const clearFormBtn = document.getElementById("clearFormBtn");
const copyShareLinkBtn = document.getElementById("copyShareLinkBtn");
const copyShareLinkText = document.getElementById("copyShareLinkText");
const historySectionEl = document.getElementById("historySection");
const historyListEl = document.getElementById("historyList");
const clearHistoryBtn = document.getElementById("clearHistoryBtn");
const modalEl = document.getElementById("messageModal");
const modalTitleEl = document.getElementById("modalTitle");
const modalBodyEl = document.getElementById("modalBody");
const closeModalBtn = document.getElementById("closeModalBtn");

/**
 * Utility function to display a custom error message using the modal.
 * @param {string} title - The title of the message.
 * @param {string} body - The body/content of the message.
 */
function showMessage(title, body) {
    modalTitleEl.textContent = title;
    modalBodyEl.textContent = body;
    modalEl.style.display = "flex";
    closeModalBtn.focus();
}

function hideMessage() {
    modalEl.style.display = "none";
}

closeModalBtn.addEventListener("click", hideMessage);
modalEl.addEventListener("click", (e) => {
    if (e.target === modalEl) hideMessage();
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modalEl.style.display === "flex") {
        hideMessage();
    }
});

// --- Date & Time Utilities ---
function formatLocalDate(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function getOffsetDateString(offsetDays) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + offsetDays);
    return formatLocalDate(d);
}

function parseIsoDate(isoStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(isoStr || "")) return null;
    const [y, m, d] = isoStr.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
        return null;
    }
    return { year: y, month: m, day: d, date: dt };
}

function formatShortDate(isoStr) {
    const parsed = parseIsoDate(isoStr);
    if (!parsed) return isoStr || "";
    return parsed.date.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
    });
}

function formatDuration(minutes) {
    if (!minutes || minutes <= 0) return "";
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
}

function formatRouteSchedule(route) {
    const parts = [];
    if (route.dep && route.arr) {
        const depStr = route.depTz ? `${route.dep} ${route.depTz}` : route.dep;
        const arrStr = route.arrTz ? `${route.arr} ${route.arrTz}` : route.arr;
        parts.push(`${depStr}–${arrStr}`);
    } else if (route.dep) {
        parts.push(`Dep ${route.dep}${route.depTz ? " " + route.depTz : ""}`);
    }
    if (route.durationMin) {
        parts.push(formatDuration(route.durationMin));
    }
    if (route.lastSeen) {
        const parsed = parseIsoDate(route.lastSeen);
        const now = new Date();
        if (
            parsed &&
            (parsed.year !== now.getFullYear() || parsed.month !== now.getMonth() + 1)
        ) {
            const monthLabel = parsed.date.toLocaleDateString(undefined, {
                month: "short",
                year: "numeric",
            });
            parts.push(monthLabel);
        }
    }
    return parts.join(", ");
}

const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function getSelectedDayKey() {
    const parsed = parseIsoDate(dateInput.value);
    if (!parsed) return "";
    return DAY_KEYS[parsed.date.getDay()] || "";
}

function filterBySelectedDay(items) {
    const dayKey = getSelectedDayKey();
    if (!dayKey || !Array.isArray(items) || !items.length) {
        return { matched: items || [], dayFilteredOut: false };
    }
    const hasDaysInfo = items.some((i) => Array.isArray(i.days) && i.days.length > 0);
    if (!hasDaysInfo) {
        return { matched: items, dayFilteredOut: false };
    }
    const matching = items.filter(
        (i) => !Array.isArray(i.days) || !i.days.length || i.days.includes(dayKey)
    );
    if (matching.length) {
        return { matched: matching, dayFilteredOut: false };
    }
    return { matched: items, dayFilteredOut: true };
}

function updateDateHint() {
    const parsed = parseIsoDate(dateInput.value);
    if (!parsed) {
        dateHintEl.classList.add("hidden");
        dateHintEl.textContent = "";
        return;
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diffDays = Math.round((parsed.date - today) / 86400000);

    if (diffDays < 0) {
        dateHintEl.textContent =
            "This date is in the past; AA seat maps are usually only available for upcoming flights.";
        dateHintEl.classList.remove("hidden");
    } else if (diffDays > AA_BOOKING_WINDOW_DAYS) {
        dateHintEl.textContent =
            "AA typically publishes seat maps up to 331 days in advance.";
        dateHintEl.classList.remove("hidden");
    } else {
        dateHintEl.classList.add("hidden");
        dateHintEl.textContent = "";
    }
}

document.querySelectorAll("[data-date-offset]").forEach((btn) => {
    btn.addEventListener("click", () => {
        const offset = Number(btn.getAttribute("data-date-offset") || 0);
        dateInput.value = getOffsetDateString(offset);
        updateDateHint();
        updateFlightSuggestions(true);
        updateRouteFlightChips(true);
    });
});
dateInput.addEventListener("change", () => {
    updateDateHint();
    updateFlightSuggestions(true);
    updateRouteFlightChips(true);
});

// --- Airport Name & Autocomplete ---
function showAirportName(inputEl, displayEl) {
    const code = inputEl.value.trim().toUpperCase();
    if (!code || code.length !== 3) {
        displayEl.textContent = "";
        return;
    }
    window.loadIataCodes().then(() => {
        const name = window.getAirportName(code);
        displayEl.textContent = name || "Unknown airport code";
        displayEl.className = name
            ? "text-xs text-gray-500 mt-1 min-h-[1.2em] leading-snug break-words"
            : "text-xs text-red-500 mt-1 min-h-[1.2em] leading-snug break-words";
    });
}

function setupAirportAutocomplete(inputEl, dropdownEl, displayEl) {
    let activeIndex = -1;
    let currentItems = [];

    function closeDropdown() {
        dropdownEl.classList.add("hidden");
        dropdownEl.innerHTML = "";
        activeIndex = -1;
        currentItems = [];
    }

    function selectAirport(airport) {
        inputEl.value = airport.code;
        closeDropdown();
        showAirportName(inputEl, displayEl);
        updateFlightSuggestions();
        updateRouteFlightChips();
    }

    function renderDropdown(items) {
        currentItems = items;
        activeIndex = -1;
        if (!items.length) {
            closeDropdown();
            return;
        }
        dropdownEl.innerHTML = "";
        items.forEach((airport, idx) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.role = "option";
            btn.className = "autocomplete-item";
            btn.innerHTML = `
                <span class="font-semibold text-xs text-aa-blue w-9 pt-0.5 shrink-0">${airport.code}</span>
                <span class="min-w-0 flex-1">
                    <span class="block text-xs text-gray-800 leading-snug break-words">${escapeHtml(airport.name)}</span>
                    <span class="block text-[11px] text-gray-400 leading-snug break-words">${escapeHtml(
                        [airport.city, airport.country].filter(Boolean).join(", ")
                    )}</span>
                </span>
            `;
            btn.addEventListener("mousedown", (e) => {
                e.preventDefault();
                selectAirport(airport);
            });
            btn.addEventListener("mouseenter", () => {
                activeIndex = idx;
                highlightActive();
            });
            dropdownEl.appendChild(btn);
        });
        dropdownEl.classList.remove("hidden");
    }

    function highlightActive() {
        const children = dropdownEl.querySelectorAll(".autocomplete-item");
        children.forEach((el, idx) => {
            el.classList.toggle("is-active", idx === activeIndex);
            if (idx === activeIndex) {
                el.scrollIntoView({ block: "nearest" });
            }
        });
    }

    inputEl.addEventListener("input", () => {
        const raw = inputEl.value.trim();
        if (/^[a-zA-Z]{1,3}$/.test(raw)) {
            inputEl.value = raw.toUpperCase();
        }
        showAirportName(inputEl, displayEl);
        updateFlightSuggestions();
        updateRouteFlightChips();

        if (raw.length < 2) {
            closeDropdown();
            return;
        }
        window.loadIataCodes().then(() => {
            renderDropdown(window.searchAirports(raw, 8));
        });
    });

    inputEl.addEventListener("keydown", (e) => {
        if (dropdownEl.classList.contains("hidden") || !currentItems.length) return;

        if (e.key === "ArrowDown") {
            e.preventDefault();
            activeIndex = (activeIndex + 1) % currentItems.length;
            highlightActive();
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            activeIndex = (activeIndex - 1 + currentItems.length) % currentItems.length;
            highlightActive();
        } else if (e.key === "Enter") {
            if (activeIndex >= 0 && currentItems[activeIndex]) {
                e.preventDefault();
                selectAirport(currentItems[activeIndex]);
            }
        } else if (e.key === "Escape") {
            closeDropdown();
        }
    });

    inputEl.addEventListener("blur", () => {
        setTimeout(() => {
            const val = inputEl.value.trim();
            if (val.length === 3) {
                inputEl.value = val.toUpperCase();
                showAirportName(inputEl, displayEl);
            }
            closeDropdown();
        }, 120);
    });
}

setupAirportAutocomplete(
    originInput,
    document.getElementById("originDropdown"),
    originNameEl
);
setupAirportAutocomplete(
    destInput,
    document.getElementById("destinationDropdown"),
    destNameEl
);

// --- Swap Button ---
swapBtn.addEventListener("click", () => {
    const temp = originInput.value;
    originInput.value = destInput.value;
    destInput.value = temp;
    showAirportName(originInput, originNameEl);
    showAirportName(destInput, destNameEl);
    updateFlightSuggestions();
    updateRouteFlightChips();
});

// --- Live API Lookup (Cloudflare Worker -> AirLabs, with static fallback) ---
const liveFlightCache = new Map();
const liveRouteCache = new Map();
let liveFlightTimer = null;
let liveRouteTimer = null;
let liveFlightAbort = null;
let liveRouteAbort = null;

function getLiveApiBaseUrl() {
    const raw = (window.APP_CONFIG && window.APP_CONFIG.LIVE_API_BASE_URL) || "";
    return String(raw).trim().replace(/\/+$/, "");
}

const liveFlightFailed = new Set();
const liveRouteFailed = new Set();

function scheduleLiveFlightLookup(flightNum) {
    const baseUrl = getLiveApiBaseUrl();
    if (!baseUrl || !/^[1-9]\d{0,3}$/.test(flightNum)) return;
    if (liveFlightCache.has(flightNum)) return;

    clearTimeout(liveFlightTimer);
    if (liveFlightAbort) liveFlightAbort.abort();

    liveFlightTimer = setTimeout(async () => {
        const controller = new AbortController();
        liveFlightAbort = controller;
        try {
            const res = await fetch(
                `${baseUrl}/api/flight?number=${encodeURIComponent(flightNum)}`,
                { signal: controller.signal }
            );
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            if (Array.isArray(data?.routes)) {
                liveFlightFailed.delete(flightNum);
                liveFlightCache.set(flightNum, data.routes);
                if (flightInput.value.trim().replace(/^0+/, "") === flightNum) {
                    updateFlightSuggestions(true);
                }
            }
        } catch (err) {
            if (err && err.name !== "AbortError") {
                liveFlightFailed.add(flightNum);
                console.warn("Live flight lookup unavailable:", err);
                if (flightInput.value.trim().replace(/^0+/, "") === flightNum) {
                    updateFlightSuggestions(true);
                }
            }
        }
    }, 400);
}

function scheduleLiveRouteLookup(origin, dest) {
    const baseUrl = getLiveApiBaseUrl();
    if (!baseUrl || !window.isValidAirportCode(origin) || !window.isValidAirportCode(dest)) {
        return;
    }
    const key = `${origin}-${dest}`;
    if (liveRouteCache.has(key)) return;

    clearTimeout(liveRouteTimer);
    if (liveRouteAbort) liveRouteAbort.abort();

    liveRouteTimer = setTimeout(async () => {
        const controller = new AbortController();
        liveRouteAbort = controller;
        try {
            const res = await fetch(
                `${baseUrl}/api/route?origin=${encodeURIComponent(origin)}&dest=${encodeURIComponent(dest)}`,
                { signal: controller.signal }
            );
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            if (Array.isArray(data?.flights)) {
                liveRouteFailed.delete(key);
                liveRouteCache.set(key, data.flights);
                if (
                    originInput.value.trim().toUpperCase() === origin &&
                    destInput.value.trim().toUpperCase() === dest
                ) {
                    updateRouteFlightChips(true);
                }
            }
        } catch (err) {
            if (err && err.name !== "AbortError") {
                liveRouteFailed.add(key);
                console.warn("Live route lookup unavailable:", err);
                if (
                    originInput.value.trim().toUpperCase() === origin &&
                    destInput.value.trim().toUpperCase() === dest
                ) {
                    updateRouteFlightChips(true);
                }
            }
        }
    }, 300);
}

// --- Flight & Route Suggestions ---
function updateFlightSuggestions(skipLiveFetch = false) {
    const flightNum = flightInput.value.trim().replace(/^0+/, "");
    if (!flightNum) {
        flightSuggestionBar.classList.add("hidden");
        flightSuggestionBar.innerHTML = "";
        return;
    }

    const liveEnabled = Boolean(getLiveApiBaseUrl());
    if (!skipLiveFetch) {
        scheduleLiveFlightLookup(flightNum);
    }

    const verifyLink = `<a href="${FLIGHTAWARE_BASE_URL}${encodeURIComponent(
        flightNum
    )}" target="_blank" rel="noopener noreferrer" class="text-aa-blue hover:underline shrink-0">Verify on FlightAware</a>`;

    const hasLive = liveFlightCache.has(flightNum);
    const liveErrored = liveFlightFailed.has(flightNum);

    // When live API is enabled, wait for it instead of flashing stale static BTS rows
    if (liveEnabled && !hasLive && !liveErrored) {
        flightSuggestionBar.className =
            "mt-2 text-xs text-gray-500 flex items-center justify-between gap-2";
        flightSuggestionBar.innerHTML = `
            <span>Checking schedule for AA ${escapeHtml(flightNum)}...</span>
            ${verifyLink}
        `;
        return;
    }

    const rawRoutes = hasLive
        ? liveFlightCache.get(flightNum)
        : window.AA_FLIGHTS_READY
          ? window.getRoutesForFlight(flightNum)
          : [];

    const { matched: routes, dayFilteredOut } = filterBySelectedDay(rawRoutes);

    if (!routes.length) {
        flightSuggestionBar.className =
            "mt-2 text-xs text-gray-500 flex items-center justify-between gap-2";
        flightSuggestionBar.innerHTML = `
            <span>No scheduled route found for AA ${escapeHtml(flightNum)}.</span>
            ${verifyLink}
        `;
        return;
    }

    const curOrigin = originInput.value.trim().toUpperCase();
    const curDest = destInput.value.trim().toUpperCase();
    const matchedRoute = routes.find(
        (r) => r.origin === curOrigin && r.destination === curDest
    );

    if (matchedRoute && !dayFilteredOut) {
        const sched = formatRouteSchedule(matchedRoute);
        flightSuggestionBar.className =
            "mt-2 text-xs text-gray-600 flex flex-wrap items-center justify-between gap-2 bg-aa-light px-3 py-2 rounded-lg";
        flightSuggestionBar.innerHTML = `
            <span><strong class="text-aa-dark">AA ${escapeHtml(flightNum)}</strong>: ${matchedRoute.origin} → ${matchedRoute.destination}${sched ? ` (${escapeHtml(sched)})` : ""}</span>
            ${verifyLink}
        `;
        return;
    }

    const hasDifferentRoute =
        curOrigin.length === 3 && curDest.length === 3 && !matchedRoute;

    flightSuggestionBar.className =
        hasDifferentRoute || dayFilteredOut
            ? "mt-2 text-xs text-amber-800 bg-amber-50 px-3 py-2 rounded-lg space-y-1.5"
            : "mt-2 text-xs text-gray-600 bg-aa-light px-3 py-2 rounded-lg space-y-1.5";

    const rowsHtml = routes
        .map((r) => {
            const sched = formatRouteSchedule(r);
            return `
            <div class="flex flex-wrap items-center justify-between gap-2">
                <span><strong>${r.origin} → ${r.destination}</strong>${sched ? ` (${escapeHtml(sched)})` : ""}</span>
                <button
                    type="button"
                    data-autofill-origin="${r.origin}"
                    data-autofill-dest="${r.destination}"
                    class="text-aa-blue font-semibold hover:underline"
                >
                    Auto-fill
                </button>
            </div>`;
        })
        .join("");

    let label = `Suggested route for AA ${escapeHtml(flightNum)}:`;
    if (dayFilteredOut) {
        const dayName = getSelectedDayKey().replace(/^./, (c) => c.toUpperCase());
        label = `Heads up: AA ${escapeHtml(flightNum)} does not typically operate on ${dayName}:`;
    } else if (hasDifferentRoute) {
        label = `Heads up: AA ${escapeHtml(flightNum)} usually flies:`;
    }

    flightSuggestionBar.innerHTML = `
        <div class="flex items-center justify-between gap-2">
            <span>${label}</span>
            ${verifyLink}
        </div>
        <div class="space-y-1">${rowsHtml}</div>
    `;

    flightSuggestionBar.querySelectorAll("[data-autofill-origin]").forEach((btn) => {
        btn.addEventListener("click", () => {
            originInput.value = btn.getAttribute("data-autofill-origin");
            destInput.value = btn.getAttribute("data-autofill-dest");
            showAirportName(originInput, originNameEl);
            showAirportName(destInput, destNameEl);
            updateFlightSuggestions(true);
            updateRouteFlightChips();
        });
    });
}

function updateRouteFlightChips(skipLiveFetch = false) {
    const origin = originInput.value.trim().toUpperCase();
    const dest = destInput.value.trim().toUpperCase();
    if (origin.length !== 3 || dest.length !== 3 || origin === dest) {
        routeFlightsBar.classList.add("hidden");
        routeFlightsList.innerHTML = "";
        return;
    }

    const liveEnabled = Boolean(getLiveApiBaseUrl());
    if (!skipLiveFetch) {
        scheduleLiveRouteLookup(origin, dest);
    }

    const key = `${origin}-${dest}`;
    const hasLive = liveRouteCache.has(key);
    const liveErrored = liveRouteFailed.has(key);

    if (liveEnabled && !hasLive && !liveErrored) {
        routeFlightsLabel.textContent = `Checking flights on ${origin} → ${dest}...`;
        routeFlightsList.innerHTML = "";
        routeFlightsBar.classList.remove("hidden");
        return;
    }

    const rawFlights = hasLive
        ? liveRouteCache.get(key)
        : window.AA_FLIGHTS_READY
          ? window.getFlightsForRoute(origin, dest)
          : [];

    const { matched: flights } = filterBySelectedDay(rawFlights);

    if (!flights.length) {
        routeFlightsBar.classList.add("hidden");
        routeFlightsList.innerHTML = "";
        return;
    }

    routeFlightsLabel.textContent = `Flights on ${origin} → ${dest}:`;
    routeFlightsList.innerHTML = "";
    const activeFlight = flightInput.value.trim().replace(/^0+/, "");

    flights.slice(0, 12).forEach((entry) => {
        const chip = document.createElement("button");
        chip.type = "button";
        const isSelected = entry.flightNumber === activeFlight;
        chip.className = isSelected
            ? "px-2.5 py-1 rounded-md text-xs font-semibold bg-aa-blue text-white"
            : "px-2.5 py-1 rounded-md text-xs text-aa-dark bg-aa-light hover:bg-gray-200 transition";
        chip.textContent = entry.dep
            ? `AA ${entry.flightNumber} (${entry.dep})`
            : `AA ${entry.flightNumber}`;
        chip.addEventListener("click", () => {
            flightInput.value = entry.flightNumber;
            updateFlightSuggestions();
            updateRouteFlightChips(true);
        });
        routeFlightsList.appendChild(chip);
    });

    routeFlightsBar.classList.remove("hidden");
}

flightInput.addEventListener("input", () => {
    flightInput.value = flightInput.value.replace(/\D/g, "").slice(0, 4);
    updateFlightSuggestions();
    updateRouteFlightChips();
});

// --- URL Construction & Validation ---
function buildAaSeatmapUrl(flightNumber, month, day, origin, dest) {
    const params = new URLSearchParams({
        flightNumber: String(flightNumber),
        departureMonth: String(month),
        departureDay: String(day),
        originAirport: origin,
        destinationAirport: dest,
    });
    return `${AA_BASE_URL}?${params.toString()}`;
}

function buildShareUrl(flightNumber, isoDate, origin, dest) {
    const url = new URL(window.location.href);
    url.search = "";
    if (flightNumber) url.searchParams.set("flight", flightNumber);
    if (isoDate) url.searchParams.set("date", isoDate);
    if (origin) url.searchParams.set("origin", origin);
    if (dest) url.searchParams.set("dest", dest);
    return url.toString();
}

function validateFormValues() {
    const flightNumber = flightInput.value.trim().replace(/^0+/, "");
    const isoDate = dateInput.value.trim();
    const origin = originInput.value.trim().toUpperCase();
    const dest = destInput.value.trim().toUpperCase();

    if (!flightNumber || !isoDate || !origin || !dest) {
        return {
            error: {
                title: "Missing Information",
                body: "Please fill in all the required fields before submitting.",
            },
        };
    }

    const numVal = Number(flightNumber);
    if (!/^\d{1,4}$/.test(flightNumber) || numVal < 1 || numVal > 9999) {
        return {
            error: {
                title: "Invalid Flight Number",
                body: "AA flight numbers must be between 1 and 9999.",
            },
        };
    }

    const parsedDate = parseIsoDate(isoDate);
    if (!parsedDate) {
        return {
            error: {
                title: "Invalid Date",
                body: "Please select a valid departure date.",
            },
        };
    }

    if (!window.isValidAirportCode(origin) || !window.isValidAirportCode(dest)) {
        return {
            error: {
                title: "Invalid Airport Code",
                body: "Airport codes must be real IATA 3-letter codes. Please check your entries.",
            },
        };
    }

    if (origin === dest) {
        return {
            error: {
                title: "Invalid Route",
                body: `Origin and destination airports cannot both be ${origin}.`,
            },
        };
    }

    return {
        flightNumber,
        isoDate,
        month: parsedDate.month,
        day: parsedDate.day,
        origin,
        dest,
    };
}

// --- Search History (localStorage) ---
function loadHistory() {
    try {
        const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
        const parsed = JSON.parse(raw || "[]");
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function saveHistory(items) {
    try {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items));
    } catch (err) {
        console.warn("Could not save history:", err);
    }
}

function addHistoryEntry(entry) {
    const items = loadHistory();
    const key = `${entry.flightNumber}|${entry.isoDate}|${entry.origin}|${entry.dest}`;
    const existing = items.find(
        (item) =>
            `${item.flightNumber}|${item.isoDate}|${item.origin}|${item.dest}` === key
    );
    const pinned = existing ? Boolean(existing.pinned) : false;
    const filtered = items.filter(
        (item) =>
            `${item.flightNumber}|${item.isoDate}|${item.origin}|${item.dest}` !== key
    );

    const next = [
        {
            flightNumber: entry.flightNumber,
            isoDate: entry.isoDate,
            origin: entry.origin,
            dest: entry.dest,
            pinned,
            savedAt: Date.now(),
        },
        ...filtered,
    ];

    const pinnedItems = next.filter((i) => i.pinned);
    const unpinnedItems = next.filter((i) => !i.pinned).slice(0, MAX_HISTORY_ITEMS);
    saveHistory([...pinnedItems, ...unpinnedItems]);
    renderHistory();
}

function renderHistory() {
    const items = loadHistory();
    items.sort(
        (a, b) =>
            Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
            (b.savedAt || 0) - (a.savedAt || 0)
    );

    historyListEl.innerHTML = "";
    historySectionEl.classList.toggle("hidden", items.length === 0);
    const hasUnpinned = items.some((i) => !i.pinned);
    clearHistoryBtn.classList.toggle("hidden", !hasUnpinned);

    items.forEach((item) => {
        const row = document.createElement("div");
        row.className =
            "flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-aa-light hover:bg-gray-100 transition";

        const parsedDate = parseIsoDate(item.isoDate);
        const aaUrl = parsedDate
            ? buildAaSeatmapUrl(
                  item.flightNumber,
                  parsedDate.month,
                  parsedDate.day,
                  item.origin,
                  item.dest
              )
            : "#";

        row.innerHTML = `
            <div class="flex items-center gap-2 min-w-0 flex-1">
                <button
                    type="button"
                    data-action="pin"
                    title="${item.pinned ? "Unpin" : "Pin"}"
                    class="text-sm ${item.pinned ? "text-amber-500" : "text-gray-300 hover:text-amber-400"} shrink-0"
                >
                    <i class="bi ${item.pinned ? "bi-star-fill" : "bi-star"}"></i>
                </button>
                <button
                    type="button"
                    data-action="fill"
                    class="text-left min-w-0 flex-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-sm text-aa-dark hover:text-aa-blue"
                >
                    <span class="whitespace-nowrap">
                        <span class="font-semibold">AA ${escapeHtml(item.flightNumber)}</span>
                        <span class="text-gray-500 mx-1">·</span>
                        <span>${escapeHtml(item.origin)} → ${escapeHtml(item.dest)}</span>
                    </span>
                    <span class="text-gray-400 text-xs whitespace-nowrap">${escapeHtml(formatShortDate(item.isoDate))}</span>
                </button>
            </div>
            <div class="flex items-center gap-1 shrink-0">
                <a
                    href="${escapeHtml(aaUrl)}"
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open seat map"
                    class="p-1 text-gray-400 hover:text-aa-blue"
                >
                    <i class="bi bi-box-arrow-up-right text-xs"></i>
                </a>
                <button
                    type="button"
                    data-action="delete"
                    title="Remove"
                    class="p-1 text-gray-400 hover:text-red-500"
                >
                    <i class="bi bi-x-lg text-xs"></i>
                </button>
            </div>
        `;

        const key = `${item.flightNumber}|${item.isoDate}|${item.origin}|${item.dest}`;
        row.querySelector('[data-action="pin"]').addEventListener("click", () => {
            const all = loadHistory().map((h) =>
                `${h.flightNumber}|${h.isoDate}|${h.origin}|${h.dest}` === key
                    ? { ...h, pinned: !h.pinned }
                    : h
            );
            saveHistory(all);
            renderHistory();
        });

        row.querySelector('[data-action="fill"]').addEventListener("click", () => {
            flightInput.value = item.flightNumber;
            dateInput.value = item.isoDate;
            originInput.value = item.origin;
            destInput.value = item.dest;
            updateDateHint();
            showAirportName(originInput, originNameEl);
            showAirportName(destInput, destNameEl);
            updateFlightSuggestions();
            updateRouteFlightChips();
            window.scrollTo({ top: 0, behavior: "smooth" });
        });

        row.querySelector('[data-action="delete"]').addEventListener("click", () => {
            const all = loadHistory().filter(
                (h) => `${h.flightNumber}|${h.isoDate}|${h.origin}|${h.dest}` !== key
            );
            saveHistory(all);
            renderHistory();
        });

        historyListEl.appendChild(row);
    });
}

clearHistoryBtn.addEventListener("click", () => {
    const pinnedOnly = loadHistory().filter((item) => item.pinned);
    saveHistory(pinnedOnly);
    renderHistory();
});

// --- Form Submission ---
formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    await window.loadIataCodes();

    const result = validateFormValues();
    if (result.error) {
        showMessage(result.error.title, result.error.body);
        return;
    }

    addHistoryEntry(result);

    const shareUrl = buildShareUrl(
        result.flightNumber,
        result.isoDate,
        result.origin,
        result.dest
    );
    window.history.replaceState({}, "", shareUrl);

    const finalUrl = buildAaSeatmapUrl(
        result.flightNumber,
        result.month,
        result.day,
        result.origin,
        result.dest
    );

    if (openInNewTabCheckbox.checked) {
        window.open(finalUrl, "_blank", "noopener,noreferrer");
    } else {
        window.location.href = finalUrl;
    }
});

// --- Clear Form ---
clearFormBtn.addEventListener("click", () => {
    flightInput.value = "";
    dateInput.value = getOffsetDateString(0);
    originInput.value = "";
    destInput.value = "";
    originNameEl.textContent = "";
    destNameEl.textContent = "";
    dateHintEl.classList.add("hidden");
    dateHintEl.textContent = "";
    flightSuggestionBar.classList.add("hidden");
    flightSuggestionBar.innerHTML = "";
    routeFlightsBar.classList.add("hidden");
    routeFlightsList.innerHTML = "";
    if (window.location.search) {
        window.history.replaceState({}, "", window.location.pathname);
    }
    flightInput.focus();
});

// --- Share Link Copy ---
copyShareLinkBtn.addEventListener("click", () => {
    const shareUrl = buildShareUrl(
        flightInput.value.trim(),
        dateInput.value.trim(),
        originInput.value.trim().toUpperCase(),
        destInput.value.trim().toUpperCase()
    );

    const markCopied = () => {
        copyShareLinkText.textContent = "Copied!";
        setTimeout(() => {
            copyShareLinkText.textContent = "Copy link";
        }, 1600);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(shareUrl).then(markCopied).catch(markCopied);
    } else {
        const ta = document.createElement("textarea");
        ta.value = shareUrl;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        markCopied();
    }
});

// --- Query Param Hydration ---
function hydrateFromUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const flight = params.get("flight") || params.get("flightNumber");
    const dateParam = params.get("date");
    const monthParam = params.get("month") || params.get("departureMonth");
    const dayParam = params.get("day") || params.get("departureDay");
    const origin = params.get("origin") || params.get("originAirport");
    const dest = params.get("dest") || params.get("destinationAirport");

    if (flight) flightInput.value = flight.replace(/\D/g, "").slice(0, 4);

    if (dateParam && parseIsoDate(dateParam)) {
        dateInput.value = dateParam;
    } else if (monthParam && dayParam) {
        const y = new Date().getFullYear();
        const candidate = `${y}-${String(monthParam).padStart(2, "0")}-${String(dayParam).padStart(2, "0")}`;
        dateInput.value = parseIsoDate(candidate) ? candidate : getOffsetDateString(0);
    } else {
        dateInput.value = getOffsetDateString(0);
    }

    if (origin) originInput.value = origin.trim().toUpperCase();
    if (dest) destInput.value = dest.trim().toUpperCase();
}

function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// --- Initialization ---
window.addEventListener("DOMContentLoaded", () => {
    hydrateFromUrlParams();
    updateDateHint();
    renderHistory();

    window.loadIataCodes().then(() => {
        showAirportName(originInput, originNameEl);
        showAirportName(destInput, destNameEl);
    });

    window.loadAaFlights().then(() => {
        updateFlightSuggestions();
        updateRouteFlightChips();
    });
});
