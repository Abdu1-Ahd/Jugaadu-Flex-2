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
  const lag = () => new Promise((resolve) => setTimeout(resolve, window.__lag || 0)); // a case can slow storage down
  const emit = (changes) => window.__changed.forEach((fn) => fn(changes, "local"));
  window.chrome = {
    runtime: { onMessage: { addListener: (fn) => window.__listeners.push(fn) } },
    storage: {
      local: {
        get: async (keys) => {
          if (window.__lag) await lag();
          return JSON.parse(JSON.stringify(typeof keys === "string" ? { [keys]: window.__store[keys] } : { ...window.__store }));
        },
        set: async (items) => {
          if (window.__lag) await lag(); // only slowed cases wait: the others write at once, as before
          Object.assign(window.__store, JSON.parse(JSON.stringify(items)));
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
// The roll number is only on Home ("/"); every other request gets the case's fixture.
const home = (roll) => (request) => (new URL(request.url()).pathname === "/" ? `<p>${roll ? `Roll No: ${roll}` : "Home"}</p>` : undefined);
const FINAL_BOX = "#c1-Final_Exam input[name=obtained]";
let signedIn = "00F-0000";
const mine = { "20263:c1": { obtained: "40", total: "80" } };
const typeFinal = async (page, obtained, total) => {
  for (const [name, value] of [["obtained", obtained], ["total", total]]) {
    const box = page.locator(`#c1-Final_Exam input[name=${name}]`);
    await box.fill(value);
    await box.blur();
  }
};
const firstCourse = async (page) => (await texts(page, "#jugadu-marks-summary tbody td")).slice(0, 4);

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
    name: "marks: card totals, grand total, final exam card and overview",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX, serve: home("00F-0000"),
    check: async (page) => {
      const overview = () => texts(page, "#jugadu-marks-summary tbody td");
      const head = () => texts(page, "#jugadu-marks-summary thead th");
      const grand = (c) => texts(page, `#${c}-Grand_Total_Marks tbody td`);
      const finalRows = (c) => page.$$eval(`#${c}-Final_Exam tbody tr`, (trs) => trs.map((tr) => [...tr.cells].map((td) => {
        const input = td.querySelector("input");
        return input ? `[${input.value}]` : td.textContent.trim();
      })));
      const rerun = async () => assert.equal((await page.evaluate(() => window.__send({ action: "runMarks" }))).ok, true);
      // Leaving the box (Tab, Enter, a click elsewhere) is what recalculates.
      const type = async (name, value) => {
        const box = page.locator(`#c1-Final_Exam input[name=${name}]`);
        await box.fill(value);
        await box.blur();
      };
      const blank = (weight) => [["1", "", "[]", "[]", "", "", "", ""], ["Total", weight, "", "", "", "", "", ""]];

      const before = [
        "Intro to Testing", "28.50", "20.00", "35.00",
        "Fixtures 101", "14.25", "17.99*", "25.00",
        "Published Final", "22.00", "35.00", "60.00"
      ];
      const columns = ["Course", "Obtained Marks", "Class Average", "Total Marks"];
      assert.deepEqual(await head(), columns);
      assert.deepEqual(await overview(), before);
      assert.deepEqual(await texts(page, "#c1 .jugadu-bestof"), ["(Best 3 of 4)"]);
      assert.deepEqual(await grand("c1"), ["35.00", "28.50", "20.00", "2.50", "35.00", "-"]);
      assert.deepEqual(await grand("c3"), ["60.00", "22.00", "35.00", "11.00", "54.00", "-"], "a published final counts");
      assert.deepEqual(await texts(page, "#c2-Sessional_II .totalColweightage"), ["15"], "Flex's cut-down 14 is corrected");

      // No card: one is made, styled like its neighbours, just above the grand total.
      assert.deepEqual(await texts(page, "#accordion-c1 > .card:nth-last-child(2) button"), ["Final Exam"]);
      assert.deepEqual(await texts(page, "#c1-Final_Exam th"), ["Question #", "Weightage", "Obtained Marks", "Total Marks", "Average", "Standard Deviation", "Minimum", "Maximum"]);
      assert.equal(await page.getAttribute("#c1-Final_Exam table", "class"), await page.getAttribute("#c1-Sessional_I table", "class"));
      assert.equal(await page.getAttribute("#accordion-c1 > .card:nth-last-child(2) button", "data-target"), "#c1-Final_Exam");
      assert.deepEqual(await finalRows("c1"), blank("65"));
      // Flex's own empty card is filled in, not duplicated.
      assert.equal(await page.locator("#c2-Final_Exam").count(), 1);
      assert.deepEqual(await finalRows("c2"), blank("75"));
      assert.equal(await page.locator("#c3-Final_Exam input").count(), 0);

      await type("obtained", "40");
      assert.deepEqual(await overview(), before, "one box alone is not counted");
      await type("total", "80");
      const counted = ["Intro to Testing", "61.00", "20.00", "100.00", ...before.slice(4)];
      assert.deepEqual(await overview(), counted);
      assert.deepEqual(await grand("c1"), ["100.00", "61.00", "20.00", "2.50", "35.00", "-"]);
      assert.deepEqual(await finalRows("c1"), [["1", "", "[40]", "[80]", "", "", "", ""], ["Total", "65", "32.50", "", "", "", "", ""]]);
      assert.deepEqual(await head(), ["Course", "Obtained Marks", "Class Averagebefore final", "Total Marks"]);
      assert.deepEqual(await stored(page, "finalMarks"), { "00F-0000": mine });
      assert.equal(await page.locator(".jugadu-not-saved").count(), 0);

      await page.click("#accordion-c1 >> text=Grand Total Marks");
      assert.deepEqual(await grand("c1"), ["100.00", "61.00", "20.00", "2.50", "35.00", "-"], "Flex's own script must not undo the totals");

      await rerun();
      assert.deepEqual(await overview(), counted, "running again changes nothing");
      assert.equal(await page.locator("#c1-Final_Exam").count(), 1);
      assert.equal(await page.locator(".jugadu-bestof").count(), 1);

      await type("obtained", "90");
      assert.deepEqual(await overview(), before, "more than the total is not counted");
      assert.equal(await page.getAttribute("#c1-Final_Exam input[name=obtained]", "aria-invalid"), "true");
      assert.deepEqual(await head(), columns, "no tag without a counted final");
      await type("obtained", "0");
      assert.deepEqual(await overview(), ["Intro to Testing", "28.50", "20.00", "100.00", ...before.slice(4)], "zero is a mark");
    }
  },
  {
    name: "marks: typed final marks come back after a reload",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX, serve: home("00F-0000"),
    store: { finalMarks: { "00F-0000": mine } },
    check: async (page) => {
      assert.equal(await page.inputValue(FINAL_BOX), "40");
      assert.deepEqual(await firstCourse(page), ["Intro to Testing", "61.00", "20.00", "100.00"]);
    }
  },
  {
    name: "marks: a second student sees none of the first one's finals",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX, serve: home("00F-0001"),
    store: { finalMarks: { "00F-0000": mine }, rollNo: "00F-0000" }, // rollNo: what the old build left behind
    check: async (page) => {
      assert.equal(await page.inputValue(FINAL_BOX), "");
      await typeFinal(page, "20", "80");
      assert.deepEqual(await stored(page, "finalMarks"), {
        "00F-0000": mine,
        "00F-0001": { "20263:c1": { obtained: "20", total: "80" } }
      });
    }
  },
  {
    name: "marks: a final's total is shared by every account, the obtained marks are not",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX, serve: home("00F-0001"),
    store: { finalMarks: { "00F-0000": mine }, finalTotals: { "20263:c1": "80" } },
    check: async (page) => {
      assert.equal(await page.inputValue(FINAL_BOX), "", "the other account's obtained marks stay private");
      assert.equal(await page.inputValue("#c1-Final_Exam input[name=total]"), "80", "but the total is already there");
      await typeFinal(page, "20", "90");
      assert.deepEqual(await stored(page, "finalTotals"), { "20263:c1": "90" }, "a corrected total reaches everyone");
      assert.deepEqual(await stored(page, "finalMarks"), {
        "00F-0000": mine,
        "00F-0001": { "20263:c1": { obtained: "20", total: "90" } }
      });
    }
  },
  {
    name: "marks: the total is shared even while the student is unknown, and a cleared total stays cleared",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX, serve: home(null),
    store: { finalTotals: { "20263:c1": "80" } },
    check: async (page) => {
      assert.equal(await page.inputValue("#c1-Final_Exam input[name=total]"), "80");
      await page.locator("#c1-Final_Exam input[name=total]").fill("");
      await page.locator("#c1-Final_Exam input[name=total]").blur();
      assert.equal(await page.inputValue("#c1-Final_Exam input[name=total]"), "");
      assert.deepEqual(await stored(page, "finalTotals"), { "20263:c1": "80" }, "clearing does not erase what others rely on");
    }
  },
  {
    name: "marks: overview names open their tab, and obtained marks with a typed final are highlighted",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX, serve: home("00F-0000"),
    store: { finalMarks: { "00F-0000": mine } },
    check: async (page) => {
      assert.deepEqual(await texts(page, "#jugadu-marks-summary .jugadu-counts-final"), ["61.00"], "only the course with a typed final");
      assert.deepEqual(await texts(page, "#c1-Grand_Total_Marks .jugadu-counts-final"), ["61.00"]);
      assert.equal(await page.locator("#c3-Grand_Total_Marks .jugadu-counts-final").count(), 0);
      await page.click("#jugadu-marks-summary >> text=Fixtures 101");
      assert.equal(await page.evaluate(() => window.__tab), "c2", "clicking a course name clicks its tab");
      await typeFinal(page, "90", "80"); // more than the total: no longer counted
      assert.equal(await page.locator("#jugadu-marks-summary .jugadu-counts-final").count(), 0);
    }
  },
  {
    name: "marks: finals saved with no owner are not shown",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX, serve: home("00F-0000"),
    store: { finalMarks: mine },
    check: async (page) => assert.equal(await page.inputValue(FINAL_BOX), "")
  },
  {
    name: "marks: unknown student: nothing shown or written, the card says so",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX, serve: home(null),
    store: { finalMarks: { "00F-0000": mine } },
    check: async (page) => {
      assert.equal(await page.inputValue(FINAL_BOX), "");
      await typeFinal(page, "40", "80");
      assert.deepEqual(await firstCourse(page), ["Intro to Testing", "61.00", "20.00", "100.00"]);
      assert.deepEqual(await stored(page, "finalMarks"), { "00F-0000": mine });
      assert.equal(await page.locator("#accordion-c1 .jugadu-not-saved").count(), 1);
    }
  },
  {
    name: "marks: a final still being typed is saved without leaving the box",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX, serve: home("00F-0000"),
    check: async (page) => {
      await page.locator("#c1-Final_Exam input[name=obtained]").fill("40");
      await page.locator("#c1-Final_Exam input[name=total]").fill("80"); // never blurred, no change event
      await page.waitForTimeout(800);
      assert.deepEqual(await stored(page, "finalMarks"), { "00F-0000": mine });
    }
  },
  {
    name: "marks: quick edits in two courses are both kept when storage is slow",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX, serve: home("00F-0000"), lag: 60,
    check: async (page) => {
      for (const [course, name, value] of [["c1", "obtained", "40"], ["c1", "total", "80"], ["c2", "obtained", "30"], ["c2", "total", "60"]]) {
        const box = page.locator(`#${course}-Final_Exam input[name=${name}]`);
        await box.fill(value);
        await box.blur();
      }
      await page.waitForTimeout(1000);
      assert.deepEqual(await stored(page, "finalMarks"), {
        "00F-0000": { ...mine, "20263:c2": { obtained: "30", total: "60" } }
      });
    }
  },
  {
    name: "marks: a roll number that failed once is asked for again, and what was typed is kept",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX,
    serve: (() => {
      let asked = 0;
      return (request) => {
        if (new URL(request.url()).pathname !== "/") return undefined;
        return asked++ ? home("00F-0000")(request) : { status: 500, contentType: "text/html", body: "error" };
      };
    })(),
    check: async (page) => {
      assert.equal(await page.locator("#accordion-c1 .jugadu-not-saved").count(), 1);
      await typeFinal(page, "40", "80");
      assert.equal(await stored(page, "finalMarks"), undefined, "nothing is written while the student is unknown");
      await page.evaluate(() => window.__send({ action: "runMarks" })); // the popup asks again
      await page.waitForTimeout(300);
      assert.deepEqual(await stored(page, "finalMarks"), { "00F-0000": mine });
      assert.equal(await page.locator("#accordion-c1 .jugadu-not-saved").count(), 0, "the note goes once it is saved");
      assert.equal(await page.inputValue(FINAL_BOX), "40");
    }
  },
  {
    name: "marks: a Home link that is only # falls back to the site root",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX,
    serve: (request) => (new URL(request.url()).pathname === "/"
      ? home("00F-0000")(request)
      : fixture("marks.html").replace('<div class="m-content">', '<a href="#">Home</a><div class="m-content">')),
    check: async (page) => {
      assert.equal(await page.locator("#accordion-c1 .jugadu-not-saved").count(), 0);
      await typeFinal(page, "40", "80");
      assert.deepEqual(await stored(page, "finalMarks"), { "00F-0000": mine });
    }
  },
  {
    name: "marks: signing in as someone else elsewhere does not move an open page",
    route: "/Student/StudentMarks", file: "marks.html", selector: FINAL_BOX,
    // Home answers with the first student once, then with the second.
    serve: (() => {
      let asked = 0;
      return (request) => (new URL(request.url()).pathname === "/" ? home(asked++ ? "00F-0001" : "00F-0000")(request) : undefined);
    })(),
    check: async (page) => {
      assert.equal((await page.evaluate(() => window.__send({ action: "runMarks" }))).ok, true);
      await typeFinal(page, "40", "80");
      assert.deepEqual(await stored(page, "finalMarks"), { "00F-0000": mine });
    }
  },
  {
    name: "marks: with auto-run off, the student is still fixed when the page loads",
    route: "/Student/StudentMarks", file: "marks.html", selector: "div.tab-pane",
    store: { autoEnhance: false, finalMarks: { "00F-0000": mine } },
    serve: (request) => (new URL(request.url()).pathname === "/" ? home(signedIn)(request) : undefined),
    check: async (page) => {
      await page.waitForTimeout(200);
      signedIn = "00F-0001"; // someone else signs in from another tab
      await page.evaluate(() => window.__send({ action: "runMarks" }));
      assert.equal(await page.inputValue(FINAL_BOX), "40");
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
    await page.addInitScript(`window.__lag = ${c.lag || 0};\n${CHROME_STUB}\nObject.assign(window.__store, ${JSON.stringify(c.store || {})});`);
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
