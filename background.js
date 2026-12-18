/*
 * Jugaadu Flex — service worker: silent updater + script host.
 *
 * Page logic (content.js, CSS, popup UI) is fetched from GitHub, checked against
 * the SHA-256 hashes in update.json, cached in chrome.storage.local and handed to
 * Chrome as user scripts. If the "Allow User Scripts" toggle is off, the bundled
 * copies run as ordinary content scripts instead, so nothing breaks.
 */
importScripts("updater-core.js");

const { PAYLOAD_FILES, compareVersions, sha256Hex, parseUpdateInfo, needsPayloadUpdate, shellStatus, fileUrl, verifyFiles } = JFUpdater;

const INSTALLED_VERSION = chrome.runtime.getManifest().version;
const MATCHES = ["*://flexstudent.nu.edu.pk/*"];
const EXCLUDES = [
  "*://flexstudent.nu.edu.pk/Login*", "*://flexstudent.nu.edu.pk/login*",
  "*://flexstudent.nu.edu.pk/Account/Login*", "*://flexstudent.nu.edu.pk/account/login*"
];
const ALARM = "jf-update-check";
const CHECK_EVERY_MIN = 180;
const RELAY_TIMEOUT_MS = 5 * 60 * 1000;
const PAYLOAD_KEY = "jfPayload";
const STATUS_KEY = "jfStatus";
const SOURCE_KEY = "jfSource"; // optional {updateUrl, rawBase, repo} override for forks and tests
const isInternalKey = (key) => String(key).startsWith("jf");

const ports = new Map(); // tabId -> port of the user-script world
const relays = new Map(); // relay id -> { resolve, timer }
let relaySeq = 1;
let payloadMemo = null;
let checking = null;

/* ---------- storage helpers ---------- */

async function getStatus() {
  return (await chrome.storage.local.get(STATUS_KEY))[STATUS_KEY] || {};
}

