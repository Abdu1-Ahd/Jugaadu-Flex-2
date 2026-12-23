/* Jugaadu Flex — Popup Controller & Live Fee Fetcher */

const FEE_URL = "https://www.nu.edu.pk/Admissions/FeeStructure";
const FEE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_FEE = 12000;
const DEFAULT_FEE_INFO = { feePerCredit: DEFAULT_FEE, updatedAt: null, source: "default", stale: true };
const FLEX_HOST = "flexstudent.nu.edu.pk";
const FLEX_ORIGIN = `https://${FLEX_HOST}`;

/** Parse per-credit-hour tuition fee from nu.edu.pk/Admissions/FeeStructure HTML. */
function parseFeeFromHtml(htmlText, degreeHint = "BS") {
  if (!htmlText || typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(htmlText, "text/html");
  const hint = String(degreeHint).toUpperCase();

  const isMs = /MS|PHD|MBA/.test(hint); // graduate programmes
  let fallbackVal = null;
  for (const row of doc.querySelectorAll("tr")) {
    if (!/\d/.test(row.textContent)) continue;
    const text = row.textContent.replace(/\s+/g, " ").trim();
    if (/admission|transfer|freeze|retake|rechecking|transcript|certificate|correction|late/i.test(text)) continue;

    const matchesTuition = /tuition\s*fee|per\s*credit\s*hour/i.test(text);
    const matchesProgramRow = isMs
      ? /\b(?:mba|ms|phd)\b/i.test(text)
      : /\b(?:bba|bs|undergraduate)\b/i.test(text);

    if (!matchesTuition && !matchesProgramRow) continue;
    if (isMs && /\b(?:bba|bs|undergraduate)\b/i.test(text) && !/\b(?:mba|ms|phd)\b/i.test(text)) continue;
    if (!isMs && /\b(?:mba|ms|phd)\b/i.test(text) && !/\b(?:bba|bs|undergraduate)\b/i.test(text)) continue;

    for (const cell of row.querySelectorAll("td, th")) {
      const nums = cell.textContent.match(/\b(\d{1,3}(?:,\d{3})+|\d{4,6})\b/g);
      if (!nums) continue;
      for (const raw of nums) {
        const val = parseInt(raw.replace(/,/g, ""), 10);
        if (val >= 3000 && val <= 100000) {
          if (matchesProgramRow) return val;
          if (fallbackVal === null) fallbackVal = val;
        }
      }
    }
  }
  return fallbackVal;
}

/** Fetch text through the popup shell (the UI runs sandboxed and cannot make cross-origin requests itself). */
async function fetchText(url, timeoutMs = 5000) {
  if (chrome.jf?.fetchText) return chrome.jf.fetchText(url, timeoutMs);
  const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.text();
}

function closePopup() {
  if (chrome.jf?.closePopup) chrome.jf.closePopup();
  else window.close();
}

let statusTimer = null;

function setStatus(message, type = "info") {
  const banner = document.getElementById("status-banner");
  if (!banner) return;
  clearTimeout(statusTimer);
  banner.textContent = message;
  banner.className = message ? `status status--${type}` : "status";
  if (message && type !== "err") {
    statusTimer = setTimeout(() => {
      banner.textContent = "";
      banner.className = "status";
    }, 3500);
  }
}

let activeFlexTab = null;

/** Parsed URL if the tab is on FlexStudent, otherwise null. */
function flexUrl(tab) {
  try {
    const url = new URL(tab.url);
    return url.hostname === FLEX_HOST ? url : null;
  } catch {
    return null; // tabs such as chrome:// pages have no parseable URL
  }
}

async function getFlexTab() {
  if (activeFlexTab) return activeFlexTab;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url) {
    setStatus("Open the FlexStudent website first.", "err");
    return null;
  }
  const url = flexUrl(tab);
  if (!url) {
    setStatus(`Open ${FLEX_HOST} first.`, "err");
    return null;
  }
  activeFlexTab = { tab, url };
  return activeFlexTab;
}

async function sendToFlexTab(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch {
    // Lazy fallback only when tab was open before extension install/reload
    await chrome.jf.ensureInjected(tabId);
    return await chrome.tabs.sendMessage(tabId, payload);
  }
}

let feePromise = null;

