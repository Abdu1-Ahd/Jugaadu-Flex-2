var ROUTES = {
  "/": detectAndCacheDegreeHint,
  "/home": detectAndCacheDegreeHint,
  "/student/printadmitcard": enhanceAdmitPage,
  // Draw at once, then again with the finals: finding whose they are takes a request to Home.
  "/student/studentmarks": () => { runMarks(); return loadFinals().then(runMarks); },
  "/student/studentattendance": runAttendance,
  "/student/transcript": runGpa,
  "/student/tentativestudyplan": () => runFee(),
  "/student/feedbackquestions": enhanceFeedbackBar,
  "/student/gradereport": () => observeUntilReady(enhanceGradeReport),
  "/student/challan": enhanceChallan,
  "/student/courseregistration": enhanceRegistration,
  "/student/courseregistrationbs": enhanceRegistration,
  "/consolidatedfeereport/consolidatedstdfeereport": () => observeUntilReady(enhanceFeeDetails)
};

var MESSAGE_ACTIONS = {
  runMarks: () => loadFinals().then(runMarks),
  runAttendance: () => runAttendance(),
  runGpa: () => runGpa(),
  runFee: (msg) => runFee(msg.feePerCredit),
  downloadAdmit: () => downloadAdmitCard(),
  runFeedback: (msg) => runBulkFeedback(msg.option)
};

function matchRoute(path) {
  const raw = String(path || "").toLowerCase();
  if (/\/login\b/i.test(raw)) return null;
  const norm = raw.replace(/\/+$/, "").replace(/\/index$/, "") || "/";
  if (ROUTES[norm]) return ROUTES[norm];
  const prefix = Object.keys(ROUTES).find((k) => k !== "/" && k !== "/home" && norm.startsWith(k + "/"));
  return prefix ? ROUTES[prefix] : null;
}

if (typeof chrome !== "undefined" && chrome.storage?.local && !globalThis.__jugaduFlexLoaded) {
  globalThis.__jugaduFlexLoaded = true;

  // Keep-alive: re-request the current page so a sliding server timeout keeps resetting.
  // Only works while this tab is open; a hard server limit still ends the session.
  const keepAliveTimer = setInterval(async () => {
    try {
      const resp = await fetch(location.href, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(20000) });
      if (resp.url.toLowerCase().includes("login")) clearInterval(keepAliveTimer); // already signed out
    } catch (err) {
      logError("keep-alive", err); // offline or a timeout: try again next round
    }
  }, 10 * 60 * 1000);

  (async () => {
    const handler = matchRoute(window.location.pathname);
    if (!handler) return;
    // Even with auto-run off: a later popup run must use whoever this page was loaded for.
    if (onPage("student/studentmarks")) finalsLookup ??= getRollNo();

    let autoEnhance = true;
    try {
      const store = await chrome.storage.local.get("autoEnhance");
      autoEnhance = store.autoEnhance !== false;
    } catch (err) {
      logError("reading the auto-run setting", err); // keep the default (on)
    }

    if (autoEnhance) handler();
  })();

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    (async () => {
      try {
        const action = Object.hasOwn(MESSAGE_ACTIONS, msg.action) && MESSAGE_ACTIONS[msg.action];
        sendResponse(action ? await action(msg) : { ok: false, message: "Unknown action." });
      } catch (err) {
        sendResponse({ ok: false, message: err?.message || "Unexpected error." });
      }
    })();
    return true;
  });
}
