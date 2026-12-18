const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseFloatOrZero,
  extractCourseId,
  extractCourseName,
  gradeTextToPoints,
  sortBestOffItems,
  computeMarksTotals,
  computeSectionObtained,
  computeAttendanceStats,
  computeGpa,
  matchRoute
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

test("computeSectionObtained recomputes best-of sections instead of trusting an over-counting portal subtotal", () => {
  // 4 quizzes, 5 weight each, only the best 3 count (section weightage 15). Portal counted all four.
  const best3 = [
    { weightage: 5, obtained: 5, total: 5, isGraded: true },
    { weightage: 5, obtained: 4, total: 5, isGraded: true },
    { weightage: 5, obtained: 4, total: 5, isGraded: true }
  ];
  assert.equal(computeSectionObtained({ localWeightage: 15, localObtained: 19, bestOffRows: best3, dropsApplied: true }), 13);

  // Low scores: portal total (4) is below the weightage, so only the drop rule can catch it.
  const low = Array.from({ length: 3 }, () => ({ weightage: 5, obtained: 1, total: 5, isGraded: true }));
  assert.equal(computeSectionObtained({ localWeightage: 15, localObtained: 4, bestOffRows: low, dropsApplied: true }), 3);
});

test("computeSectionObtained keeps the portal subtotal when nothing is dropped, and never exceeds the weightage", () => {
  const rows = [{ weightage: 30, obtained: 20, total: 50, isGraded: true }];
  assert.equal(computeSectionObtained({ localWeightage: 30, localObtained: 12, bestOffRows: rows }), 12);
  assert.equal(computeSectionObtained({ localWeightage: 30, localObtained: 35, bestOffRows: rows }), 30);
  // unknown weightage (0): nothing to cap against
  assert.equal(computeSectionObtained({ localWeightage: 0, localObtained: 7, bestOffRows: rows }), 7);
});

test("computeSectionObtained ignores ungraded rows and rows with total 0", () => {
  const rows = [
    { weightage: 5, obtained: 4, total: 5, isGraded: true },
    { weightage: 5, obtained: 0, total: 5, isGraded: false },
    { weightage: 5, obtained: 3, total: 0, isGraded: true }
  ];
  assert.equal(computeSectionObtained({ localWeightage: 10, localObtained: 99, bestOffRows: rows, dropsApplied: true }), 4);
});

test("computeMarksTotals never reports obtained above total weightage for best-of sections", () => {
  const res = computeMarksTotals([
    {
      localWeightage: 15,
      localObtained: 20,
      dropsApplied: true,
      bestOffRows: Array.from({ length: 3 }, () => ({ weightage: 5, obtained: 5, total: 5, average: 3, minimum: 1, maximum: 5, isGraded: true }))
    },
    { localWeightage: 30, localObtained: 12, bestOffRows: [{ weightage: 30, obtained: 12, total: 30, average: 15, minimum: 5, maximum: 28, isGraded: true }] }
  ]);
  assert.equal(res.globalWeightage, 45);
  assert.equal(res.globalObtained, 27); // 15 + 12, not 20 + 12
  assert.ok(res.globalObtained <= res.globalWeightage);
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
