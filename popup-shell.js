/* Popup shell: owns the real chrome.* APIs and serves a whitelist of them to the sandboxed UI. */

const frame = document.getElementById("ui");
const FEE_HOST = "https://www.nu.edu.pk/";
const hidden = (key) => String(key).startsWith("jf"); // updater internals are never exposed to the UI

/** Runs inside the FlexStudent tab: click the matching nav link, else navigate directly. */
function navigateInPage(targetRoutes) {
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

const ops = {
  async "storage.get"(keys) {
    const result = await chrome.storage.local.get(keys ?? null);
    for (const key of Object.keys(result)) if (hidden(key)) delete result[key];
    return result;
  },
  async "storage.set"(items) {
    if (Object.keys(items || {}).some(hidden)) throw new Error("Reserved storage key");
    await chrome.storage.local.set(items);
  },
  async "storage.remove"(keys) {
    if ([].concat(keys).some(hidden)) throw new Error("Reserved storage key");
    await chrome.storage.local.remove(keys);
  },
  async "tabs.sendMessage"(tabId, msg) {
    const res = await chrome.runtime.sendMessage({ type: "jf:relay", tabId, msg });
    if (res?.error) throw new Error(res.error);
    return res;
  },
  "tabs.query": (q) => chrome.tabs.query(q),
  "tabs.update": (id, props) => chrome.tabs.update(id, props),
  "tabs.create": (props) => chrome.tabs.create(props),
  "windows.update": (id, props) => chrome.windows.update(id, props),
  "tabs.sendMessage": (tabId, msg) => chrome.runtime.sendMessage({ type: "jf:relay", tabId, msg }),
  async "jf.ensure"(tabId) {
    const res = await chrome.runtime.sendMessage({ type: "jf:ensure", tabId });
    if (res?.error) throw new Error(res.error);
  },
  async "jf.fetchText"(url, timeoutMs = 5000) {
    if (!String(url).startsWith(FEE_HOST)) throw new Error("Host not allowed");
    const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.text();
  },
  async "jf.navigate"(tabId, routes) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, args: [routes], func: navigateInPage });
    } catch {
      await chrome.tabs.update(tabId, { url: `https://flexstudent.nu.edu.pk${routes[0]}` });
    }
  },
  "jf.close": () => window.close()
};

window.addEventListener("message", async (event) => {
  const m = event.data;
  if (event.source !== frame.contentWindow) return;

  if (m?.jf === "size") {
    frame.style.height = `${Math.max(120, Math.min(m.height, 560))}px`;
  } else if (m?.jf === "ready") {
    sendUi();
  } else if (m?.jf === "req") {
    const reply = { jf: "res", id: m.id };
    try {
      const op = Object.hasOwn(ops, m.op) && ops[m.op];
      if (!op) throw new Error("Unsupported operation");
      reply.ok = true;
      reply.result = await op(...(m.args || []));
    } catch (err) {
      reply.ok = false;
      reply.error = String(err?.message || err);
    }
    frame.contentWindow.postMessage(reply, "*");
  }
});

async function sendUi() {
  const [assets, bridge] = await Promise.all([
    chrome.runtime.sendMessage({ type: "jf:assets" }),
    fetch(chrome.runtime.getURL("sandbox-bridge.js")).then((r) => r.text())
  ]);
  frame.contentWindow.postMessage({ jf: "init", html: assets.html, js: assets.js, css: assets.css, bridge }, "*");
}

/* Update banner + background refresh */

function showBanner(text, buttonLabel, onClick) {
  document.getElementById("jf-banner-text").textContent = text;
  const btn = document.getElementById("jf-banner-btn");
  btn.textContent = buttonLabel;
  btn.onclick = onClick;
  document.getElementById("jf-banner").hidden = false;
}

async function refreshBanner(status) {
  if (!status || status.error) return;
  if (!status.userScriptsAvailable) {
    showBanner("Silent updates are off. Turn on “Allow User Scripts” for this extension.", "Open settings",
      () => chrome.tabs.create({ url: `chrome://extensions/?id=${status.extensionId}` }));
  } else if (status.shell?.required || status.shell?.updateAvailable) {
    const text = status.shell.required
      ? `Version ${status.shell.version} is needed for the latest features. Download it, then reload the extension.`
      : `Version ${status.shell.version} is available. Download it, then reload the extension.`;
    showBanner(text, "Get update", () => chrome.tabs.create({ url: status.releasesUrl }));
  }
}

(async () => {
  const status = await chrome.runtime.sendMessage({ type: "jf:status" });
  refreshBanner(status);
  const stale = !status?.lastCheck || Date.now() - status.lastCheck > 30 * 60 * 1000;
  if (stale) refreshBanner(await chrome.runtime.sendMessage({ type: "jf:check" }));
})();
