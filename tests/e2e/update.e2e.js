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
function publish(n, { tamper = false, marker = n } = {}) {
  const files = Object.fromEntries(PAYLOAD.map((f) => [f, read(f)]));
  // Test hooks: mark the build, and prove the shim's storage bridge works from remote code.
  files["content.js"] += `\n;document.documentElement.dataset.jfBuild = "${marker}";` +
    `\nchrome.storage.local.set({ e2eKey: "build-${marker}" });` +
    `\nchrome.storage.local.get(null).then((all) => { document.documentElement.dataset.jfKeys = Object.keys(all).join(","); });`;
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
    const settings = await ctx.newPage();
    await settings.goto("chrome://extensions");
    await settings.evaluate((extId) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: extId, userScriptsAccess: true }), id);
    await settings.close();
  }
  await sw.evaluate(() => chrome.storage.local.set({
    jfSource: { updateUrl: "http://localhost:8124/update.json", rawBase: "http://localhost:8124", repo: "r" }
  }));
  const ext = await ctx.newPage();
  await ext.goto(`chrome-extension://${id}/popup.html`);
  const send = (msg) => ext.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  return { ctx, sw, id, ext, send };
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
    console.log(`  FAIL ${name}\n       ${String(err.message).split("\n")[0]}`);
  }
}

(async () => {
  await new Promise((r) => server.listen(PORT, r));
  const extDir = stageExtension();

  console.log("silent updates (Allow User Scripts on)");
  const t = await launch(extDir, { allowUserScripts: true });
  await step("registers user scripts instead of the fallback", async () => {
    await t.send({ type: "jf:check" }); // no release yet -> 404, must not break anything
    const status = await t.send({ type: "jf:status" });
    assert.equal(status.mode, "userscripts");
    assert.equal(status.userScriptsAvailable, true);
  });

  publish(1);
  await step("downloads and applies release 1 without reloading the extension", async () => {
    const status = await t.send({ type: "jf:check" });
    assert.equal(status.lastError, "");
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
