/*
 * End-to-end check of the silent updater in a real Chrome (Playwright).
 *
 *   NODE_PATH=$(npm root -g) node tests/e2e/update.e2e.js
 *
 * Starts a local stand-in for GitHub, loads a copy of the extension, publishes
 * releases to it and verifies pages and the popup pick them up without a reload
 * of the extension. Not part of `node --test` because it needs Playwright + Chrome.
 */
const { chromium } = require("playwright");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const ROOT = path.join(__dirname, "..", "..");
const PAYLOAD = require("../../updater-core.js").PAYLOAD_FILES;
const PORT = 8124;
const REF = (n) => String(n).repeat(40).slice(0, 40);
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

/* ---- mock GitHub ---- */
const releases = new Map(); // ref -> files
let current = null; // update.json served
function publish(n, { tamper = false, marker = n, breakPopup = false } = {}) {
  const files = Object.fromEntries(PAYLOAD.map((f) => [f, read(f)]));
  // Test hooks: mark the build, and prove the shim's storage bridge works from remote code.
  files["content.js"] += `\n;document.documentElement.dataset.jfBuild = "${marker}";` +
    `\nchrome.storage.local.set({ e2eKey: "build-${marker}" });` +
    `\nchrome.storage.local.get(null).then((all) => { document.documentElement.dataset.jfKeys = Object.keys(all).join(","); });` +
    // a slow page action, to prove the popup does not give up while the worker would normally be idle
    `\nMESSAGE_ACTIONS.e2eSlow = () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, message: "slow done" }), 35000));`;
  if (breakPopup) files["popup-ui.html"] = files["popup-ui.html"].replace("</body>", ""); // a malformed popup must not leave the popup blank
  files["popup.js"] += `\ndocument.addEventListener("DOMContentLoaded", () => { document.body.dataset.jfBuild = "${marker}"; });`;
  const info = {
    schema: 1, build: n, ref: REF(n), shellVersion: "3.1.0", minShellVersion: "3.1.0", notes: "",
    files: Object.fromEntries(PAYLOAD.map((f) => [f, sha(files[f])]))
  };
  if (tamper) files["content.js"] += "\n;alert('evil')"; // served bytes no longer match the hash
  releases.set(info.ref, files);
  current = info;
  return info;
}
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]);
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (url === "/update.json") return res.end(JSON.stringify(current));
  if (url === "/evil.html") { res.setHeader("content-type", "text/html"); return res.end("<!doctype html><title>evil</title>"); }
  const [, , ref, file] = url.split("/");
  const files = releases.get(ref);
  if (files?.[file]) return res.end(files[file]);
  res.statusCode = 404;
  res.end("nope");
});

/* ---- helpers ---- */
function stageExtension() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jf-ext-"));
  for (const f of fs.readdirSync(ROOT)) {
    if (/^(\.git|tests|docs|scripts|node_modules)$/.test(f)) continue;
    fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  }
  const manifest = JSON.parse(read("manifest.json"));
  manifest.host_permissions.push("http://localhost/*");
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  return dir;
}

async function launch(extDir, { allowUserScripts }) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "jf-prof-"));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`]
  });
  await ctx.route("https://flexstudent.nu.edu.pk/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body><h1>Fake Flex</h1></body></html>" }));
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker"));
  const id = sw.url().split("/")[2];
  if (allowUserScripts) {
    await setUserScripts(ctx, id, true);
  }
  await sw.evaluate(() => chrome.storage.local.set({
    jfSource: { updateUrl: "http://localhost:8124/update.json", rawBase: "http://localhost:8124", repo: "r" }
  }));
  const ext = await ctx.newPage();
  await ext.goto(`chrome-extension://${id}/popup.html`);
  const send = (msg) => ext.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  return { ctx, sw, id, ext, send };
}

async function setUserScripts(ctx, id, on) {
  const settings = await ctx.newPage();
  await settings.goto("chrome://extensions");
  await settings.evaluate(([extId, value]) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: extId, userScriptsAccess: value }), [id, on]);
  await settings.close();
}

