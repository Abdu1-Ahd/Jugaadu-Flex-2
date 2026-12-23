const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseFloatOrZero,
  extractCourseId,
  extractCourseName,
  gradeTextToPoints,
  sortBestOffItems,
  computeMarksTotals,
  computeAttendanceStats,
  computeGpa,
  matchRoute,
  runMarks
} = require("../content.js");

const { parseFeeFromHtml } = require("../popup.js");

// Minimal DOMParser stub for Node tests (parses <tr> and <td>/<th> cells)
global.DOMParser = class {
  parseFromString(html) {
    const trMatches = [...String(html).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
    const rows = trMatches.map((m) => {
      const cells = [...m[1].matchAll(/<(?:td|th)[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)].map((c) => ({
        textContent: c[1].replace(/<[^>]+>/g, "")
      }));
      return {
        textContent: m[1].replace(/<[^>]+>/g, ""),
        querySelectorAll: () => cells
      };
    });
    return {
      querySelectorAll: (sel) => (sel === "tr" ? rows : [])
    };
  }
};

test("parseFloatOrZero handles numbers, commas, and invalid strings", () => {
  assert.equal(parseFloatOrZero("12.5"), 12.5);
  assert.equal(parseFloatOrZero("1,200.50"), 1200.5);
  assert.equal(parseFloatOrZero("-"), 0);
  assert.equal(parseFloatOrZero(""), 0);
});

test("extractCourseId parses quoted and unquoted 3, 4, and 5 digit IDs safely", () => {
  assert.equal(extractCourseId("ftn_calculateMarks('1471')"), 1471);
  assert.equal(extractCourseId("ftn_calculateMarks('1469');"), 1469);
  assert.equal(extractCourseId("ftn_calculateMarks(123, 1)"), 123);
  assert.equal(extractCourseId("ftn_calculateMarks(98765)"), 98765);
  assert.equal(extractCourseId("otherFn()"), null);
});

test("extractCourseName extracts course name only, preserving internal hyphens and guarding non-course headings", () => {
  assert.equal(
    extractCourseName("CS2009-Design and Analysis of Algorithms (BCS-5F)"),
    "Design and Analysis of Algorithms"
  );
  assert.equal(
    extractCourseName("CL3001-Computer Networks - Lab (BCS-5F)"),
    "Computer Networks - Lab"
  );
  assert.equal(extractCourseName("  CS3001-Computer Networks  "), "Computer Networks");
  assert.equal(extractCourseName("88.00%"), "");
  assert.equal(extractCourseName(""), "");
  assert.equal(extractCourseName(null), "");
});

test("sortBestOffItems sorts by percentage rather than raw obtained marks", () => {
  const items = [
    { name: "Q1", obtained: 8, total: 10 },   // 80%
    { name: "Q2", obtained: 10, total: 20 }   // 50%
  ];
  const top1 = sortBestOffItems(items, 1);
  assert.equal(top1.length, 1);
  assert.equal(top1[0].name, "Q1");
});

// Fake Marks page: one course, one section (best 3 of 4 quizzes, 5% each, out of 10).
function fakeMarksPage(marks, averages) {
  const txt = (v) => (v === undefined ? null : { textContent: String(v) });
  const cells = (m) => ({ querySelector: (s) => txt(m[s]), closest: () => null });
  const rows = marks.map((m, i) =>
    cells({ ".weightage": 5, ".ObtMarks": m, ".GrandTotal": 10, ".AverageMarks": averages[i], ".MinMarks": 0, ".MaxMarks": 10 })
  );
  const total = cells({ ".totalColweightage": 15, ".totalColObtMarks": 7 });
  total.closest = (s) => (s === "div[id]" ? { querySelectorAll: () => rows } : null);
  const node = () => ({ kids: [], className: "", appendChild(k) { this.kids.push(k); }, append() {}, prepend() {}, setAttribute() {} });
  const page = { grand: null };
  const box = { querySelector: () => ({ replaceChildren: (tr) => (page.grand = tr) }), classList: { add() {} } };
  // Like the real DOM, the injected grand row also matches .totalColumn_1 on the next run.
  const injected = () => ({
    querySelector: (s) => page.grand.kids.find((k) => k.className.split(" ").includes(s.slice(1))) || null,
    closest: (s) => (s === "div[id]" ? { querySelectorAll: () => [] } : box)
  });
  const course = {
    id: "c1",
    closest: () => null,
    querySelector: (s) => (s.startsWith("button") ? { getAttribute: () => "ftn_calculateMarks(1)" } : s.includes("Grand_Total") ? box : null),
    querySelectorAll: () => (page.grand ? [total, injected()] : [total])
  };
  global.CSS = { escape: (s) => s };
  global.window = { location: { pathname: "/Student/StudentMarks" } };
  global.document = { createElement: node, querySelectorAll: () => [course], querySelector: () => null, getElementById: () => null };
  page.run = () => {
    runMarks();
    const [, obtained, average] = page.grand.kids.map((k) => k.textContent);
    return { obtained, average };
  };
  return page;
}

test.afterEach(() => {
  delete global.window;
  delete global.document;
  delete global.CSS;
});

test("runMarks gives the same totals when run again", () => {
  const page = fakeMarksPage([9, 9, 9, 1], [8, 7, 5, 3]);
  const first = page.run();
  assert.deepEqual(page.run(), first);
  assert.equal(page.run().obtained, "7.00");
});

test("class average does not depend on the student's own marks", () => {
  for (const marks of [[9, 9, 9, 1], [1, 9, 9, 9], [9, 9, "-", "-"]]) {
    assert.equal(fakeMarksPage(marks, [8, 7, 5, 3]).run().average, "10.00");
  }
});

test("a blank class average does not take a best-of slot, and a shortfall is flagged", () => {
  assert.equal(fakeMarksPage([9, 9, 9, 9], ["", 7, 5, 3]).run().average, "7.50");
  assert.equal(fakeMarksPage([9, 9, 9, "-"], ["", "-", 5, 3]).run().average, "4.00*");
});

test("computeMarksTotals guards total === 0 against NaN and tracks graded weightage", () => {
  const res = computeMarksTotals([
    {
      localWeightage: 10,
      localObtained: 8,
      bestOffRows: [
        { weightage: 5, obtained: 4, total: 0, average: 3, minimum: 1, maximum: 5, isGraded: true },
        { weightage: 5, obtained: 0, total: 10, average: 6, minimum: 2, maximum: 9, isGraded: false }
      ]
    }
  ]);
  assert.equal(Number.isNaN(res.globalAverage), false);
  assert.equal(res.globalGradedWeightage, 5);
  assert.equal(res.globalWeightage, 10);
});

test("computeAttendanceStats converts 2 Late (L) = 1 Absent, skips Holidays, and tracks hours", () => {
  const rows = [
    { duration: 1.5, presence: "P" },
    { duration: 1.5, presence: "A" },
    { duration: 1.5, presence: "L" },
    { duration: 1.5, presence: "L" },
    { duration: 1.5, presence: "L" },
    { duration: 1.5, presence: "H" },
    { duration: 1.5, presence: "" },
    { duration: 1.5, presence: "-" }
  ];
  const stats = computeAttendanceStats(rows);
  assert.equal(stats.totalClasses, 5);
  assert.equal(stats.absentCount, 1);
  assert.equal(stats.lateCount, 3);
  assert.equal(stats.effectiveAbsents, 2); // 1 A + floor(3/2)
  assert.equal(stats.totalHours, 7.5);
  assert.equal(stats.effectiveAbsentHours, 3.75); // 1.5 + 0.5 * 4.5
});

test("computeGpa handles retakes, S/U/I, and single-semester transcripts", () => {
  const semesters = [
    [
      { name: "CS101", creditHours: 3, gradeValue: gradeTextToPoints("F"), isCurrent: false },
      { name: "SS101", creditHours: 2, gradeValue: gradeTextToPoints("S"), isCurrent: false }
    ],
    [
      { name: "CS101", creditHours: 3, gradeValue: gradeTextToPoints("A"), isCurrent: true },
      { name: "CS102", creditHours: 3, gradeValue: gradeTextToPoints("I"), isCurrent: true }
    ]
  ];
  const res = computeGpa(semesters);
  assert.equal(res.sgpa, 4);
  assert.equal(res.cgpa, 4);
  assert.equal(res.crAtt, 5); // CS101 (3) + SS101 (2); CS102 is I (-1)
  assert.equal(res.crErnd, 5);

  const sameNameDifferentCode = computeGpa([
    [
      { code: "CS401", name: "Special Topics", creditHours: 3, gradeValue: gradeTextToPoints("a+"), isCurrent: false },
      { code: "CS402", name: "Special Topics", creditHours: 3, gradeValue: gradeTextToPoints("B"), isCurrent: true }
    ]
  ]);
  assert.equal(sameNameDifferentCode.crAtt, 6);
  assert.equal(sameNameDifferentCode.cgpa, 3.5);
});

test("parseFeeFromHtml extracts valid fee from real nu.edu.pk rows and ignores admission fee", () => {
  const realNuHtml = `
    <table>
      <tr><td>Program</td><td>Fee</td></tr>
      <tr><td>BS Admission Fee</td><td>Rs. 30,000</td></tr>
      <tr><td>BBA / BS</td><td>Rs. 12,000</td></tr>
      <tr><td>MBA / MS</td><td>Rs. 12,500</td></tr>
    </table>
  `;
  assert.equal(parseFeeFromHtml(realNuHtml, "BS"), 12000);
  assert.equal(parseFeeFromHtml(realNuHtml, "MS"), 12500);

  const badHtml = `<table><tr><td>Tuition Fee</td><td>Rs. 99</td></tr></table>`;
  assert.equal(parseFeeFromHtml(badHtml, "BS"), null);

  const yearHtml = `<table><tr><td>BS (2026)</td><td>Rs. 12,000</td></tr></table>`;
  assert.equal(parseFeeFromHtml(yearHtml, "BS"), 12000);

  const genericFirstHtml = `
    <table>
      <tr><td>Tuition Fee per Credit Hour</td><td>Rs. 15,000</td></tr>
      <tr><td>BBA / BS</td><td>Rs. 12,000</td></tr>
    </table>
  `;
  assert.equal(parseFeeFromHtml(genericFirstHtml, "BS"), 12000);
});

test("gradeTextToPoints supports FA and rejects Object.prototype keys", () => {
  assert.equal(gradeTextToPoints("FA"), 0);
  assert.equal(gradeTextToPoints("toString"), -1);
  assert.equal(gradeTextToPoints("constructor"), -1);
});

test("sortBestOffItems prioritizes graded items", () => {
  const items = [
    { name: "Q1", obtained: 0, total: 10, isGraded: false },
    { name: "Q2", obtained: 0, total: 10, isGraded: true }
  ];
  const top1 = sortBestOffItems(items, 1);
  assert.equal(top1[0].name, "Q2");
});

test("matchRoute handles /Index, subpaths, and blocks login routes", () => {
  assert.equal(typeof matchRoute("/Student/StudentMarks/Index"), "function");
  assert.equal(typeof matchRoute("/Student/FeedBackQuestions/12345"), "function");
  assert.equal(matchRoute("/Account/Login"), null);
  assert.equal(matchRoute("/Login"), null);
  assert.equal(matchRoute("/unknown/page"), null);
});

test("runFeedbackSingle remembers the option and scrolls to the bottom; failures do neither", () => {
  const { runFeedbackSingle } = require("../content.js");
  const saved = [];
  let scrolled = 0;
  let radios = [];
  global.Event = global.Event || class {};
  global.chrome = { storage: { local: { set: (v) => saved.push(v) } } };
  global.window = { location: { pathname: "/Student/FeedBackQuestions" }, scrollTo: () => scrolled++ };
  global.document = {
    documentElement: { scrollHeight: 999 },
    getElementsByClassName: () => [],
    querySelector: () => submit,
    querySelectorAll: () => radios
  };
  let submit = null;
  try {
    assert.equal(runFeedbackSingle("Agree").ok, false);
    assert.deepEqual([saved.length, scrolled], [0, 0]);

    radios = [{ name: "q1", closest: () => ({ textContent: "Agree" }), dispatchEvent: () => {} }];
    assert.equal(runFeedbackSingle("Agree").ok, true);
    assert.equal(radios[0].checked, true);
    assert.deepEqual(saved, [{ feedbackOption: "Agree" }]);
    assert.equal(scrolled, 1);

    const into = [];
    submit = { scrollIntoView: (o) => into.push(o.behavior) };
    runFeedbackSingle("Agree");
    assert.deepEqual([into, scrolled], [["smooth"], 1]);
  } finally {
    delete global.chrome;
    delete global.window;
    delete global.document;
  }
});

test("runBulkFeedback posts each GiveFeedback button and trusts only the refreshed list", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runBulkFeedback } = require("../content.js");
  const saved = { DOMParser: global.DOMParser, FormData: global.FormData, fetch: global.fetch };
  const listForm = { action: "https://x/Student/FeedBackQuestions" };
  const buttons = [{ value: "11", form: listForm }, { value: "22", form: listForm }];
  const posts = [];

  const radio = { name: "radios[0]", closest: () => ({ textContent: "Agree" }), dispatchEvent: () => {} };
  const feedbackForm = {
    getAttribute: () => "/Student/SubmitFeedback",
    getElementsByClassName: () => [],
    querySelectorAll: (sel) => (sel.includes("radio") ? [radio] : [])
  };
  global.Event = global.Event || class {};
  global.FormData = class { constructor() { return [["radios[0]", "x"]]; } };
  global.DOMParser = class {
    parseFromString(html) {
      if (html === "form") return { querySelector: () => feedbackForm };
      // refreshed list: course 22 is still pending
      return { querySelectorAll: () => [buttons[1]], body: { textContent: "Feedback Submitted" } };
    }
  };
  global.fetch = async (url, opts = {}) => {
    posts.push([url, String(opts.body || "")]);
    return { ok: true, url, text: async () => (url.endsWith("FeedBackQuestions") ? "form" : "list") };
  };
  global.window = { location: { pathname: "/Student/CourseFeedback", href: "https://x/Student/CourseFeedback", reload: () => {} } };
  global.document = { querySelectorAll: () => buttons, querySelector: () => null, getElementById: () => null };
  try {
    const res = await runBulkFeedback("Agree");
    assert.match(res.message, /1\/2/);
    assert.equal(res.ok, false);
    assert.deepEqual(posts.map((p) => p[1]).filter((b) => b.startsWith("GiveFeedback")), ["GiveFeedback=11", "GiveFeedback=22"]);
    assert.equal(posts.filter((p) => p[0].endsWith("SubmitFeedback")).length, 2);
  } finally {
    Object.assign(global, saved);
    delete global.window;
    delete global.document;
  }
});

test("extractRollNo reads the Home page roll number", () => {
  const { extractRollNo } = require("../content.js");
  assert.equal(extractRollNo("Roll No: 24f-0727 Degree: BS"), "24F-0727");
  assert.equal(extractRollNo("Roll No:\n  24F-0727"), "24F-0727");
  assert.equal(extractRollNo("no roll here"), null);
});