async function fetchFeePerCredit(forceRefresh = false, prefetched = null) {
  const { feeCache, degreeHint } = prefetched || await chrome.storage.local.get(["feeCache", "degreeHint"]);
  const hint = degreeHint || "BS";
  const isFresh = feeCache && feeCache.degreeHint === hint && (Date.now() - feeCache.updatedAt < FEE_TTL_MS);

  if (!forceRefresh && isFresh) {
    return feeCache;
  }

  try {
    const html = await fetchText(FEE_URL);
    const parsed = parseFeeFromHtml(html, hint);
    if (!parsed) throw new Error("Fee cell not found");

    const nextCache = { feePerCredit: parsed, degreeHint: hint, updatedAt: Date.now(), source: "nu.edu.pk" };
    await chrome.storage.local.set({ feeCache: nextCache });
    return nextCache;
  } catch (err) {
    console.debug("[Jugaadu Flex] fee fetch failed, using the cached or default rate", err);
    if (feeCache?.feePerCredit) {
      return { ...feeCache, stale: true };
    }
    return DEFAULT_FEE_INFO;
  }
}

async function getFeePerCredit(forceRefresh = false, prefetched = null) {
  if (forceRefresh) return fetchFeePerCredit(true, prefetched);
  if (!feePromise) {
    feePromise = fetchFeePerCredit(false, prefetched).finally(() => { feePromise = null; });
  }
  return feePromise;
}

function renderFeeMeta(info) {
  const el = document.getElementById("fee-meta");
  if (!el) return;
  const dateStr = info.updatedAt ? new Date(info.updatedAt).toLocaleDateString() : "default";
  const srcLabel = info.stale ? `${info.source} · cached` : info.source;
  el.textContent = `Rs. ${info.feePerCredit.toLocaleString()} / cr · ${srcLabel} (${dateStr})`;
}

let currentFeeInfo = null;

const ROUTE_ACTIONS = {
  "grand-marks": "runMarks",
  "attendance-overview": "runAttendance",
  "gpa-calculator": "runGpa"
};

function syncAutoState(autoOn) {
  document.body.dataset.auto = autoOn ? "on" : "off";
  const activeBtn = document.querySelector(".section--active button[data-manual-label]");
  if (activeBtn) {
    activeBtn.textContent = autoOn ? "Re-run" : activeBtn.dataset.manualLabel;
  }
}

async function runTool(formId) {
  if (formId === "fee-calc") {
    currentFeeInfo ||= await getFeePerCredit();
    renderFeeMeta(currentFeeInfo);
    dispatchAction("runFee", { feePerCredit: currentFeeInfo.feePerCredit });
  } else if (ROUTE_ACTIONS[formId]) {
    dispatchAction(ROUTE_ACTIONS[formId]);
  }
}

async function initPopup() {
  const [{ autoEnhance, feeCache, degreeHint }, [tab]] = await Promise.all([
    chrome.storage.local.get(["autoEnhance", "feeCache", "degreeHint"]),
    chrome.tabs.query({ active: true, currentWindow: true })
  ]);

  // Open button: jump to an existing Flex tab instead of opening a duplicate.
  document.getElementById("open-flex")?.addEventListener("click", async (e) => {
    e.preventDefault(); // must be sync, before any await, or the link already opened
    const [existing] = await chrome.tabs.query({ url: `*://${FLEX_HOST}/*` });
    if (existing) {
      await chrome.tabs.update(existing.id, { active: true });
      await chrome.windows.update(existing.windowId, { focused: true });
    } else {
      await chrome.tabs.create({ url: FLEX_ORIGIN });
    }
    closePopup();
  });

  const initialAuto = autoEnhance !== false;
  const toggle = document.getElementById("auto-enhance-toggle");
  if (toggle) {
    toggle.checked = initialAuto;
    toggle.addEventListener("change", async () => {
      const enabled = toggle.checked;
      chrome.storage.local.set({ autoEnhance: enabled });
      syncAutoState(enabled);
      setStatus(`Auto-run ${enabled ? "enabled" : "disabled"}.`, "ok");

      if (enabled && activeFlexTab) {
        runTool(document.querySelector(".section--active[data-route]")?.id);
      }
    });
  }

  renderFeeMeta(feeCache?.feePerCredit ? feeCache : DEFAULT_FEE_INFO);
  if (feeCache?.feePerCredit) currentFeeInfo = feeCache;

  let onFlex = false;
  let onStudyPlan = false;
  const url = tab?.id ? flexUrl(tab) : null;
  const path = url?.pathname.toLowerCase();
  if (url && !/\/login\b/i.test(path)) {
    onFlex = true;
    onStudyPlan = path.includes("/student/tentativestudyplan");
    activeFlexTab = { tab, url };
    for (const sec of document.querySelectorAll("[data-route]")) {
      const routes = sec.dataset.route.split(",").map((r) => r.trim().toLowerCase());
      if (routes.some((r) => path.includes(r))) {
        sec.classList.add("section--active");
      }
    }
  }
  if (!onFlex) {
    document.body.dataset.site = "offsite";
  }

  const otherCount = document.querySelectorAll(".section[data-route]:not(.section--active)").length;
  const otherBtn = document.getElementById("other-pages-btn");
  if (otherBtn) {
    otherBtn.textContent = `Jump to another page (${otherCount})`;
  }
  document.body.dataset.otherOpen = "false";
  syncAutoState(initialAuto);
  document.body.dataset.ready = "true";

  if (onStudyPlan) {
    currentFeeInfo = await getFeePerCredit(false, { feeCache, degreeHint });
    renderFeeMeta(currentFeeInfo);
  }
}

