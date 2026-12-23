/*
 * Jugaadu Flex — service worker: silent updater + script host.
 *
 * Page logic (content.js, CSS, popup UI) is fetched from GitHub, checked against
 * the SHA-256 hashes in update.json, cached in chrome.storage.local and handed to
 * Chrome as user scripts. If the "Allow User Scripts" toggle is off, the bundled
 * copies run as ordinary content scripts instead, so nothing breaks.
 */
importScripts("updater-core.js");

const { PAYLOAD_FILES, compareVersions, sha256Hex, parseUpdateInfo, isStaleMirror, needsPayloadUpdate, shellStatus, fileUrl, verifyFiles, isInternalKey } = JFUpdater;

const INSTALLED_VERSION = chrome.runtime.getManifest().version;
const CHROME_MAJOR = parseInt((/Chrome\/(\d+)/.exec(navigator.userAgent) || [])[1], 10) || 0;
const MATCHES = ["*://flexstudent.nu.edu.pk/*"];
const EXCLUDES = [
  "*://flexstudent.nu.edu.pk/Login*", "*://flexstudent.nu.edu.pk/login*",
  "*://flexstudent.nu.edu.pk/Account/Login*", "*://flexstudent.nu.edu.pk/account/login*"
];
const ALARM = "jf-update-check";
const CHECK_EVERY_MIN = 180;
const RELAY_TIMEOUT_MS = 5 * 60 * 1000;
const KEEP_ALIVE_MS = 20 * 1000; // keeps the worker running during long page actions
const errorText = (err) => String(err?.message || err);
const payloadCss = (payload) => `${payload.files["shared.css"]}\n${payload.files["styles.css"]}`;
const PAYLOAD_KEY = "jfPayload";
const STATUS_KEY = "jfStatus";
const SOURCE_KEY = "jfSource"; // optional {updateUrl, rawBase, repo, paused} override for forks, tests and local development
const MOVED_KEY = "jfMoved"; // branch that update.json asked us to follow from now on

const ports = new Map(); // tabId -> port of the user-script world
const relays = new Map(); // relay id -> { resolve, timer }
let relaySeq = 1;
let payloadMemo = null;
let checking = null;

/** Run async jobs one after another, so registrations and status updates never overlap. */
function makeQueue() {
  let tail = Promise.resolve();
  return (job) => {
    const run = tail.then(job, job);
    tail = run.catch(() => {});
    return run;
  };
}
const registrationQueue = makeQueue();
const statusQueue = makeQueue();

/* ---------- storage helpers ---------- */

async function getStatus() {
  return (await chrome.storage.local.get(STATUS_KEY))[STATUS_KEY] || {};
}

function patchStatus(patch) {
  return statusQueue(async () => {
    await chrome.storage.local.set({ [STATUS_KEY]: { ...(await getStatus()), ...patch } });
  });
}

async function readBundled(name) {
  const resp = await fetch(chrome.runtime.getURL(name));
  return resp.text();
}

/** The payload to run: the cached download, or the copy bundled in the extension. */
async function loadPayload() {
  if (payloadMemo) return payloadMemo;
  const stored = (await chrome.storage.local.get(PAYLOAD_KEY))[PAYLOAD_KEY];
  if (stored?.shellVersion === INSTALLED_VERSION && PAYLOAD_FILES.every((n) => typeof stored.files?.[n] === "string")) {
    return (payloadMemo = stored);
  }
  // First run, or the shell was updated: start again from the bundled files.
  const files = {};
  const hashes = {};
  for (const name of PAYLOAD_FILES) {
    files[name] = await readBundled(name);
    hashes[name] = await sha256Hex(files[name]);
  }
  const seeded = { ref: "bundled", build: 0, files, hashes, shellVersion: INSTALLED_VERSION, fetchedAt: Date.now() };
  await chrome.storage.local.set({ [PAYLOAD_KEY]: seeded });
  return (payloadMemo = seeded);
}

/* ---------- script registration ---------- */

/** True only when this Chrome can host user scripts AND talk to them (older builds lack the messaging half). */
async function userScriptsReady() {
  const us = chrome.userScripts;
  if (!us || typeof us.configureWorld !== "function" || !chrome.runtime.onUserScriptConnect || !chrome.runtime.onUserScriptMessage) return false;
  try {
    await us.getScripts();
    return true;
  } catch {
    return false;
  }
}

