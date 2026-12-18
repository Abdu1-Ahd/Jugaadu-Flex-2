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

test("every payload file exists in the repo", () => {
  for (const name of core.PAYLOAD_FILES) assert.ok(fs.existsSync(path.join(__dirname, "..", name)), name);
});

/* ---- userscript shim, driven through a fake chrome.runtime port ---- */

const plain = (v) => JSON.parse(JSON.stringify(v)); // objects made inside vm contexts have a foreign prototype

function loadShim() {
  const sent = [];
  const handlers = { message: [], disconnect: [] };
  const port = {
    postMessage: (m) => sent.push(m),
    onMessage: { addListener: (fn) => handlers.message.push(fn) },
    onDisconnect: { addListener: (fn) => handlers.disconnect.push(fn) }
  };
  const sandbox = { chrome: { runtime: { id: "x", connect: () => port } }, setTimeout: () => 0 };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "userscript-shim.js"), "utf8"), sandbox);
  const receive = (m) => handlers.message.forEach((fn) => fn(m));
  return { sandbox, sent, receive, handlers };
}

test("shim: storage calls round-trip through the port", async () => {
  const { sandbox, sent, receive } = loadShim();
  const pending = sandbox.chrome.storage.local.get("autoEnhance");
  assert.deepEqual(plain(sent[0]), { t: "req", id: 1, op: "storage.get", args: ["autoEnhance"] });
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
