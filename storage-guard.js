/*
 * Jugaadu Flex — storage access for page scripts and the popup UI.
 * Keys starting with "jf" belong to the updater and are never readable or writable from outside it.
 * Shared by background.js (importScripts) and popup.html (script tag).
 */
(function (root) {
  const isInternalKey = (key) => String(key).startsWith("jf");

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

  root.JFStorage = { isInternalKey, storageOps };
})(globalThis);
