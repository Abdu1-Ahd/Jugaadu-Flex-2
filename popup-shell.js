/* Popup shell: owns the real chrome.* APIs and serves a whitelist of them to the sandboxed UI. */

const frame = document.getElementById("ui");
const FEE_HOST = "https://www.nu.edu.pk/";
const hidden = (key) => JFUpdater.isInternalKey(key); // updater internals are never exposed to the UI
const STALE_DAYS = 7;
let focused = false;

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
  // Only the sandboxed page (opaque origin "null") may use the bridge. If the frame ever ends up on a website, ignore it.
  if (event.source !== frame.contentWindow || event.origin !== "null") return;

  if (m?.jf === "size") {
    frame.style.height = `${Math.max(120, Math.min(m.height, 560))}px`;
    if (!focused) {
      focused = true;
      frame.focus(); // let keyboard users land in the popup UI
    }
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

const validAssets = (a) => !!a && !a.error
  && ["html", "js", "css"].every((k) => typeof a[k] === "string" && a[k].length)
  && /<\/body>/i.test(a.html) && /<script[^>]*src="popup\.js"/i.test(a.html);

const readBundled = (name) => fetch(chrome.runtime.getURL(name)).then((r) => r.text());

/** Downloaded UI from the worker, or the copy bundled in the extension if that is missing or malformed. */
async function loadAssets() {
  let assets = null;
  try {
    assets = await chrome.runtime.sendMessage({ type: "jf:assets" });
  } catch {}
  if (validAssets(assets)) return assets;
  const [html, js, css] = await Promise.all(["popup-ui.html", "popup.js", "shared.css"].map(readBundled));
  return { html, js, css };
}

async function sendUi() {
  const [assets, bridge] = await Promise.all([loadAssets(), readBundled("sandbox-bridge.js")]);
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
    // Chrome 138+ has a per-extension switch; 120-137 use the global Developer mode switch.
    const how = status.chromeMajor >= 138 ? "Turn on “Allow User Scripts” for this extension." : "Turn on Developer mode on the extensions page.";
    showBanner(`Silent updates are off. ${how}`, "Open settings",
      () => chrome.tabs.create({ url: `chrome://extensions/?id=${status.extensionId}` }));
  } else if (status.shell?.required || status.shell?.updateAvailable) {
    const text = status.shell.required
      ? `Version ${status.shell.version} is needed for the latest features. Download it, then reload the extension.`
      : `Version ${status.shell.version} is available. Download it, then reload the extension.`;
    showBanner(text, "Get update", () => chrome.tabs.create({ url: status.releasesUrl }));
  } else if (status.lastCheck && status.lastSuccess && Date.now() - status.lastSuccess > STALE_DAYS * 86400000) {
    const days = Math.floor((Date.now() - status.lastSuccess) / 86400000);
    showBanner(`Could not reach GitHub for ${days} days, so updates are paused.`, "Retry", async () => {
      document.getElementById("jf-banner").hidden = true;
      refreshBanner(await chrome.runtime.sendMessage({ type: "jf:check" }));
    });
  }
}

(async () => {
  const status = await chrome.runtime.sendMessage({ type: "jf:status" });
  refreshBanner(status);
  const stale = !status?.lastCheck || Date.now() - status.lastCheck > 30 * 60 * 1000;
  if (stale) refreshBanner(await chrome.runtime.sendMessage({ type: "jf:check" }));
})();