/** Code for the main user script: globals for the shim, the shim itself, then the page script. */
async function mainScriptCode(payload) {
  const shim = await readBundled("userscript-shim.js");
  const prefix = `globalThis.__jfRef = ${JSON.stringify(payload.ref)}; globalThis.__jfEager = ${!chrome.userScripts.execute};\n`;
  return [{ code: prefix + shim }, { code: payload.files["content.js"] }];
}

async function doRegister() {
  const payload = await loadPayload();
  const mode = (await userScriptsReady()) ? "userscripts" : "fallback";
  try {
    if (mode === "userscripts") {
      try { await chrome.scripting.unregisterContentScripts(); } catch {}
      await chrome.userScripts.configureWorld({ messaging: true });
      const scripts = [
        {
          id: "jf-css", matches: MATCHES, excludeMatches: EXCLUDES, runAt: "document_start", world: "USER_SCRIPT",
          js: [{ code: "chrome.runtime.sendMessage({ t: 'css' }).catch(() => {});" }]
        },
        { id: "jf-main", matches: MATCHES, excludeMatches: EXCLUDES, runAt: "document_idle", world: "USER_SCRIPT", js: await mainScriptCode(payload) }
      ];
      const existing = new Set((await chrome.userScripts.getScripts()).map((s) => s.id));
      try {
        // update() swaps scripts in place, so a page loading right now never sees an empty gap
        if (!scripts.every((s) => existing.has(s.id))) throw new Error("not registered yet");
        await chrome.userScripts.update(scripts);
      } catch {
        await chrome.userScripts.unregister();
        await chrome.userScripts.register(scripts);
      }
    } else {
      try { await chrome.userScripts?.unregister(); } catch {}
      try { await chrome.scripting.unregisterContentScripts(); } catch {}
      await chrome.scripting.registerContentScripts([
        { id: "jf-css", matches: MATCHES, excludeMatches: EXCLUDES, css: ["shared.css", "styles.css"], runAt: "document_start", persistAcrossSessions: true },
        { id: "jf-main", matches: MATCHES, excludeMatches: EXCLUDES, js: ["content.js"], runAt: "document_idle", persistAcrossSessions: true }
      ]);
    }
    await patchStatus({ mode, registerError: "" });
  } catch (err) {
    await patchStatus({ mode, registerError: errorText(err) });
    throw err;
  }
}

/** (Re)register the page scripts. Idempotent and serialised; call after any payload or mode change. */
const registerScripts = () => registrationQueue(doRegister);

/** If the user flipped "Allow User Scripts" since the last registration, switch modes right away. */
function syncMode() {
  return registrationQueue(async () => {
    const mode = (await userScriptsReady()) ? "userscripts" : "fallback";
    if ((await getStatus()).mode !== mode) await doRegister();
  });
}

/** Inject the (remote) stylesheet for a page that asked for it. */
async function injectCss(sender) {
  if (!sender.tab?.id) return;
  const payload = await loadPayload();
  await chrome.scripting.insertCSS({
    target: { tabId: sender.tab.id, frameIds: [sender.frameId || 0] },
    css: payloadCss(payload)
  });
}

/* ---------- update check ---------- */

async function getSource() {
  const store = await chrome.storage.local.get([SOURCE_KEY, MOVED_KEY]);
  const override = store[SOURCE_KEY] || {};
  const moved = typeof store[MOVED_KEY] === "string" ? store[MOVED_KEY] : "";
  const isDefault = !override.updateUrl && !override.rawBase && !override.repo;
  return {
    updateUrl: override.updateUrl || JFUpdater.updateUrlFor(moved || JFUpdater.BRANCH),
    rawBase: override.rawBase || JFUpdater.RAW_BASE,
    repo: override.repo || JFUpdater.REPO,
    branch: moved || JFUpdater.BRANCH,
    paused: override.paused === true,
    useMirror: isDefault // the jsDelivr copy is only for the real repository
  };
}