async function patchStatus(patch) {
  await chrome.storage.local.set({ [STATUS_KEY]: { ...(await getStatus()), ...patch } });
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
  // First run, or the user manually updated the shell: start again from the bundled files.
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

async function userScriptsAvailable() {
  try {
    await chrome.userScripts.getScripts();
    return true;
  } catch {
    return false;
  }
}

async function clearRegistrations() {
  try { await chrome.userScripts?.unregister(); } catch {}
  try { await chrome.scripting.unregisterContentScripts(); } catch {}
}

/** (Re)register the page scripts. Idempotent; call after any payload or mode change. */
async function registerScripts() {
  const payload = await loadPayload();
  await clearRegistrations();

  if (await userScriptsAvailable()) {
    const shim = await readBundled("userscript-shim.js");
    await chrome.userScripts.configureWorld({ messaging: true });
    await chrome.userScripts.register([
      {
        id: "jf-css", matches: MATCHES, excludeMatches: EXCLUDES, runAt: "document_start", world: "USER_SCRIPT",
        js: [{ code: "chrome.runtime.sendMessage({ t: 'css' }).catch(() => {});" }]
      },
      {
        id: "jf-main", matches: MATCHES, excludeMatches: EXCLUDES, runAt: "document_idle", world: "USER_SCRIPT",
        js: [{ code: shim }, { code: payload.files["content.js"] }]
      }
    ]);
    await patchStatus({ mode: "userscripts" });
  } else {
    await chrome.scripting.registerContentScripts([
      { id: "jf-css", matches: MATCHES, excludeMatches: EXCLUDES, css: ["shared.css", "styles.css"], runAt: "document_start", persistAcrossSessions: true },
      { id: "jf-main", matches: MATCHES, excludeMatches: EXCLUDES, js: ["content.js"], runAt: "document_idle", persistAcrossSessions: true }
    ]);
    await patchStatus({ mode: "fallback" });
  }
}

/** Inject the (remote) stylesheet for a page that asked for it. */
async function injectCss(sender) {
  if (!sender.tab?.id) return;
  const payload = await loadPayload();
  await chrome.scripting.insertCSS({
    target: { tabId: sender.tab.id, frameIds: [sender.frameId || 0] },
    css: `${payload.files["shared.css"]}\n${payload.files["styles.css"]}`
  });
}

/* ---------- update check ---------- */

async function getSource() {
  const override = (await chrome.storage.local.get(SOURCE_KEY))[SOURCE_KEY] || {};
  return {
    updateUrl: override.updateUrl || JFUpdater.UPDATE_URL,
    rawBase: override.rawBase || JFUpdater.RAW_BASE,
    repo: override.repo || JFUpdater.REPO
  };
}

async function fetchText(url) {
  const resp = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url.split("/").pop()}`);
  return resp.text();
}

async function runUpdateCheck() {
  const source = await getSource();
  try {
    const info = parseUpdateInfo(JSON.parse(await fetchText(source.updateUrl)));
    if (!info) throw new Error("update.json is invalid");

    const shell = shellStatus(info, INSTALLED_VERSION);
    const cached = await loadPayload();
    let applied = false;

    if (shell.required) {
      await patchStatus({ shell, notes: info.notes, lastCheck: Date.now(), lastError: "" });
    } else if (needsPayloadUpdate(info, cached)) {
      const texts = {};
      await Promise.all(PAYLOAD_FILES.map(async (name) => { texts[name] = await fetchText(fileUrl(info, name, source.rawBase, source.repo)); }));
      await verifyFiles(info, texts); // throws, leaving the working payload untouched
      const next = { ref: info.ref, build: info.build, files: texts, hashes: info.files, shellVersion: INSTALLED_VERSION, fetchedAt: Date.now() };
      await chrome.storage.local.set({ [PAYLOAD_KEY]: next });
      payloadMemo = next;
      await registerScripts();
      applied = true;
    }
    await patchStatus({ shell, notes: info.notes, lastCheck: Date.now(), lastError: "", ...(applied ? { lastApplied: Date.now() } : {}) });
  } catch (err) {
    await patchStatus({ lastCheck: Date.now(), lastError: String(err?.message || err) });
  }
}

function checkForUpdate() {
  checking ||= runUpdateCheck().finally(() => { checking = null; });
  return checking;
}

async function buildStatus() {
  const [status, payload, available] = await Promise.all([getStatus(), loadPayload(), userScriptsAvailable()]);
  const mode = available ? "userscripts" : "fallback";
  if (status.mode !== mode) await registerScripts(); // user flipped the toggle since last time
  return {
    ...status, mode, userScriptsAvailable: available, installedVersion: INSTALLED_VERSION,
    payloadRef: payload.ref, payloadBuild: payload.build, releasesUrl: JFUpdater.RELEASES_URL,
    extensionId: chrome.runtime.id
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

/** Make sure the page scripts are running in a tab that was open before install/update. */
async function ensureInjected(tabId) {
  if (ports.has(tabId)) return;
  const payload = await loadPayload();
  if (await userScriptsAvailable()) {
    if (!chrome.userScripts.execute) throw new Error("Reload the FlexStudent tab once to activate the update.");
    const shim = await readBundled("userscript-shim.js");
    await chrome.scripting.insertCSS({ target: { tabId }, css: `${payload.files["shared.css"]}\n${payload.files["styles.css"]}` });
    await chrome.userScripts.execute({ target: { tabId }, world: "USER_SCRIPT", js: [{ code: shim }, { code: payload.files["content.js"] }] });
    if (!(await waitForPort(tabId, 3000))) throw new Error("Reload the FlexStudent tab once to activate the update.");
  } else {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["shared.css", "styles.css"] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  }
}

function relayToTab(tabId, msg) {
  const port = ports.get(tabId);
  if (!port) return chrome.tabs.sendMessage(tabId, msg); // fallback mode: content script has real chrome.*
  return new Promise((resolve) => {
    const id = relaySeq++;
    const timer = setTimeout(() => { relays.delete(id); resolve({ ok: false, message: "The page did not answer. Refresh it and try again." }); }, RELAY_TIMEOUT_MS);
    relays.set(id, { resolve, timer });
    port.postMessage({ t: "msg", id, msg });
  });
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

chrome.runtime.onUserScriptConnect.addListener((port) => {
  const tabId = port.sender?.tab?.id;
  if (port.name !== "jf-content" || tabId == null || (port.sender.frameId || 0) !== 0) return;
  ports.set(tabId, port);

  port.onMessage.addListener(async (m) => {
    if (m.t === "req") {
      try {
        const op = storageOps[m.op];
        if (!op) throw new Error("Unsupported operation");
        port.postMessage({ t: "res", id: m.id, ok: true, result: await op(...(m.args || [])) });
      } catch (err) {
        port.postMessage({ t: "res", id: m.id, ok: false, error: String(err?.message || err) });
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

chrome.runtime.onUserScriptMessage.addListener((msg, sender) => {
  if (msg?.t === "css") injectCss(sender).catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const visible = Object.fromEntries(Object.entries(changes).filter(([key]) => !isInternalKey(key)));
  if (!Object.keys(visible).length) return;
  for (const port of ports.values()) port.postMessage({ t: "changed", changes: visible });
});

/* ---------- requests from the popup shell ---------- */

const handlers = {
  "jf:status": () => buildStatus(),
  "jf:check": async () => { await checkForUpdate(); return buildStatus(); },
  "jf:assets": async () => {
    const p = await loadPayload();
    return { html: p.files["popup-ui.html"], js: p.files["popup.js"], css: p.files["shared.css"], ref: p.ref };
  },
  "jf:ensure": async (m) => { await ensureInjected(m.tabId); return { ok: true }; },
  "jf:relay": (m) => relayToTab(m.tabId, m.msg)
};

chrome.runtime.onMessage.addListener((m, sender, sendResponse) => {
  const handler = sender.id === chrome.runtime.id && handlers[m?.type];
  if (!handler) return false;
  Promise.resolve(handler(m)).then(sendResponse, (err) => sendResponse({ error: String(err?.message || err) }));
  return true;
});

/* ---------- lifecycle ---------- */

async function start() {
  await registerScripts();
  chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: CHECK_EVERY_MIN });
  await checkForUpdate();
}

chrome.runtime.onInstalled.addListener(() => { start().catch(() => {}); });
chrome.runtime.onStartup.addListener(() => { start().catch(() => {}); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) checkForUpdate();
});