async function dispatchAction(action, extra = {}) {
  const ctx = await getFlexTab();
  if (!ctx) return;
  try {
    const res = await sendToFlexTab(ctx.tab.id, { action, ...extra });
    if (res?.message) setStatus(res.message, res.ok ? "ok" : "err");
  } catch (err) {
    setStatus(`Failed: ${err.message}`, "err");
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", initPopup);

  document.getElementById("other-pages-btn")?.addEventListener("click", (e) => {
    const next = document.body.dataset.otherOpen !== "true";
    document.body.dataset.otherOpen = String(next);
    e.currentTarget.setAttribute("aria-expanded", String(next));
  });

  document.querySelector(".tools-list")?.addEventListener("click", async (e) => {
    const inactive = e.target.closest(".section[data-route]:not(.section--active)");
    if (!inactive || !activeFlexTab) return;
    const routes = inactive.dataset.route.split(",").map((r) => r.trim()).filter(Boolean);

    // The shell falls back to a plain navigation itself when it cannot click the page's own link.
    try {
      await chrome.jf.navigateToRoutes(activeFlexTab.tab.id, routes);
    } catch (err) {
      setStatus(`Could not open the page: ${err.message}`, "err");
      return;
    }
    closePopup();
  });

  for (const id of [...Object.keys(ROUTE_ACTIONS), "fee-calc"]) {
    document.getElementById(id)?.addEventListener("submit", (e) => {
      e.preventDefault();
      runTool(id);
    });
  }

  document.getElementById("refresh-fee-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.classList.add("is-loading");
    setStatus("Fetching latest fee from nu.edu.pk...", "info");
    try {
      const info = await getFeePerCredit(true);
      currentFeeInfo = info;
      renderFeeMeta(info);
      setStatus(info.stale ? "Offline — using cached/default fee rate." : `Updated rate: Rs. ${info.feePerCredit.toLocaleString()}/cr.`, info.stale ? "err" : "ok");
    } finally {
      btn.classList.remove("is-loading");
      btn.disabled = false;
    }
  });

  document.getElementById("admit-card-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    await dispatchAction("downloadAdmit");
    btn.disabled = false;
  });

  let confirmTimer = null;
  const resetConfirm = (btn) => {
    clearTimeout(confirmTimer);
    delete btn.dataset.confirmOpt;
    btn.textContent = "Fill Feedback";
  };
  document.getElementById("feedback-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.querySelector('input[name="feedback-radio"]:checked');
    if (!input) {
      setStatus("Select a feedback option first.", "err");
      return;
    }
    const btn = e.currentTarget.querySelector('button[type="submit"]');
    const isBulk = activeFlexTab?.url.pathname.toLowerCase().includes("coursefeedback");
    if (isBulk && btn && btn.dataset.confirmOpt !== input.value) {
      resetConfirm(btn);
      btn.dataset.confirmOpt = input.value;
      btn.textContent = "Confirm: Submit All Pending?";
      setStatus(`Click again to submit "${input.value}" for all pending courses.`, "info");
      confirmTimer = setTimeout(() => resetConfirm(btn), 4000);
      return;
    }
    if (btn) resetConfirm(btn);
    dispatchAction("runFeedback", { option: input.value });
  });
}

if (typeof module !== "undefined") {
  module.exports = { parseFeeFromHtml };
}
