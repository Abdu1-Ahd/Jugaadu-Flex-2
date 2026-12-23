const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const core = require("../updater-core.js");

const sha = (t) => crypto.createHash("sha256").update(t, "utf8").digest("hex");
const goodInfo = (over = {}) => ({
  schema: 1, build: 4, ref: "a".repeat(40), shellVersion: "3.1.0", minShellVersion: "3.1.0",
  files: Object.fromEntries(core.PAYLOAD_FILES.map((n) => [n, sha(n)])), ...over
});

test("compareVersions orders dotted versions", () => {
  assert.equal(core.compareVersions("3.1.0", "3.1.0"), 0);
  assert.equal(core.compareVersions("3.1.0", "3.0.9"), 1);
  assert.equal(core.compareVersions("3.9", "3.10"), -1);
  assert.equal(core.compareVersions("3.1", "3.1.0"), 0);
  assert.equal(core.compareVersions(undefined, "1"), -1);
});

test("parseUpdateInfo accepts a valid release and rejects malformed ones", () => {
  assert.ok(core.parseUpdateInfo(goodInfo()));
  assert.equal(core.parseUpdateInfo(null), null);
  assert.equal(core.parseUpdateInfo(goodInfo({ schema: 2 })), null);
  assert.equal(core.parseUpdateInfo(goodInfo({ ref: "main; rm -rf" })), null, "ref must be a commit hash");
  assert.equal(core.parseUpdateInfo(goodInfo({ ref: "../../evil" })), null);
  const missing = goodInfo();
  delete missing.files["content.js"];
  assert.equal(core.parseUpdateInfo(missing), null);
  assert.equal(core.parseUpdateInfo(goodInfo({ files: { ...goodInfo().files, "content.js": "nothex" } })), null);
});

test("needsPayloadUpdate detects new refs, changed hashes and supports rollback", () => {
  const info = core.parseUpdateInfo(goodInfo());
  assert.equal(core.needsPayloadUpdate(info, null), true);
  assert.equal(core.needsPayloadUpdate(info, { ref: "bundled", hashes: info.files }), true);
  assert.equal(core.needsPayloadUpdate(info, { ref: info.ref, hashes: info.files }), false);
  assert.equal(core.needsPayloadUpdate(info, { ref: info.ref, hashes: { ...info.files, "popup.js": "0".repeat(64) } }), true);
  const older = core.parseUpdateInfo(goodInfo({ ref: "b".repeat(40), build: 3 }));
  assert.equal(core.needsPayloadUpdate(older, { ref: info.ref, hashes: info.files }), true, "reverting update.json rolls clients back");
  assert.equal(core.needsPayloadUpdate(core.parseUpdateInfo(goodInfo({ disabled: true })), null), false, "kill switch");
});

test("shellStatus flags optional and required shell updates", () => {
  const info = core.parseUpdateInfo(goodInfo({ shellVersion: "3.2.0", minShellVersion: "3.1.5" }));
  assert.deepEqual(core.shellStatus(info, "3.1.0"), { updateAvailable: true, required: true, version: "3.2.0" });
  assert.deepEqual(core.shellStatus(info, "3.1.5"), { updateAvailable: true, required: false, version: "3.2.0" });
  assert.deepEqual(core.shellStatus(info, "3.2.0"), { updateAvailable: false, required: false, version: "3.2.0" });
});

test("fileUrl pins files to the release commit", () => {
  const info = core.parseUpdateInfo(goodInfo());
  assert.equal(core.fileUrl(info, "content.js"), `https://raw.githubusercontent.com/${core.REPO}/${"a".repeat(40)}/content.js`);
});

test("verifyFiles rejects tampered or empty downloads", async () => {
  const texts = Object.fromEntries(core.PAYLOAD_FILES.map((n) => [n, n]));
  const info = core.parseUpdateInfo(goodInfo());
  await core.verifyFiles(info, texts);
  await assert.rejects(core.verifyFiles(info, { ...texts, "content.js": "evil()" }), /integrity/);
  await assert.rejects(core.verifyFiles(info, { ...texts, "popup.js": "" }), /empty/);
  await assert.rejects(core.verifyFiles(info, { ...texts, "styles.css": undefined }), /empty/);
});

test("only exact updater keys are reserved", () => {
  for (const key of ["jfPayload", "jfStatus", "jfSource", "jfMoved"]) assert.equal(core.isInternalKey(key), true, key);
  for (const key of ["jfeedback", "jf", "autoEnhance", "feedbackOption", "rollNo"]) assert.equal(core.isInternalKey(key), false, key);
});

test("movedTo accepts a plain branch name and nothing else", () => {
  assert.equal(core.parseUpdateInfo(goodInfo({ movedTo: "main" })).movedTo, "main");
  assert.equal(core.parseUpdateInfo(goodInfo({ movedTo: "release/3.x" })).movedTo, "release/3.x");
  for (const bad of ["../evil", "a b", "x?y=1", "https://evil.example", "-rf", "", 5]) {
    assert.equal(core.parseUpdateInfo(goodInfo({ movedTo: bad })).movedTo, "", String(bad));
  }
  assert.equal(core.parseUpdateInfo(goodInfo()).movedTo, "");
});

