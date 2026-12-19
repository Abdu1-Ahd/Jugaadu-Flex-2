/*
 * Page-enhancer checks in a real browser (Playwright), against the synthetic pages in tests/fixtures/.
 *
 *   npm run test:dom        (needs `npm install` for Playwright, or a global Playwright with NODE_PATH set)
 *
 * Each fixture is served as the matching FlexStudent URL, content.js is injected with a stand-in for
 * chrome.storage, and the test checks that the enhancement appears and survives a second injection.
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const fixture = (name) => fs.readFileSync(path.join(ROOT, "tests", "fixtures", name), "utf8");
const contentJs = fs.readFileSync(path.join(ROOT, "content.js"), "utf8");
const css = ["shared.css", "styles.css"].map((f) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n");
const ORIGIN = "https://flexstudent.nu.edu.pk";

// A minimal chrome.* for the page world: in-memory storage, and a message hook the tests can call.
const CHROME_STUB = `
  window.__store = {};
  window.__listeners = [];
  window.chrome = {
    runtime: { onMessage: { addListener: (fn) => window.__listeners.push(fn) } },
    storage: { local: {
      get: async (keys) => (typeof keys === "string" ? { [keys]: window.__store[keys] } : { ...window.__store }),
      set: async (items) => { Object.assign(window.__store, items); },
      remove: async () => {}
    } }
  };`;

const cases = [
  {
    name: "attendance overview, low attendance flagged",
    route: "/Student/StudentAttendance", file: "attendance.html", selector: "#jugadu-attendance-summary",
    check: async (page) => {
      const rows = await page.$$eval("#jugadu-attendance-summary tbody tr", (trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent.trim())));
      assert.deepEqual(rows, [["Intro to Testing", "5", "0", "100%"], ["Fixtures 101", "5", "3", "60.0%"]]);
      assert.equal(await page.locator("#jugadu-attendance-summary tr.jugadu-row--warn").count(), 1, "only the course under 80% is highlighted");
    }
  },
  {
    name: "grade report legend",
    route: "/Student/GradeReport", file: "gradereport.html", selector: "#jugadu-grade-legend",
    check: async (page) => assert.equal(await page.locator("#jugadu-grade-legend .jf-pill").count(), 5)
  },
  {
    name: "challan: unpaid alert",
    route: "/Student/Challan", file: "challan.html", selector: "#jugadu-challan-alert",
    check: async (page) => {
      const text = await page.locator("#jugadu-challan-alert").textContent();
      assert.match(text, /Unpaid Challan \(1\).*150,000.*15-Jan-2025/);
    }
  },
  {
    name: "course registration filter",
    route: "/Student/CourseRegistration", file: "registration.html", selector: "#jugadu-reg-filter",
    check: async (page) => {
      await page.fill("#jugadu-reg-filter", "fixtures");
      await page.waitForFunction(() => document.querySelector(".jugadu-filter-count").textContent === "1 / 3");
      assert.equal(await page.locator("tbody tr:visible").count(), 1);
      await page.press("#jugadu-reg-filter", "Escape");
      await page.waitForFunction(() => document.querySelector(".jugadu-filter-count").textContent === "3 / 3");
    }
  },
  {
    name: "consolidated fee report totals",
    route: "/ConsolidatedFeeReport/ConsolidatedStdFeeReport", file: "feereport.html", selector: "#jugadu-fee-totals",
    check: async (page) => {
      const text = await page.locator("#jugadu-fee-totals").textContent();
      assert.match(text, /Total Due:\s*Rs\. 250,000/);
      assert.match(text, /Paid:\s*Rs\. 150,000/);
      assert.match(text, /Balance: Rs\. 100,000/);
    }
  }
];

(async () => {
  const browser = await chromium.launch();
  let failed = 0;
  for (const c of cases) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: fixture(c.file) }));
    await page.addInitScript(CHROME_STUB);
    try {
      await page.goto(`${ORIGIN}${c.route}`);
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: contentJs });
      await page.waitForSelector(c.selector, { state: "attached", timeout: 5000 });
      await c.check(page);

      // Injecting the same script a second time (user script + popup fallback) must change nothing.
      const before = await page.locator(c.selector).count();
      await page.addScriptTag({ content: contentJs });
      await page.waitForTimeout(150);
      assert.equal(await page.locator(c.selector).count(), before, "second injection must not duplicate the enhancement");
      assert.deepEqual(errors, [], "no uncaught page errors");
      console.log(`ok   ${c.name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL ${c.name}\n     ${String(err.message).split("\n").join("\n     ")}`);
    }
    await context.close();
  }
  await browser.close();
  if (failed) process.exit(1);
  console.log(`${cases.length} page checks passed.`);
})();
