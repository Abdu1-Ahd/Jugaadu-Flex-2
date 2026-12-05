/* Jugaadu Flex 3.0 — Popup Controller & Live Fee Fetcher */

const FEE_URL = "https://www.nu.edu.pk/Admissions/FeeStructure";
const FEE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_FEE = 12000;

/** Parse per-credit-hour tuition fee from nu.edu.pk/Admissions/FeeStructure HTML. */
function parseFeeFromHtml(htmlText, degreeHint = "BS") {
  if (!htmlText || typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(htmlText, "text/html");
  const hint = String(degreeHint).toUpperCase();

  const isMs = hint.includes("MS") || hint.includes("PHD");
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
    return url.hostname === "flexstudent.nu.edu.pk" ? url : null;
  } catch {
    return null;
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
    setStatus("Open flexstudent.nu.edu.pk first.", "err");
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
    await Promise.all([
      chrome.scripting.insertCSS({ target: { tabId }, files: ["shared.css", "styles.css"] }),
      chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] })
    ]);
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
    const resp = await fetch(FEE_URL, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const html = await resp.text();
    const parsed = parseFeeFromHtml(html, hint);
    if (!parsed) throw new Error("Fee cell not found");

    const nextCache = { feePerCredit: parsed, degreeHint: hint, updatedAt: Date.now(), source: "nu.edu.pk" };
    await chrome.storage.local.set({ feeCache: nextCache });
    return nextCache;
  } catch {
    if (feeCache?.feePerCredit) {
      return { ...feeCache, stale: true };
    }
    return { feePerCredit: DEFAULT_FEE, updatedAt: null, source: "default", stale: true };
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

  renderFeeMeta(feeCache?.feePerCredit ? feeCache : { feePerCredit: DEFAULT_FEE, updatedAt: null, source: "default", stale: true });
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

    try {
      await chrome.scripting.executeScript({
        target: { tabId: activeFlexTab.tab.id },
        args: [routes],
        func: (targetRoutes) => {
          const normalized = targetRoutes.map((r) => r.toLowerCase().replace(/\/+$/, ""));
          const sel = targetRoutes.map((r) => `a[href*="${r}" i]`).join(",");
          for (const link of document.querySelectorAll(sel)) {
            try {
              const parsed = new URL(link.href, window.location.origin);
              if (parsed.origin !== window.location.origin) continue;
              const linkPath = parsed.pathname.toLowerCase().replace(/\/+$/, "");
              if (normalized.includes(linkPath)) {
                link.click();
                return;
              }
            } catch {}
          }

          const fallback = new URL(targetRoutes[0], window.location.origin);
          const semMatch = window.location.search.match(/(?:^|[?&])semid=([^&]+)/i);
          if (semMatch && !fallback.searchParams.has("semid")) {
            fallback.searchParams.set("semid", decodeURIComponent(semMatch[1]));
          }
          window.location.assign(fallback.href);
        }
      });
    } catch {
      chrome.tabs.update(activeFlexTab.tab.id, { url: `https://flexstudent.nu.edu.pk${routes[0]}` });
    }
    window.close();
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

  document.getElementById("admit-card")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const ctx = await getFlexTab();
    if (!ctx) return;

    const val = document.getElementById("admit-card-radio")?.value;
    if (!["Sessional-I", "Sessional-II", "Final"].includes(val)) {
      setStatus("Select a valid exam term.", "err");
      return;
    }

    const btn = document.getElementById("admit-card-btn");
    const origText = btn?.textContent || "Download Admit Card";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Downloading...";
    }
    setStatus(`Downloading ${val} admit card...`, "info");
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: ctx.tab.id },
        args: [val],
        func: async (cardType) => {
          const resp = await fetch(`/Student/AdmitCardByRollNo?cardtype=${cardType}&type=pdf`, {
            method: "POST",
            credentials: "same-origin"
          });
          const ct = resp.headers.get("content-type") || "";
          if (!resp.ok || (!ct.includes("pdf") && !ct.includes("octet-stream"))) {
            return { ok: false, message: "Admit card not available yet or blocked." };
          }
          const blob = await resp.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `Admit_Card_${cardType}.pdf`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          return { ok: true, message: `Downloaded ${cardType} admit card.` };
        }
      });
      const res = result?.result;
      if (res?.message) setStatus(res.message, res.ok ? "ok" : "err");
    } catch (err) {
      setStatus(`Download failed: ${err.message}`, "err");
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  });

  let confirmTimer = null;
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
      clearTimeout(confirmTimer);
      btn.dataset.confirmOpt = input.value;
      btn.textContent = "Confirm: Submit All Pending?";
      setStatus(`Click again to submit "${input.value}" for all pending courses.`, "info");
      confirmTimer = setTimeout(() => {
        delete btn.dataset.confirmOpt;
        btn.textContent = "Fill Feedback";
      }, 4000);
      return;
    }
    if (btn) {
      clearTimeout(confirmTimer);
      delete btn.dataset.confirmOpt;
      btn.textContent = "Fill Feedback";
    }
    dispatchAction("runFeedback", { option: input.value });
  });
}

if (typeof module !== "undefined") {
  module.exports = { parseFeeFromHtml };
}
