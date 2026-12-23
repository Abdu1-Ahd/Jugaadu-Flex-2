/* Jugaadu Flex — update logic (pure functions, no chrome.* calls, unit tested). */

(function (root) {
  const REPO = "Abdu1-Ahd/Jugaadu-Flex-2";
  const BRANCH = "v3.0";
  const RAW_BASE = "https://raw.githubusercontent.com";
  const UPDATE_URL = `${RAW_BASE}/${REPO}/${BRANCH}/update.json`;
  // Links to the branch: the repository's default branch is an older version without the updater.
  const RELEASES_URL = `https://github.com/${REPO}/tree/${BRANCH}`;
  const MIRROR_BASE = "https://cdn.jsdelivr.net/gh";

  /** Files that update silently. Anything not listed needs a manual reload. */
  const PAYLOAD_FILES = ["content.js", "shared.css", "styles.css", "popup-ui.html", "popup.js"];

  /** Files that make up the shell. Changing any of them needs a manual reload, so releases must say so. */
  const SHELL_FILES = [
    "manifest.json", "background.js", "updater-core.js", "userscript-shim.js", "popup.html",
    "popup-shell.js", "sandbox.html", "sandbox-boot.js", "sandbox-bridge.js"
  ];

  /** Storage keys the updater owns. Page scripts and the popup UI can never read or write these. */
  const INTERNAL_KEYS = ["jfPayload", "jfStatus", "jfSource", "jfMoved"];
  const isInternalKey = (key) => INTERNAL_KEYS.includes(String(key));

  const BRANCH_RE = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._/-]{0,59}$/;

  const updateUrlFor = (branch, rawBase = RAW_BASE, repo = REPO) => `${rawBase}/${repo}/${branch}/update.json`;
  /** jsDelivr copy of a file, used only when raw.githubusercontent.com is unreachable. Hashes still apply. */
  const mirrorUrl = (refOrBranch, name, repo = REPO) => `${MIRROR_BASE}/${repo}@${refOrBranch}/${name}`;

  /** Compare dotted versions: -1, 0 or 1. Missing parts count as 0. */
  function compareVersions(a, b) {
    const pa = String(a ?? "0").split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b ?? "0").split(".").map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff) return diff < 0 ? -1 : 1;
    }
    return 0;
  }

  async function sha256Hex(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /** Validate and normalise update.json. Returns null if it cannot be trusted. */
  function parseUpdateInfo(raw) {
    if (!raw || typeof raw !== "object" || raw.schema !== 1) return null;
    if (typeof raw.ref !== "string" || !/^[0-9a-f]{7,40}$/i.test(raw.ref)) return null;
    if (!raw.files || typeof raw.files !== "object") return null;
    const files = {};
    for (const name of PAYLOAD_FILES) {
      const hash = raw.files[name];
      if (typeof hash !== "string" || !/^[0-9a-f]{64}$/i.test(hash)) return null;
      files[name] = hash.toLowerCase();
    }
    return {
      ref: raw.ref,
      build: Number.isInteger(raw.build) ? raw.build : 0,
      files,
      minShellVersion: String(raw.minShellVersion || "0"),
      shellVersion: String(raw.shellVersion || "0"),
      disabled: raw.disabled === true,
      movedTo: typeof raw.movedTo === "string" && BRANCH_RE.test(raw.movedTo) ? raw.movedTo : "",
      notes: typeof raw.notes === "string" ? raw.notes.slice(0, 300) : ""
    };
  }

  /**
   * jsDelivr can serve an old copy of update.json. Never let it move an install back to an earlier build;
   * deliberate rollbacks are published on GitHub itself, which is not restricted.
   */
  const isStaleMirror = (info, newestBuild, fromMirror) => fromMirror && info.build < newestBuild;

  /** True when the remote payload differs from what is cached. Reverting update.json therefore rolls back. */
  function needsPayloadUpdate(info, cached) {
    if (!info || info.disabled) return false;
    if (!cached || cached.ref !== info.ref) return true;
    return PAYLOAD_FILES.some((name) => cached.hashes?.[name] !== info.files[name]);
  }

  /** Classify the shell (manifest, background, bridge) relative to the remote release. */
  function shellStatus(info, installedVersion) {
    if (!info) return { updateAvailable: false, required: false, version: installedVersion };
    const required = compareVersions(installedVersion, info.minShellVersion) < 0;
    const updateAvailable = compareVersions(installedVersion, info.shellVersion) < 0;
    return { updateAvailable, required, version: info.shellVersion };
  }

  /**
   * Decide the shell version fields for a release.
   * If shell files changed since the last release the manifest version must be bumped, and unless the change is
   * backward compatible (`compatible`) older shells are held back from the new payload.
   */
  function planShellVersion({ shellChanged, manifestVersion, previous, compatible }) {
    const keep = previous.minShellVersion || manifestVersion;
    if (!shellChanged) return { minShellVersion: keep };
    if (compareVersions(manifestVersion, previous.shellVersion || "0") <= 0) {
      return { error: "Shell files changed since the last release. Bump \"version\" in manifest.json first." };
    }
    return { minShellVersion: compatible ? keep : manifestVersion };
  }

  function fileUrl(info, name, rawBase = RAW_BASE, repo = REPO) {
    return `${rawBase}/${repo}/${info.ref}/${name}`;
  }

  /** Verify downloaded files against the hashes in update.json. Throws on any mismatch. */
  async function verifyFiles(info, texts) {
    for (const name of PAYLOAD_FILES) {
      const text = texts[name];
      if (typeof text !== "string" || !text.length) throw new Error(`${name} is empty`);
      if ((await sha256Hex(text)) !== info.files[name]) throw new Error(`${name} failed its integrity check`);
    }
  }

  const api = {
    REPO, BRANCH, RAW_BASE, UPDATE_URL, RELEASES_URL, MIRROR_BASE, PAYLOAD_FILES, SHELL_FILES, INTERNAL_KEYS,
    isInternalKey, updateUrlFor, mirrorUrl, planShellVersion,
    compareVersions, sha256Hex, parseUpdateInfo, isStaleMirror, needsPayloadUpdate, shellStatus, fileUrl, verifyFiles
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.JFUpdater = api;
})(typeof globalThis !== "undefined" ? globalThis : self);
