/*
 * Runs inside the sandboxed popup document. Recreates the few chrome.* calls that
 * popup.js uses by forwarding them to the popup shell, which owns the real APIs.
 */
(() => {
  let seq = 1;
  const pending = new Map();

  window.addEventListener("message", (event) => {
    const m = event.data;
    if (event.source !== parent || m?.jf !== "res") return;
    const entry = pending.get(m.id);
    if (!entry) return;
    pending.delete(m.id);
    m.ok ? entry.resolve(m.result) : entry.reject(new Error(m.error || "Request failed"));
  });

  const call = (op, ...args) => new Promise((resolve, reject) => {
    const id = seq++;
    pending.set(id, { resolve, reject });
    parent.postMessage({ jf: "req", id, op, args }, "*");
  });

  window.chrome = {
    storage: { local: { get: (k) => call("storage.get", k), set: (v) => call("storage.set", v), remove: (k) => call("storage.remove", k) } },
    tabs: {
      query: (q) => call("tabs.query", q),
      update: (id, props) => call("tabs.update", id, props),
      create: (props) => call("tabs.create", props),
      sendMessage: (id, msg) => call("tabs.sendMessage", id, msg)
    },
    windows: { update: (id, props) => call("windows.update", id, props) },
    jf: {
      fetchText: (url, timeoutMs) => call("jf.fetchText", url, timeoutMs),
      ensureInjected: (tabId) => call("jf.ensure", tabId),
      navigateToRoutes: (tabId, routes) => call("jf.navigate", tabId, routes),
      closePopup: () => call("jf.close")
    }
  };

  // Measure the body, not the viewport, so the popup can shrink as well as grow.
  const reportSize = () => parent.postMessage({ jf: "size", height: Math.ceil(document.body.getBoundingClientRect().height) }, "*");
  new ResizeObserver(reportSize).observe(document.body);
  window.addEventListener("load", reportSize);
  reportSize();
})();
