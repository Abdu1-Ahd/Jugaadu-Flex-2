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
  window.__changed = [];
  const emit = (changes) => window.__changed.forEach((fn) => fn(changes, "local"));
  window.chrome = {
    runtime: { onMessage: { addListener: (fn) => window.__listeners.push(fn) } },
    storage: {
      local: {
        get: async (keys) => (typeof keys === "string" ? { [keys]: window.__store[keys] } : { ...window.__store }),
        set: async (items) => {
          Object.assign(window.__store, items);
          emit(Object.fromEntries(Object.entries(items).map(([k, v]) => [k, { newValue: v }])));
        },
        remove: async (key) => { delete window.__store[key]; emit({ [key]: {} }); }
      },
      onChanged: { addListener: (fn) => window.__changed.push(fn) }
    }
  };
  // Sends a popup message to the page script and resolves with its reply.
  window.__send = (msg) => new Promise((resolve) => window.__listeners[0](msg, {}, resolve));`;

const texts = (page, selector) => page.$$eval(selector, (nodes) => nodes.map((n) => n.textContent.trim()));
const stored = (page, key) => page.evaluate((k) => window.__store[k], key);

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
  },
  {
    name: "marks: card totals, best-of, grand total and the incomplete marker",
    route: "/Student/StudentMarks", file: "marks.html", selector: "#jugadu-marks-summary",
    check: async (page) => {
      const overview = () => texts(page, "#jugadu-marks-summary tbody td");
      const expected = [
        "Intro to Testing", "28.50", "20.00", "35.00", "2.50", "35.00",
        "Fixtures 101", "8.00", "3.00*", "4.50*", "0.50*", "10.00"
      ];
      assert.deepEqual(await overview(), expected);
      assert.deepEqual(await texts(page, "#c1 .jugadu-bestof"), ["(Best 3 of 4)"]);
      assert.deepEqual(await texts(page, "#c1-Grand_Total_Marks td"), ["35.00", "28.50", "20.00", "2.50", "35.00", "-"]);
      assert.equal((await page.evaluate(() => window.__send({ action: "runMarks" }))).ok, true);
      assert.deepEqual(await overview(), expected, "running again must not add the grand total to itself");
      assert.equal(await page.locator(".jugadu-bestof").count(), 1);
    }
  },
  {
    name: "transcript: what-if GPA, reset, CSV export and course cache",
    route: "/Student/Transcript", file: "transcript.html", selector: "#jugadu-transcript-col-btn",
    check: async (page) => {
      const summary = () => page.$$eval(".col-md-6:last-child > span", (s) => s.map((n) => n.textContent));
      const before = ["Cr. Att:9", "Cr. Ernd:9", "CGPA: 3.33", "SGPA: 3.00"];
      assert.deepEqual(await summary(), before);
      assert.deepEqual(await stored(page, "transcriptCache"), {
        completedCodes: ["CS1000", "MT1000", "CS2000"], inProgressCodes: ["CS3000"]
      });
      await page.selectOption(".col-md-6:last-child tbody tr:nth-child(2) select", "4");
      assert.deepEqual(await summary(), ["Cr. Att:12", "Cr. Ernd:12", "CGPA: 3.50", "SGPA: 3.50"]);
      const [download] = await Promise.all([page.waitForEvent("download"), page.click("text=Export CSV")]);
      assert.equal(download.suggestedFilename(), "FlexStudent_Transcript.csv");
      assert.match(fs.readFileSync(await download.path(), "utf8"), /Sem 2,"CS3000","Mocking",3,4/);
      await page.click("#jugadu-transcript-reset-btn");
      assert.deepEqual(await summary(), before);
    }
  },
  {
    name: "study plan: semester fees, badges and degree projection",
    route: "/Student/TentativeStudyPlan", file: "studyplan.html", selector: "#jugadu-fee-summary",
    store: { feeCache: { feePerCredit: 10000 }, transcriptCache: { completedCodes: ["CS1000"], inProgressCodes: ["CS2000"] } },
    check: async (page) => {
      assert.deepEqual(await texts(page, "tfoot.jugadu-fee-foot td"), ["Rs. 90,000", "Rs. 2,500", "Rs. 92,500"]);
      assert.deepEqual(await texts(page, ".jugadu-badge"), ["Done", "Active"]);
      assert.deepEqual(await texts(page, "#jugadu-fee-summary tbody td"), ["3", "Rs. 10,000", "Rs. 30,000"]);
    }
  },
  {
    name: "feedback form: Quick Fill answers every question and never submits",
    route: "/Student/FeedBackQuestions", file: "feedbackform.html", selector: "#jugadu-feedback-bar",
    check: async (page, { requests }) => {
      await page.click('#jugadu-feedback-bar button[data-opt="Agree"]');
      assert.equal(await page.locator('input[value="1"]:checked').count(), 2);
      assert.equal(await stored(page, "feedbackOption"), "Agree");
      await page.click("#jugadu-feedback-bar button[data-stop]");
      await page.waitForFunction(() => !("feedbackOption" in window.__store));
      assert.equal(requests.filter((r) => r.method === "POST").length, 0);
    }
  },
  {
    name: "bulk feedback: only completely filled forms are submitted",
    route: "/Student/CourseFeedback", file: "feedbacklist.html", selector: 'button[name="GiveFeedback"]',
    serve: (request, submitted) => {
      const url = new URL(request.url());
      const body = request.postData() || "";
      if (url.pathname === "/Student/SubmitFeedback") {
        submitted.push(body);
        return "<html><body>ok</body></html>";
      }
      if (url.pathname === "/Student/FeedBackQuestions") {
        return fixture(body.includes("GiveFeedback=1") ? "feedbackform.html" : "feedbackform-incomplete.html");
      }
      // Once course 1 is in, the list shows it as submitted and keeps only course 2 pending.
      return submitted.length
        ? fixture("feedbacklist.html").replace('<button name="GiveFeedback" value="1">Give Feedback</button>', "Feedback Submitted")
        : fixture("feedbacklist.html");
    },
    check: async (page, { submitted }) => {
      const result = await page.evaluate(() => window.__send({ action: "runFeedback", option: "Agree" }));
      assert.equal(result.ok, false);
      assert.match(result.message, /Submitted 1\/2/);
      assert.equal(submitted.length, 1, "the form with an unanswered question is never sent");
      assert.match(submitted[0], /q1=1&q2=1/);
    },
    reinject: false // a successful run reloads the page
  },
  {
    name: "admit card: a PDF is saved under the roll number",
    route: "/Student/PrintAdmitCard", file: "admitcard.html", selector: "#jugadu-admit-actions",
    serve: (request) => (request.url().endsWith("/Student/_AdmitCardByRollNoP")
      ? { contentType: "application/pdf", body: "%PDF-1.4 synthetic" }
      : undefined),
    check: async (page) => {
      const [download] = await Promise.all([page.waitForEvent("download"), page.click("text=Download PDF")]);
      assert.equal(download.suggestedFilename(), "00F-0000_AdmitCard.pdf");
    }
  },
  {
    name: "admit card: a reply that is not a PDF shows a message instead of saving it",
    route: "/Student/PrintAdmitCard", file: "admitcard.html", selector: "#jugadu-admit-actions",
    check: async (page) => {
      const [dialog] = await Promise.all([
        page.waitForEvent("dialog"),
        page.click("text=Download PDF", { noWaitAfter: true })
      ]);
      assert.match(dialog.message(), /No admit card available/);
      await dialog.dismiss();
    }
  }
];

(async () => {
  const browser = await chromium.launch();
  let failed = 0;
  for (const c of cases) {
    const context = await browser.newContext({ locale: "en-US" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const requests = [];
    const submitted = [];
    // A case can answer a request itself; anything it leaves alone gets the case's fixture page.
    await page.route(`${ORIGIN}/**`, (route) => {
      const request = route.request();
      requests.push({ method: request.method(), url: request.url() });
      const reply = c.serve?.(request, submitted) ?? fixture(c.file);
      return route.fulfill(typeof reply === "string" ? { contentType: "text/html", body: reply } : reply);
    });
    await page.addInitScript(`${CHROME_STUB}\nObject.assign(window.__store, ${JSON.stringify(c.store || {})});`);
    try {
      await page.goto(`${ORIGIN}${c.route}`);
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: contentJs });
      await page.waitForSelector(c.selector, { state: "attached", timeout: 5000 });
      await c.check(page, { requests, submitted });

      // Injecting the same script a second time (user script + popup fallback) must change nothing.
      if (c.reinject !== false) {
        const before = await page.locator(c.selector).count();
        await page.addScriptTag({ content: contentJs });
        await page.waitForTimeout(150);
        assert.equal(await page.locator(c.selector).count(), before, "second injection must not duplicate the enhancement");
      }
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