test("update and mirror URLs", () => {
  assert.equal(core.updateUrlFor("main"), `https://raw.githubusercontent.com/${core.REPO}/main/update.json`);
  assert.equal(core.mirrorUrl("a".repeat(40), "content.js"), `https://cdn.jsdelivr.net/gh/${core.REPO}@${"a".repeat(40)}/content.js`);
});

test("planShellVersion forces a version bump when shell files changed", () => {
  const previous = { shellVersion: "3.1.0", minShellVersion: "3.1.0" };
  assert.deepEqual(core.planShellVersion({ shellChanged: false, manifestVersion: "3.1.0", previous }), { minShellVersion: "3.1.0" });
  assert.match(core.planShellVersion({ shellChanged: true, manifestVersion: "3.1.0", previous }).error, /Bump/);
  assert.deepEqual(core.planShellVersion({ shellChanged: true, manifestVersion: "3.2.0", previous }), { minShellVersion: "3.2.0" });
  assert.deepEqual(core.planShellVersion({ shellChanged: true, manifestVersion: "3.2.0", previous, compatible: true }), { minShellVersion: "3.1.0" });
});

test("every shell and payload file exists, and they do not overlap", () => {
  for (const name of core.SHELL_FILES) assert.ok(fs.existsSync(path.join(__dirname, "..", name)), name);
  assert.deepEqual(core.SHELL_FILES.filter((n) => core.PAYLOAD_FILES.includes(n)), []);
});

test("every payload file exists in the repo", () => {
  for (const name of core.PAYLOAD_FILES) assert.ok(fs.existsSync(path.join(__dirname, "..", name)), name);
});

/* ---- userscript shim, driven through a fake chrome.runtime port ---- */

const plain = (v) => JSON.parse(JSON.stringify(v)); // objects made inside vm contexts have a foreign prototype

function loadShim({ eager = false, ref = "abc" } = {}) {
  const sent = [];
  const timers = [];
  let handlers = { message: [], disconnect: [] };
  let connects = 0;
  const makePort = () => {
    connects++;
    handlers = { message: [], disconnect: [] };
    return {
      postMessage: (m) => sent.push(m),
      onMessage: { addListener: (fn) => handlers.message.push(fn) },
      onDisconnect: { addListener: (fn) => handlers.disconnect.push(fn) }
    };
  };
  const sandbox = { chrome: { runtime: { id: "x", connect: makePort } }, setTimeout: (fn) => timers.push(fn), __jfRef: ref, __jfEager: eager };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "userscript-shim.js"), "utf8"), sandbox);
  const receive = (m) => handlers.message.forEach((fn) => fn(m));
  const disconnect = () => handlers.disconnect.forEach((fn) => fn());
  const runTimers = () => timers.splice(0).forEach((fn) => fn());
  const requests = () => sent.filter((m) => m.t === "req");
  return { sandbox, sent, receive, disconnect, runTimers, requests, connects: () => connects };
}

test("shim: storage calls round-trip through the port", async () => {
  const { sandbox, sent, receive } = loadShim();
  const pending = sandbox.chrome.storage.local.get("autoEnhance");
  assert.deepEqual(plain(sent[0]), { t: "hello", ref: "abc" }, "first message tells the worker which payload this page runs");
  assert.deepEqual(plain(sent[1]), { t: "req", id: 1, op: "storage.get", args: ["autoEnhance"] });
  receive({ t: "res", id: 1, ok: true, result: { autoEnhance: false } });
  assert.deepEqual(plain(await pending), { autoEnhance: false });

  const failing = sandbox.chrome.storage.local.set({ jfPayload: 1 });
  receive({ t: "res", id: 2, ok: false, error: "Reserved storage key" });
  await assert.rejects(failing, /Reserved/);
});

test("shim: popup messages reach onMessage listeners and replies go back", () => {
  const { sandbox, sent, receive } = loadShim();
  sandbox.chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    setImmediate(() => sendResponse({ ok: true, echoed: msg.action }));
    return true;
  });
  receive({ t: "msg", id: 9, msg: { action: "runGpa" } });
  return new Promise((resolve) => setImmediate(() => {
    assert.deepEqual(plain(sent.at(-1)), { t: "msgRes", id: 9, response: { ok: true, echoed: "runGpa" } });
    resolve();
  }));
});

test("shim: storage.onChanged forwards worker events", () => {
  const { sandbox, receive } = loadShim();
  const seen = [];
  sandbox.chrome.storage.onChanged.addListener((changes, area) => seen.push([changes, area]));
  receive({ t: "changed", changes: { feedbackOption: { newValue: "Agree" } } });
  assert.deepEqual(plain(seen), [[{ feedbackOption: { newValue: "Agree" } }, "local"]]);
});

