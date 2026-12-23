// AA Flight Seat Map Finder — App Logic
// Features: Airport autocomplete, AA flight/route suggestions, date validation,
// shareable URLs, and localStorage search history with pinning.

const AA_BASE_URL = "https://www.aa.com/seats/view";
const HISTORY_STORAGE_KEY = "aa_seatmap_history_v1";
const MAX_HISTORY_ITEMS = 15;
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
const copyShareLinkBtn = document.getElementById("copyShareLinkBtn");
const copyShareLinkText = document.getElementById("copyShareLinkText");
const datasetStatusEl = document.getElementById("datasetStatus");
const historyListEl = document.getElementById("historyList");
const historyEmptyEl = document.getElementById("historyEmpty");
const clearHistoryBtn = document.getElementById("clearHistoryBtn");
const modalEl = document.getElementById("messageModal");
const modalTitleEl = document.getElementById("modalTitle");
const modalBodyEl = document.getElementById("modalBody");
const closeModalBtn = document.getElementById("closeModalBtn");

// --- Modal Utilities ---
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

// --- Date Utilities ---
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

function updateDateHint() {
    const parsed = parseIsoDate(dateInput.value);
    if (!parsed) {
        dateHintEl.textContent = "";
        return;
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diffDays = Math.round((parsed.date - today) / 86400000);

    if (diffDays < 0) {
        dateHintEl.textContent =
            "Note: This date is in the past; AA seat maps are usually only available for upcoming flights.";
    } else if (diffDays > AA_BOOKING_WINDOW_DAYS) {
        dateHintEl.textContent =
            "Note: AA typically publishes seat maps up to ~331 days in advance.";
    } else {
        dateHintEl.textContent = "";
    }
}

document.querySelectorAll("[data-date-offset]").forEach((btn) => {
    btn.addEventListener("click", () => {
        const offset = Number(btn.getAttribute("data-date-offset") || 0);
        dateInput.value = getOffsetDateString(offset);
        updateDateHint();
    });
});
dateInput.addEventListener("change", updateDateHint);

// --- Airport Name & Autocomplete ---
function showAirportName(inputEl, displayEl) {
    const code = inputEl.value.trim().toUpperCase();
    if (!code || code.length !== 3) {
        displayEl.textContent = "";
        return;
    }
    window.loadIataCodes().then(() => {
        const name = window.getAirportName(code);
        displayEl.textContent = name || "Unknown IATA code";
        displayEl.className = name
            ? "text-xs text-gray-500 mt-1 min-h-[1.2em] truncate"
            : "text-xs text-red-500 mt-1 min-h-[1.2em] truncate";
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
                <span class="inline-flex items-center justify-center w-11 py-0.5 rounded bg-blue-50 text-aa-blue font-bold text-xs shrink-0">${airport.code}</span>
                <span class="min-w-0 flex-1">
                    <span class="block text-xs font-semibold text-gray-800 truncate">${escapeHtml(airport.name)}</span>
                    <span class="block text-[11px] text-gray-400 truncate">${escapeHtml(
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
            const matches = window.searchAirports(raw, 8);
            // Hide dropdown if user typed an exact valid 3-letter code with no ambiguity desired on blur
            renderDropdown(matches);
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

// --- AA Flight & Route Suggestions ---
function updateFlightSuggestions() {
    const flightNum = flightInput.value.trim().replace(/^0+/, "");
    if (!flightNum || !window.AA_FLIGHTS_READY) {
        flightSuggestionBar.classList.add("hidden");
        flightSuggestionBar.innerHTML = "";
        return;
    }

    const routes = window.getRoutesForFlight(flightNum);
    if (!routes.length) {
        flightSuggestionBar.classList.add("hidden");
        flightSuggestionBar.innerHTML = "";
        return;
    }

    const curOrigin = originInput.value.trim().toUpperCase();
    const curDest = destInput.value.trim().toUpperCase();
    const exactMatch = routes.some(
        (r) => r.origin === curOrigin && r.destination === curDest
    );

    if (exactMatch) {
        flightSuggestionBar.className =
            "mt-2 text-xs rounded-lg px-3 py-2 border bg-emerald-50 border-emerald-200 text-emerald-800 flex items-center gap-2";
        flightSuggestionBar.innerHTML = `
            <i class="bi bi-check-circle-fill text-emerald-600"></i>
            <span>Verified in AA flight dataset: <strong>AA ${escapeHtml(flightNum)}</strong> operates <strong>${curOrigin} → ${curDest}</strong>.</span>
        `;
        return;
    }

    const hasDifferentRoute =
        curOrigin.length === 3 && curDest.length === 3 && !exactMatch;

    flightSuggestionBar.className = hasDifferentRoute
        ? "mt-2 text-xs rounded-lg px-3 py-2 border bg-amber-50 border-amber-200 text-amber-900 flex flex-wrap items-center justify-between gap-2"
        : "mt-2 text-xs rounded-lg px-3 py-2 border bg-blue-50 border-blue-200 text-aa-dark flex flex-wrap items-center justify-between gap-2";

    const buttonsHtml = routes
        .map(
            (r) => `
            <button
                type="button"
                data-autofill-origin="${r.origin}"
                data-autofill-dest="${r.destination}"
                class="px-2.5 py-1 rounded-md bg-white border border-aa-blue text-aa-blue font-semibold hover:bg-aa-blue hover:text-white transition"
            >
                Auto-fill ${r.origin} → ${r.destination}
            </button>`
        )
        .join("");

    const prefix = hasDifferentRoute
        ? `<i class="bi bi-exclamation-triangle-fill text-amber-600"></i> <span>AA ${escapeHtml(flightNum)} usually flies:</span>`
        : `<i class="bi bi-stars text-aa-blue"></i> <span>Known route for AA ${escapeHtml(flightNum)}:</span>`;

    flightSuggestionBar.innerHTML = `
        <span class="inline-flex items-center gap-1.5">${prefix}</span>
        <span class="flex flex-wrap gap-1.5">${buttonsHtml}</span>
    `;

    flightSuggestionBar.querySelectorAll("[data-autofill-origin]").forEach((btn) => {
        btn.addEventListener("click", () => {
            originInput.value = btn.getAttribute("data-autofill-origin");
            destInput.value = btn.getAttribute("data-autofill-dest");
            showAirportName(originInput, originNameEl);
            showAirportName(destInput, destNameEl);
            updateFlightSuggestions();
            updateRouteFlightChips();
        });
    });
}

function updateRouteFlightChips() {
    const origin = originInput.value.trim().toUpperCase();
    const dest = destInput.value.trim().toUpperCase();
    if (
        !window.AA_FLIGHTS_READY ||
        origin.length !== 3 ||
        dest.length !== 3 ||
        origin === dest
    ) {
        routeFlightsBar.classList.add("hidden");
        routeFlightsList.innerHTML = "";
        return;
    }

    const flights = window.getFlightsForRoute(origin, dest);
    if (!flights.length) {
        routeFlightsBar.classList.add("hidden");
        routeFlightsList.innerHTML = "";
        return;
    }

    routeFlightsLabel.textContent = `Known AA flights on ${origin} → ${dest}:`;
    routeFlightsList.innerHTML = "";
    const activeFlight = flightInput.value.trim().replace(/^0+/, "");

    flights.slice(0, 12).forEach((num) => {
        const chip = document.createElement("button");
        chip.type = "button";
        const isSelected = num === activeFlight;
        chip.className = isSelected
            ? "quick-chip px-2.5 py-1 rounded-full text-xs font-semibold bg-aa-blue text-white border border-aa-blue"
            : "quick-chip px-2.5 py-1 rounded-full text-xs font-semibold bg-white text-aa-dark border border-slate-300 hover:border-aa-blue hover:text-aa-blue";
        chip.textContent = `AA ${num}`;
        chip.addEventListener("click", () => {
            flightInput.value = num;
            updateFlightSuggestions();
            updateRouteFlightChips();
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
                body: "Please fill in the flight number, departure date, origin, and destination airports.",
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
                body: "Airport codes must be valid 3-letter IATA codes (e.g., JFK, ORD, DFW). Try typing a city name to pick from the suggestions.",
            },
        };
    }

    if (origin === dest) {
        return {
            error: {
                title: "Same Origin & Destination",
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

    // Keep all pinned items + most recent unpinned up to MAX_HISTORY_ITEMS
    const pinnedItems = next.filter((i) => i.pinned);
    const unpinnedItems = next.filter((i) => !i.pinned).slice(0, MAX_HISTORY_ITEMS);
    saveHistory([...pinnedItems, ...unpinnedItems]);
    renderHistory();
}

function renderHistory() {
    const items = loadHistory();
    items.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.savedAt || 0) - (a.savedAt || 0));

    historyListEl.innerHTML = "";
    const hasUnpinned = items.some((i) => !i.pinned);
    clearHistoryBtn.classList.toggle("hidden", !hasUnpinned);
    historyEmptyEl.classList.toggle("hidden", items.length > 0);

    items.forEach((item) => {
        const row = document.createElement("div");
        row.className =
            "flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border border-gray-200 hover:border-aa-blue/50 hover:bg-blue-50/40 transition";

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
            <div class="flex items-center gap-2.5 min-w-0 flex-1">
                <button
                    type="button"
                    data-action="pin"
                    title="${item.pinned ? "Unpin search" : "Pin favorite"}"
                    class="text-base ${item.pinned ? "text-amber-500" : "text-gray-300 hover:text-amber-400"} transition shrink-0"
                >
                    <i class="bi ${item.pinned ? "bi-star-fill" : "bi-star"}"></i>
                </button>
                <button
                    type="button"
                    data-action="fill"
                    class="text-left min-w-0 flex-1 group"
                >
                    <div class="flex items-center gap-2 flex-wrap">
                        <span class="font-bold text-sm text-aa-dark group-hover:text-aa-blue">AA ${escapeHtml(item.flightNumber)}</span>
                        <span class="text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700">${escapeHtml(item.origin)} → ${escapeHtml(item.dest)}</span>
                        <span class="text-xs text-gray-500">${escapeHtml(formatShortDate(item.isoDate))}</span>
                    </div>
                </button>
            </div>
            <div class="flex items-center gap-1 shrink-0">
                <a
                    href="${escapeHtml(aaUrl)}"
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open AA seat map directly"
                    class="p-1.5 rounded-lg text-gray-400 hover:text-aa-blue hover:bg-white transition"
                >
                    <i class="bi bi-box-arrow-up-right text-sm"></i>
                </a>
                <button
                    type="button"
                    data-action="delete"
                    title="Remove from history"
                    class="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-white transition"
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

    // Sync shareable query parameters without reloading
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
            copyShareLinkText.textContent = "Share";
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
        if (window.AA_FLIGHTS_READY && window.AA_FLIGHTS_META.count > 0) {
            datasetStatusEl.textContent = `${window.AA_FLIGHTS_META.count} AA routes indexed`;
        }
        updateFlightSuggestions();
        updateRouteFlightChips();
    });
});