async function flexPage(ctx, settleMs = 1200) {
  const page = await ctx.newPage();
  await page.goto("https://flexstudent.nu.edu.pk/Student/Home");
  await page.waitForTimeout(settleMs);
  return page;
}
const marker = (page) => page.evaluate(() => document.documentElement.dataset.jfBuild || null);

let failures = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}\n       ${String(err.message).split("\n").slice(0, 6).join("\n       ")}`);
  }
}

(async () => {
  await new Promise((r) => server.listen(PORT, r));
  const extDir = stageExtension();

  console.log("silent updates (Allow User Scripts on)");
  const t = await launch(extDir, { allowUserScripts: true });
  await step("overlapping popup opens and update checks register each script exactly once", async () => {
    await Promise.all([1, 2, 3, 4].map(() => t.send({ type: "jf:status" })).concat([t.send({ type: "jf:check" })])); // no release yet -> 404, must not break anything
    const status = await t.send({ type: "jf:status" });
    assert.equal(status.mode, "userscripts");
    assert.equal(status.userScriptsAvailable, true);
    assert.equal(status.registerError || "", "");
    const ids = (await t.sw.evaluate(() => chrome.userScripts.getScripts())).map((x) => x.id).sort();
    assert.deepEqual(ids, ["jf-css", "jf-main"]);
  });

  publish(1);
  await step("downloads and applies release 1 without reloading the extension", async () => {
    const status = await t.send({ type: "jf:check" });
    assert.equal(status.lastError, "");
    assert.ok(status.lastSuccess > 0, "records the last successful check");
    assert.equal(status.payloadRef, REF(1));
    const page = await flexPage(t.ctx);
    assert.equal(await marker(page), "1");
    await page.close();
  });

  await step("remote code can use chrome.storage through the shim, but not updater keys", async () => {
    const stored = await t.sw.evaluate(() => chrome.storage.local.get("e2eKey"));
    assert.equal(stored.e2eKey, "build-1");
    const page = await flexPage(t.ctx);
    const keys = await page.evaluate(() => document.documentElement.dataset.jfKeys);
    assert.ok(keys.includes("e2eKey"), `keys: ${keys}`);
    assert.ok(!/jf(Payload|Status|Source)/.test(keys), `internal keys leaked: ${keys}`);
    await page.close();
  });

  await step("popup UI renders from the sandbox and runs the downloaded popup.js", async () => {
    await t.ext.reload();
    const frame = t.ext.frameLocator("#ui");
    await frame.locator("body[data-ready='true']").waitFor({ timeout: 5000 });
    assert.equal(await frame.locator("body").getAttribute("data-jf-build"), "1");
    assert.match(await frame.locator("h1").innerText(), /Jugaadu Flex/);
    const height = await t.ext.locator("#ui").evaluate((el) => el.getBoundingClientRect().height);
    const content = await frame.locator("body").evaluate((el) => Math.ceil(el.getBoundingClientRect().height));
    assert.ok(Math.abs(height - Math.max(120, content)) <= 1, `iframe ${height}px vs content ${content}px`);
  });

  await step("popup actions reach the page through the worker relay", async () => {
    const page = await flexPage(t.ctx);
    const tabs = await t.sw.evaluate(() => chrome.tabs.query({ url: "*://flexstudent.nu.edu.pk/*" }));
    const reply = await t.send({ type: "jf:relay", tabId: tabs[0].id, msg: { action: "nonsense" } });
    assert.equal(reply.ok, false);
    assert.match(reply.message, /Unknown action/);
    await page.close();
  });

  await step("a popup action that takes longer than the worker idle limit still completes", async () => {
    const page = await flexPage(t.ctx);
    try {
      const tabs = await t.sw.evaluate(() => chrome.tabs.query({ url: "*://flexstudent.nu.edu.pk/*" }));
      const reply = await t.send({ type: "jf:relay", tabId: tabs[0].id, msg: { action: "e2eSlow" } });
      assert.equal(reply.message, "slow done");
    } finally {
      await page.close();
    }
  });

  await step("a website loaded into the popup frame gets no bridge replies", async () => {
    await t.ext.reload();
    await t.ext.locator("#ui").waitFor();
    await t.ext.evaluate(() => { document.getElementById("ui").src = "http://localhost:8124/evil.html"; });
    const evil = await (async () => {
      for (let i = 0; i < 40; i++) {
        const f = t.ext.frames().find((fr) => fr.url().startsWith("http://localhost:8124/evil.html"));
        if (f) return f;
        await t.ext.waitForTimeout(100);
      }
      throw new Error("evil frame never loaded");
    })();
    const replies = await evil.evaluate(() => new Promise((resolve) => {
      const got = [];
      window.addEventListener("message", (e) => got.push(e.data));
      parent.postMessage({ jf: "req", id: 1, op: "storage.get", args: [null] }, "*");
      parent.postMessage({ jf: "req", id: 2, op: "tabs.query", args: [{}] }, "*");
      setTimeout(() => resolve(got), 800);
    }));
    assert.deepEqual(replies, []);
  });

  publish(2);
  await step("release 2 replaces release 1 on the next check", async () => {
    await t.send({ type: "jf:check" });
    const page = await flexPage(t.ctx);
    assert.equal(await marker(page), "2");
    await page.close();
  });

  publish(3, { tamper: true });
  await step("a download that fails its hash is rejected and release 2 keeps running", async () => {
    const status = await t.send({ type: "jf:check" });
    assert.match(status.lastError, /integrity/);
    assert.equal(status.payloadRef, REF(2));
    const page = await flexPage(t.ctx);
    assert.equal(await marker(page), "2");
    await page.close();
  });

  current = { ...current, ref: REF(1), build: 1, files: { ...Object.fromEntries(PAYLOAD.map((f) => [f, sha(releases.get(REF(1))[f])])) } };
  await step("pointing update.json back at release 1 rolls everyone back", async () => {
    await t.send({ type: "jf:check" });
    const page = await flexPage(t.ctx);
    assert.equal(await marker(page), "1");
    await page.close();
  });

  publish(4);
  current = { ...current, minShellVersion: "9.0.0", shellVersion: "9.0.0" };
  await step("a release that needs a newer shell is held back and the popup says so", async () => {
    const status = await t.send({ type: "jf:check" });
    assert.equal(status.shell.required, true);
    assert.equal(status.payloadRef, REF(1), "payload must not be applied");
    await t.ext.reload();
    await t.ext.locator("#jf-banner:not([hidden])").waitFor({ timeout: 5000 });
    assert.match(await t.ext.locator("#jf-banner-text").innerText(), /9\.0\.0/);
  });

  await step("the pause switch keeps the bundled/current files and skips checks", async () => {
    publish(6);
    await t.sw.evaluate(() => chrome.storage.local.set({ jfSource: { updateUrl: "http://localhost:8124/update.json", rawBase: "http://localhost:8124", repo: "r", paused: true } }));
    const status = await t.send({ type: "jf:check" });
    assert.equal(status.payloadRef, REF(1), "nothing downloaded while paused");
    await t.sw.evaluate(() => chrome.storage.local.set({ jfSource: { updateUrl: "http://localhost:8124/update.json", rawBase: "http://localhost:8124", repo: "r" } }));
  });

  await step("a tab opened before an update is told to refresh instead of failing mysteriously", async () => {
    const page = await flexPage(t.ctx); // loads the current payload (release 1)
    publish(7);
    const status = await t.send({ type: "jf:check" });
    assert.equal(status.payloadRef, REF(7));
    const tabs = await t.sw.evaluate(() => chrome.tabs.query({ url: "*://flexstudent.nu.edu.pk/*" }));
    const stale = await t.send({ type: "jf:relay", tabId: tabs[0].id, msg: { action: "nonsense" } });
    assert.match(stale.message, /Refresh/);
    await page.reload();
    await page.waitForTimeout(1200);
    const [fresh] = await t.sw.evaluate(() => chrome.tabs.query({ url: "*://flexstudent.nu.edu.pk/*" }));
    const ok = await t.send({ type: "jf:relay", tabId: fresh.id, msg: { action: "nonsense" } });
    const diag = await t.sw.evaluate(async () => JSON.stringify({ ports: [...ports.entries()].map(([id, p]) => [id, p.jfRef]), payload: (await loadPayload()).ref }));
    assert.match(ok.message, /Unknown action/, diag);
    await page.close();
  });

  await step("a malformed popup download falls back to the bundled popup instead of going blank", async () => {
    publish(8, { breakPopup: true });
    await t.send({ type: "jf:check" });
    await t.ext.goto(`chrome-extension://${t.id}/popup.html`);
    const frame = t.ext.frameLocator("#ui");
    await frame.locator("body[data-ready='true']").waitFor({ timeout: 5000 });
    assert.equal(await frame.locator("body").getAttribute("data-jf-build"), null, "bundled popup, not the broken download");
  });

  await step("turning the permission off mid-session switches to the fallback without opening the popup", async () => {
    publish(9);
    await t.send({ type: "jf:check" });
    await setUserScripts(t.ctx, t.id, false);
    await t.sw.evaluate(() => syncMode()); // what the alarm and every worker wake do
    const scripts = await t.sw.evaluate(() => chrome.scripting.getRegisteredContentScripts());
    assert.deepEqual(scripts.map((x) => x.id).sort(), ["jf-css", "jf-main"]);
    const stored = await t.sw.evaluate(() => chrome.storage.local.get("jfStatus"));
    assert.equal(stored.jfStatus.mode, "fallback");
    await setUserScripts(t.ctx, t.id, true);
    await t.sw.evaluate(() => syncMode());
    const back = await t.sw.evaluate(() => chrome.storage.local.get("jfStatus"));
    assert.equal(back.jfStatus.mode, "userscripts");
    const left = await t.sw.evaluate(() => chrome.scripting.getRegisteredContentScripts());
    assert.deepEqual(left, [], "no duplicate content scripts once user scripts are back");
  });
  await t.ctx.close();

  console.log("fallback (Allow User Scripts off)");
  publish(5);
  const f = await launch(extDir, { allowUserScripts: false });
  await step("falls back to the bundled content script and tells the user how to enable silent updates", async () => {
    const status = await f.send({ type: "jf:status" });
    assert.equal(status.mode, "fallback");
    const scripts = await f.sw.evaluate(() => chrome.scripting.getRegisteredContentScripts());
    assert.deepEqual(scripts.map((s) => s.id).sort(), ["jf-css", "jf-main"]);
    await f.ext.reload();
    await f.ext.locator("#jf-banner:not([hidden])").waitFor({ timeout: 5000 });
    assert.match(await f.ext.locator("#jf-banner-text").innerText(), /Allow User Scripts/);
  });
  await step("fallback mode shows the bundled popup so it always matches the bundled page script", async () => {
    await f.send({ type: "jf:check" });
    await f.ext.reload();
    const frame = f.ext.frameLocator("#ui");
    await frame.locator("body[data-ready='true']").waitFor({ timeout: 5000 });
    assert.equal(await frame.locator("body").getAttribute("data-jf-build"), null);
  });
  await step("popup relay still works through plain content scripts", async () => {
    const page = await flexPage(f.ctx);
    const tabs = await f.sw.evaluate(() => chrome.tabs.query({ url: "*://flexstudent.nu.edu.pk/*" }));
    const reply = await f.send({ type: "jf:relay", tabId: tabs[0].id, msg: { action: "nonsense" } });
    assert.match(reply.message, /Unknown action/);
    await page.close();
  });
  await f.ctx.close();

  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