test("shim: a request lost to a worker restart is retried once after reconnecting", async () => {
  const { sandbox, receive, disconnect, runTimers, requests, connects } = loadShim();
  const pending = sandbox.chrome.storage.local.get("rollNo");
  assert.equal(requests().length, 1);
  disconnect();
  runTimers();
  assert.equal(connects(), 2, "reconnected");
  assert.equal(requests().length, 2, "request sent again");
  receive({ t: "res", id: 1, ok: true, result: { rollNo: "21K-1234" } });
  assert.deepEqual(plain(await pending), { rollNo: "21K-1234" });
});

test("shim: a second restart rejects instead of retrying forever", async () => {
  const { sandbox, disconnect, runTimers } = loadShim();
  const pending = sandbox.chrome.storage.local.get("x");
  disconnect();
  runTimers();
  disconnect();
  await assert.rejects(pending, /restarted/);
});

test("shim: stays disconnected when idle unless eager mode is on", () => {
  const lazy = loadShim();
  lazy.disconnect();
  lazy.runTimers();
  assert.equal(lazy.connects(), 1, "no reconnect loop while nothing is waiting");
  lazy.sandbox.__jfReconnect();
  assert.equal(lazy.connects(), 2, "worker can ask the page to reconnect");

  const eager = loadShim({ eager: true });
  eager.disconnect();
  eager.runTimers();
  assert.equal(eager.connects(), 2, "older Chrome reconnects by itself");
});

/* ---- the real service worker against a stale mirror ---- */

/** Load background.js with stand-ins for chrome.* and the network; returns a function that runs one update check. */
function loadWorker({ cachedBuild, highestBuild, github, mirror }) {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const files = Object.fromEntries(core.PAYLOAD_FILES.map((n) => [n, `installed ${n}`]));
  const version = JSON.parse(read("manifest.json")).version;
  const store = { jfPayload: { ref: "1111111", build: cachedBuild, files, hashes: {}, shellVersion: version } };
  if (highestBuild) store.jfStatus = { highestBuild };
  let onMessage;
  const event = { addListener() {} };
  const chrome = {
    runtime: {
      id: "test", getManifest: () => ({ version }), getURL: (f) => `ext://${f}`,
      onMessage: { addListener: (fn) => (onMessage = fn) }, onInstalled: event, onStartup: event
    },
    alarms: { onAlarm: event, create() {} },
    scripting: { async registerContentScripts() {}, async unregisterContentScripts() {} },
    storage: {
      onChanged: event,
      local: {
        get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in store).map((k) => [k, store[k]])),
        set: async (items) => Object.assign(store, items),
        remove: async (key) => delete store[key]
      }
    }
  };
  const release = async (build) => {
    const remote = Object.fromEntries(core.PAYLOAD_FILES.map((n) => [n, `build ${build} ${n}`]));
    const hashes = {};
    for (const n of core.PAYLOAD_FILES) hashes[n] = await core.sha256Hex(remote[n]);
    return { info: { schema: 1, build, ref: `${build}`.repeat(7), files: hashes }, remote };
  };
  const fetch = async (url) => {
    const fromMirror = url.startsWith(core.MIRROR_BASE);
    const build = fromMirror ? mirror : github;
    if (build === undefined) throw new Error("unreachable");
    const { info, remote } = await release(build);
    const name = url.split("/").pop();
    const body = name === "update.json" ? JSON.stringify(info) : remote[name];
    return { ok: true, text: async () => body };
  };
  const context = vm.createContext({
    chrome, fetch, navigator: { userAgent: "Chrome/140" }, console, crypto, TextEncoder, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval
  });
  context.importScripts = (f) => vm.runInContext(read(f), context);
  vm.runInContext(read("background.js"), context);
  return async () => {
    const status = await new Promise((resolve) => onMessage({ type: "jf:check" }, { id: "test" }, resolve));
    return { build: store.jfPayload.build, error: status.lastError };
  };
}

test("an out-of-date mirror cannot downgrade an install", async () => {
  const check = loadWorker({ cachedBuild: 5, mirror: 3 });
  const result = await check();
  assert.equal(result.build, 5);
  assert.match(result.error, /backup copy/);
});

test("a newer mirror release is applied when GitHub is unreachable", async () => {
  assert.deepEqual(await loadWorker({ cachedBuild: 5, mirror: 6 })(), { build: 6, error: "" });
});

test("a rollback published on GitHub itself is still applied", async () => {
  assert.deepEqual(await loadWorker({ cachedBuild: 5, github: 3, mirror: 6 })(), { build: 3, error: "" });
});

test("the update button opens the branch that has the updater", () => {
  assert.equal(core.RELEASES_URL, `https://github.com/${core.REPO}/tree/${core.BRANCH}`);
});

test("the newest build seen is remembered across a reload of the extension", async () => {
  assert.equal((await loadWorker({ cachedBuild: 0, highestBuild: 5, mirror: 3 })()).build, 0);
});
