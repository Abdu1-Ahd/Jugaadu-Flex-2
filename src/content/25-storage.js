/** Best-effort write to chrome.storage.local; a failed write must not become an unhandled rejection. */
function saveLocal(items) {
  try {
    Promise.resolve(globalThis.chrome?.storage?.local?.set(items)).catch((err) => logError("storage write", err));
  } catch (err) {
    logError("storage write", err);
  }
}