async function fetchText(url) {
  const resp = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url.split("/").pop()}`);
  return resp.text();
}

/** Try each URL in turn. Downloads are hash-checked afterwards, so a mirror cannot slip in different code. */
async function fetchFirst(urls) {
  let lastError;
  for (const url of urls) {
    try {
      return await fetchText(url);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

async function runUpdateCheck() {
  const source = await getSource();
  if (source.paused) return; // development switch: keep the bundled files
  try {
    let fromMirror = false;
    let manifestText;
    try {
      manifestText = await fetchText(source.updateUrl);
    } catch (err) {
      if (!source.useMirror) throw err;
      fromMirror = true;
      manifestText = await fetchText(JFUpdater.mirrorUrl(source.branch, "update.json"));
    }
    const info = parseUpdateInfo(JSON.parse(manifestText));
    if (!info) throw new Error("update.json is invalid");
    const cached = await loadPayload();
    // highestBuild survives a reload of the extension, which resets the cached payload to the bundled files.
    const newestBuild = Math.max(cached.build || 0, (await getStatus()).highestBuild || 0);
    if (isStaleMirror(info, newestBuild, fromMirror)) throw new Error("The backup copy of update.json is out of date");
    if (info.movedTo && info.movedTo !== source.branch && source.useMirror) {
      await chrome.storage.local.set({ [MOVED_KEY]: info.movedTo }); // future checks follow the new branch
    }

    const shell = shellStatus(info, INSTALLED_VERSION);
    let applied = false;

    if (!shell.required && needsPayloadUpdate(info, cached)) {
      const texts = {};
      await Promise.all(PAYLOAD_FILES.map(async (name) => {
        const urls = [fileUrl(info, name, source.rawBase, source.repo)];
        if (source.useMirror) urls.push(JFUpdater.mirrorUrl(info.ref, name));
        texts[name] = await fetchFirst(urls);
      }));
      await verifyFiles(info, texts); // throws, leaving the working payload untouched
      const next = { ref: info.ref, build: info.build, files: texts, hashes: info.files, shellVersion: INSTALLED_VERSION, fetchedAt: Date.now() };
      await chrome.storage.local.set({ [PAYLOAD_KEY]: next });
      payloadMemo = next;
      await registerScripts();
      applied = true;
    }
    await patchStatus({ shell, notes: info.notes, lastCheck: Date.now(), lastSuccess: Date.now(), lastError: "", highestBuild: Math.max(newestBuild, info.build), ...(applied ? { lastApplied: Date.now() } : {}) });
  } catch (err) {
    await patchStatus({ lastCheck: Date.now(), lastError: errorText(err) });
  }
}

function checkForUpdate() {
  checking ||= runUpdateCheck().finally(() => { checking = null; });
  return checking;
}

async function buildStatus() {
  await syncMode().catch(() => {}); // the error is already recorded in the status
  const [status, payload] = await Promise.all([getStatus(), loadPayload()]);
  return {
    ...status, userScriptsAvailable: status.mode === "userscripts", installedVersion: INSTALLED_VERSION,
    chromeMajor: CHROME_MAJOR, payloadRef: payload.ref, payloadBuild: payload.build,
    releasesUrl: JFUpdater.RELEASES_URL, extensionId: chrome.runtime.id
  };
}

/* ---------- talking to pages ---------- */

async function waitForPort(tabId, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (ports.has(tabId)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return ports.has(tabId);
}

/** Ask a page whose port was lost (worker restarted) to reconnect. Needs Chrome 135+; older builds reconnect on their own. */
async function nudgeReconnect(tabId) {
  if (!chrome.userScripts?.execute) return;
  try {
    await chrome.userScripts.execute({ target: { tabId }, world: "USER_SCRIPT", js: [{ code: "globalThis.__jfReconnect && globalThis.__jfReconnect();" }] });
  } catch {}
}

/** Make sure the page scripts are running in a tab that was open before install/update. */
async function ensureInjected(tabId) {
  if (ports.has(tabId)) return;
  const payload = await loadPayload();
  if (await userScriptsReady()) {
    if (!chrome.userScripts.execute) throw new Error("Reload the FlexStudent tab once to activate the update.");
    await chrome.scripting.insertCSS({ target: { tabId }, css: payloadCss(payload) });
    await chrome.userScripts.execute({ target: { tabId }, world: "USER_SCRIPT", js: await mainScriptCode(payload) });
    if (!(await waitForPort(tabId, 3000))) throw new Error("Reload the FlexStudent tab once to activate the update.");
  } else {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["shared.css", "styles.css"] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  }
}

/** Chrome stops an idle worker after ~30 s; a long page action would then look like a failure. */
function withKeepAlive(promise) {
  const timer = setInterval(() => { chrome.runtime.getPlatformInfo().catch(() => {}); }, KEEP_ALIVE_MS);
  return Promise.resolve(promise).finally(() => clearInterval(timer));
}

async function relayToTab(tabId, msg) {
  let port = ports.get(tabId);
  if (!port && (await getStatus()).mode === "userscripts") {
    await nudgeReconnect(tabId);
    if (await waitForPort(tabId, 1500)) port = ports.get(tabId);
  }
  if (!port) return withKeepAlive(chrome.tabs.sendMessage(tabId, msg)); // fallback mode: content script has real chrome.*

  const payload = await loadPayload();
  if (port.jfRef && port.jfRef !== payload.ref) {
    return { ok: false, message: "Refresh the FlexStudent tab to finish updating, then try again." };
  }
  return withKeepAlive(new Promise((resolve) => {
    const id = relaySeq++;
    const timer = setTimeout(() => { relays.delete(id); resolve({ ok: false, message: "The page did not answer. Refresh it and try again." }); }, RELAY_TIMEOUT_MS);
    relays.set(id, { resolve, timer });
    port.postMessage({ t: "msg", id, msg });
  }));
}

const storageOps = {
  async "storage.get"(keys) {
    const result = await chrome.storage.local.get(keys ?? null);
    for (const key of Object.keys(result)) if (isInternalKey(key)) delete result[key];
    return result;
  },
  async "storage.set"(items) {
    if (Object.keys(items || {}).some(isInternalKey)) throw new Error("Reserved storage key");
    await chrome.storage.local.set(items);
  },
  async "storage.remove"(keys) {
    if ([].concat(keys).some(isInternalKey)) throw new Error("Reserved storage key");
    await chrome.storage.local.remove(keys);
  }
};

// These events only exist while "Allow User Scripts" is on; guard them so the worker still starts without it.
chrome.runtime.onUserScriptConnect?.addListener((port) => {
  const tabId = port.sender?.tab?.id;
  if (port.name !== "jf-content" || tabId == null || (port.sender.frameId || 0) !== 0) return;
  ports.set(tabId, port);

  port.onMessage.addListener(async (m) => {
    if (m.t === "hello") {
      port.jfRef = typeof m.ref === "string" ? m.ref : null;
    } else if (m.t === "req") {
      try {
        const op = Object.hasOwn(storageOps, m.op) && storageOps[m.op];
        if (!op) throw new Error("Unsupported operation");
        port.postMessage({ t: "res", id: m.id, ok: true, result: await op(...(m.args || [])) });
      } catch (err) {
        port.postMessage({ t: "res", id: m.id, ok: false, error: errorText(err) });
      }
    } else if (m.t === "msgRes") {
      const entry = relays.get(m.id);
      if (!entry) return;
      relays.delete(m.id);
      clearTimeout(entry.timer);
      entry.resolve(m.response);
    }
  });
  port.onDisconnect.addListener(() => { if (ports.get(tabId) === port) ports.delete(tabId); });
});

chrome.runtime.onUserScriptMessage?.addListener((msg, sender) => {
  if (msg?.t === "css") injectCss(sender).catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const visible = Object.fromEntries(Object.entries(changes).filter(([key]) => !isInternalKey(key)));
  if (!Object.keys(visible).length) return;
  for (const port of ports.values()) port.postMessage({ t: "changed", changes: visible });
});

/* ---------- requests from the popup shell ---------- */

async function popupAssets() {
  // Without user scripts the page runs the bundled content.js, so the popup must be the matching bundled version.
  if (!(await userScriptsReady())) {
    const [html, js, css] = await Promise.all(["popup-ui.html", "popup.js", "shared.css"].map(readBundled));
    return { html, js, css, ref: "bundled" };
  }
  const p = await loadPayload();
  return { html: p.files["popup-ui.html"], js: p.files["popup.js"], css: p.files["shared.css"], ref: p.ref };
}

const handlers = {
  "jf:status": () => buildStatus(),
  "jf:check": async () => { await checkForUpdate(); return buildStatus(); },
  "jf:assets": () => popupAssets(),
  "jf:ensure": async (m) => { await ensureInjected(m.tabId); return { ok: true }; },
  "jf:relay": (m) => relayToTab(m.tabId, m.msg)
};

chrome.runtime.onMessage.addListener((m, sender, sendResponse) => {
  const handler = sender.id === chrome.runtime.id && handlers[m?.type];
  if (!handler) return false;
  Promise.resolve(handler(m)).then(sendResponse, (err) => sendResponse({ error: errorText(err) }));
  return true;
});

/* ---------- lifecycle ---------- */

async function start() {
  await registerScripts();
  chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: CHECK_EVERY_MIN });
  await checkForUpdate();
}

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "update") {
    // A reload (including reloading an unpacked copy you just edited) starts again from the bundled files.
    payloadMemo = null;
    await chrome.storage.local.remove(PAYLOAD_KEY);
  }
  start().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => { start().catch(() => {}); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM) return;
  syncMode().catch(() => {});
  checkForUpdate();
});

// The worker wakes often (popup, alarms, page messages); catch a toggle change as soon as it does.
syncMode().catch(() => {});
