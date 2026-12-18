/*
 * Jugaadu Flex — chrome.* bridge for the USER_SCRIPT world.
 *
 * Remotely updated scripts run in Chrome's user-script world, which only has
 * chrome.runtime messaging. This shim recreates the small slice of chrome.* that
 * content.js uses (storage.local, storage.onChanged, runtime.onMessage) on top
 * of a long-lived port to the service worker. It is bundled with the extension
 * and prepended to the remote payload, so it never needs to be downloaded.
 */
(() => {
  if (globalThis.__jfShim || typeof chrome === "undefined" || !chrome.runtime?.connect) return;
  globalThis.__jfShim = true;

  const rt = chrome.runtime;
  const pending = new Map();
  const messageListeners = new Set();
  const changeListeners = new Set();
  let port = null;
  let nextId = 1;
  let dead = false;

  function connect() {
    if (dead) return null;
    try {
      port = rt.connect({ name: "jf-content" });
    } catch {
      dead = true; // extension was reloaded or removed; this page needs a refresh
      return null;
    }
    port.onMessage.addListener(onPortMessage);
    port.onDisconnect.addListener(() => {
      port = null;
      for (const entry of pending.values()) entry.reject(new Error("Extension restarted"));
      pending.clear();
      setTimeout(connect, 500); // service worker was stopped; reconnect so popup actions still reach this tab
    });
    return port;
  }

  function request(op, args) {
    return new Promise((resolve, reject) => {
      const p = port || connect();
      if (!p) return reject(new Error("Extension context invalidated"));
      const id = nextId++;
      pending.set(id, { resolve, reject });
      p.postMessage({ t: "req", id, op, args });
    });
  }

  function onPortMessage(m) {
    if (m.t === "res") {
      const entry = pending.get(m.id);
      if (!entry) return;
      pending.delete(m.id);
      m.ok ? entry.resolve(m.result) : entry.reject(new Error(m.error || "Request failed"));
    } else if (m.t === "changed") {
      for (const fn of changeListeners) {
        try { fn(m.changes, "local"); } catch {}
      }
    } else if (m.t === "msg") {
      dispatchMessage(m);
    }
  }

  function dispatchMessage(m) {
    let responded = false;
    let asyncExpected = false;
    const sendResponse = (response) => {
      if (responded) return;
      responded = true;
      port?.postMessage({ t: "msgRes", id: m.id, response });
    };
    for (const fn of messageListeners) {
      try {
        if (fn(m.msg, {}, sendResponse) === true) asyncExpected = true;
      } catch {}
    }
    if (!asyncExpected && !responded) sendResponse(undefined);
  }

  const listenerApi = (set) => ({
    addListener: (fn) => set.add(fn),
    removeListener: (fn) => set.delete(fn),
    hasListener: (fn) => set.has(fn)
  });

  /** Promise API with optional trailing callback, like the real chrome.storage. */
  const storageOp = (op) => (...args) => {
    const cb = typeof args[args.length - 1] === "function" ? args.pop() : null;
    const promise = request(op, args);
    if (!cb) return promise;
    promise.then(cb, () => cb());
    return undefined;
  };

  const shim = {
    runtime: { onMessage: listenerApi(messageListeners), id: rt.id },
    storage: {
      local: { get: storageOp("storage.get"), set: storageOp("storage.set"), remove: storageOp("storage.remove") },
      onChanged: listenerApi(changeListeners)
    }
  };

  globalThis.chrome = shim;
  connect();
})();
