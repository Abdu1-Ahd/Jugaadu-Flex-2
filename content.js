/* Jugaadu Flex 3.0 — Content Script & Pure Calculation Helpers */

// Top-level bindings use `var` on purpose: this file can be injected twice into one page
// (userscript + popup fallback), and `const`/`let` would throw "already declared" the second time.
var DEFAULT_FEE_PER_CREDIT = 12000;
var SAF = 2500; // semester activity fee, Rs.

// Grade values that are not grade points.
var GRADE_NONE = -1;
var GRADE_S = -2;
var GRADE_U = -3;

var GRADE_MAP = {
  "A+": 4, A: 4, "A-": 3.67,
  "B+": 3.33, B: 3, "B-": 2.67,
  "C+": 2.33, C: 2, "C-": 1.67,
  "D+": 1.33, D: 1, F: 0, FA: 0,
  S: GRADE_S, U: GRADE_U
};

/** True when the current FlexStudent page path contains `route` (lower case, e.g. "student/transcript"). */
function onPage(route) {
  return window.location.pathname.toLowerCase().includes(route);
}

function parseFloatOrZero(value) {
  const parsed = parseFloat(String(value ?? "").replace(/,/g, ""));
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** A published class statistic, or null when Flex left the cell blank. */
function parseStat(value) {
  const parsed = parseFloat(String(value ?? "").replace(/,/g, ""));
  return Number.isNaN(parsed) ? null : parsed;
}

function extractCourseId(onclickAttr) {
  const match = String(onclickAttr || "").match(/ftn_calculateMarks\(\s*['"]?(\d+)/);
  return match ? parseInt(match[1], 10) : null;
}

/** Extract `{course name}` from `{course code}-{course name} ({section})`. */
function extractCourseName(rawTitle) {
  const text = String(rawTitle || "").trim();
  const dash = text.indexOf("-");
  if (dash === -1) return "";
  const paren = text.lastIndexOf("(");
  const name = paren > dash ? text.slice(dash + 1, paren) : text.slice(dash + 1);
  return name.trim();
}

function gradeTextToPoints(gradeText) {
  const key = String(gradeText || "").trim().toUpperCase();
  return Object.hasOwn(GRADE_MAP, key) ? GRADE_MAP[key] : GRADE_NONE;
}

/** Sort assessment items by graded status then percentage (obtained/total) descending and keep top `bestOff`. */
function sortBestOffItems(items, bestOff) {
  return [...items]
    .sort((a, b) => {
      const aGraded = a.isGraded !== false ? 1 : 0;
      const bGraded = b.isGraded !== false ? 1 : 0;
      if (bGraded !== aGraded) return bGraded - aGraded;
      const aPct = a.total > 0 ? a.obtained / a.total : 0;
      const bPct = b.total > 0 ? b.obtained / b.total : 0;
      return bPct - aPct;
    })
    .slice(0, Math.max(0, bestOff));
}

/** Add up the section cards' total rows. */
function computeMarksTotals(sectionsData) {
  const sum = (pick) => sectionsData.reduce((acc, sec) => acc + pick(sec), 0);
  return {
    globalWeightage: sum((sec) => sec.localWeightage),
    globalObtained: sum((sec) => sec.localObtained),
    globalGradedWeightage: sum((sec) => sec.stats.gradedWeight),
    globalAverage: sum((sec) => sec.stats.average),
    globalMinimum: sum((sec) => sec.stats.minimum),
    globalMaximum: sum((sec) => sec.stats.maximum),
    partial: sectionsData.some((sec) => sec.stats.partial)
  };
}

/** Single-pass attendance stats: 2 Late (L) = 1 Absent (A), 80% minimum threshold. */
function computeAttendanceStats(rowsData) {
  let totalClasses = 0;
  let absentCount = 0;
  let lateCount = 0;
  let totalHours = 0;
  let absentHours = 0;
  let lateHours = 0;

  for (const row of rowsData) {
    const p = String(row.presence || "").trim().toUpperCase();
    if (p !== "P" && p !== "A" && p !== "L") continue; // skips holidays and blanks

    const hrs = row.duration > 0 ? row.duration : 1;
    totalClasses++;
    totalHours += hrs;

    if (p === "A") {
      absentCount++;
      absentHours += hrs;
    } else if (p === "L") {
      lateCount++;
      lateHours += hrs;
    }
  }

  return {
    totalClasses,
    absentCount,
    lateCount,
    effectiveAbsents: absentCount + Math.floor(lateCount / 2),
    totalHours,
    effectiveAbsentHours: absentHours + 0.5 * lateHours
  };
}

/** Compute SGPA, CGPA, Cr. Att, and Cr. Ernd (latest grade per course across semesters). */
function computeGpa(semestersData) {
  const courseLatest = {};
  let currentCr = 0;
  let currentPts = 0;

  for (const sem of semestersData) {
    for (const c of sem) {
      if (c.gradeValue >= 0 || c.gradeValue === GRADE_S || c.gradeValue === GRADE_U) {
        courseLatest[c.code || c.name] = c;
      }
      if (c.gradeValue >= 0 && c.isCurrent) {
        currentCr += c.creditHours;
        currentPts += c.creditHours * c.gradeValue;
      }
    }
  }

  let totalCr = 0;
  let totalPts = 0;
  let crAtt = 0;
  let crErnd = 0;
  for (const name of Object.keys(courseLatest)) {
    const c = courseLatest[name];
    crAtt += c.creditHours;
    if (c.gradeValue > 0 || c.gradeValue === GRADE_S) {
      crErnd += c.creditHours;
    }
    if (c.gradeValue >= 0) {
      totalCr += c.creditHours;
      totalPts += c.creditHours * c.gradeValue;
    }
  }

  return {
    sgpa: currentCr > 0 ? currentPts / currentCr : 0,
    cgpa: totalCr > 0 ? totalPts / totalCr : 0,
    hasCredits: totalCr > 0,
    crAtt,
    crErnd
  };
}

// Only these section cards can have a best-of.
var BEST_OF_SECTION = /quiz|assignment|participation|lab[ _]?work/i;

/** The rows that fill `totalWeight`, taken from `ranked` (best first). */
function pickBest(ranked, totalWeight) {
  if (!(totalWeight > 0) || ranked.length === 0) return ranked;
  const weight = ranked[0].weightage;
  // Equal weights: total / one weight = how many count. Rounded because Flex rounds what it shows.
  if (weight > 0 && ranked.every((r) => r.weightage === weight)) {
    return ranked.slice(0, Math.round(totalWeight / weight));
  }
  let used = 0;
  return ranked.filter((r) => {
    if (used + r.weightage > totalWeight + 0.01) return false;
    used += r.weightage;
    return true;
  });
}

/**
 * One section card's total row. Class figures use the best rows by class average, never the
 * student's own marks, so every account in a section gets the same numbers.
 */
function computeSectionStats(rows, totalWeight, hasBestOf) {
  const limit = hasBestOf ? totalWeight : 0;
  const count = pickBest(rows, limit).length;
  const own = pickBest(sortBestOffItems(rows.filter((r) => r.isGraded), rows.length), limit);
  const picked = pickBest(
    rows.filter((r) => r.total > 0 && r.average !== null).sort((a, b) => b.average / b.total - a.average / a.total),
    limit
  );
  const add = (key) => Math.round(picked.reduce((acc, r) => acc + (r[key] * r.weightage) / r.total, 0) * 100) / 100;
  const ownWeight = own.reduce((acc, r) => acc + r.weightage, 0);
  return {
    bestOf: count < rows.length ? count : null,
    hasFigures: picked.length > 0,
    gradedWeight: limit > 0 ? Math.min(ownWeight, limit) : ownWeight,
    average: add("average"),
    minimum: add("minimum"),
    maximum: add("maximum"),
    partial: picked.length < own.length || picked.some((r) => r.minimum === null || r.maximum === null)
  };
}

var REDUCED_MOTION = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text) {
  const btn = el("button", "jf-btn jf-btn--secondary", text);
  btn.type = "button";
  return btn;
}

function metric(label, value) {
  const span = el("span", "jf-num");
  span.append(el("span", "jugadu-metric-label", label), value);
  return span;
}

function getHost(anchor) {
  return anchor?.closest(".m-portlet__body") || document.querySelector(".m-portlet__body") || document.querySelector(".m-content");
}

function createCard(id, titleText, bodyNode, tone = "") {
  const card = el("div", tone ? `jf-card jf-card--${tone}` : "jf-card");
  card.id = id;
  if (titleText) card.appendChild(el("h5", "", titleText));
  card.appendChild(bodyNode);
  return card;
}

function flashEl(node, color = "#dbeafe", delay = 0) {
  if (REDUCED_MOTION || typeof node?.animate !== "function") return;
  node._jfAnim?.cancel();
  node._jfAnim = node.animate([{ backgroundColor: color }, { backgroundColor: "transparent" }], { duration: 450, delay, easing: "ease-out" });
}

function renderSummaryCard(host, id, titleText, headers, rows, opts = {}) {
  const { hint = "", tableCls = "table-striped" } = opts;
  const card = el("div", "card jugadu-overview-card");
  card.id = id;

  const header = el("div", "card-header jugadu-overview-header");
  const toggle = el("a", "card-link jugadu-overview-toggle", titleText);
  toggle.href = `#${id}-body`;
  toggle.setAttribute("data-toggle", "collapse");
  toggle.setAttribute("aria-expanded", "true");
  if (hint) toggle.title = hint;
  header.appendChild(toggle);
  card.appendChild(header);

  const collapse = el("div", "collapse show");
  collapse.id = `${id}-body`;
  const body = el("div", "card-body jugadu-overview-body");
  const table = el("table", `table table-bordered ${tableCls} text-center jugadu-summary-table`);
  const thead = el("thead");
  const headRow = el("tr");
  for (const h of headers) {
    headRow.appendChild(el("th", "", h));
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = el("tbody");
  for (const rowVals of rows) {
    const tr = el("tr", rowVals._rowCls);
    for (const val of rowVals) {
      if (val && typeof val === "object") {
        const span = el("span", `jf-pill ${val.pill}`, val.text);
        span.title = val.title;
        const td = el("td");
        td.appendChild(span);
        tr.appendChild(td);
      } else {
        tr.appendChild(el("td", "", val));
      }
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  body.appendChild(table);
  collapse.appendChild(body);
  card.appendChild(collapse);
  host.prepend(card);
}
function buildTabLabelMap() {
  const map = new Map();
  for (const a of document.querySelectorAll('.nav-tabs a[href^="#"]')) {
    map.set(a.getAttribute("href").slice(1), a.getAttribute("title")?.trim() || a.textContent.trim());
  }
  return map;
}

function runMarks() {
  if (!onPage("student/studentmarks")) {
    return { ok: false, message: "Open the Marks page first." };
  }

  const courses = document.querySelectorAll("div.tab-pane");
  const summaryRows = [];

  for (const courseEl of courses) {
    const courseId = courseEl.id;
    if (!courseId) continue;
    const btn = courseEl.querySelector('button[onclick*="ftn_calculateMarks"]');
    if (!btn) continue;

    const id = extractCourseId(btn.getAttribute("onclick"));
    if (id === null) continue;

    const escapedId = CSS.escape(courseId);
    const totalRows = courseEl.querySelectorAll(`.totalColumn_${id}`);
    const sectionsData = [];

    for (const totalRow of totalRows) {
      // The grand total row shares this class; reading it back would add the total to itself.
      if (totalRow.closest('[id$="-Grand_Total_Marks"]')) continue;
      const section = totalRow.closest("div[id]");
      if (!section) continue;

      const localWeightage = parseFloatOrZero(totalRow.querySelector(".totalColweightage")?.textContent);
      const localObtained = parseFloatOrZero(totalRow.querySelector(".totalColObtMarks")?.textContent);

      const rawRows = Array.from(section.querySelectorAll(".calculationrow")).map((r) => {
        const obtText = r.querySelector(".ObtMarks")?.textContent?.trim() || "";
        return {
          weightage: parseFloatOrZero(r.querySelector(".weightage")?.textContent),
          obtained: parseFloatOrZero(obtText),
          total: parseFloatOrZero(r.querySelector(".GrandTotal")?.textContent),
          average: parseStat(r.querySelector(".AverageMarks")?.textContent),
          minimum: parseStat(r.querySelector(".MinMarks")?.textContent),
          maximum: parseStat(r.querySelector(".MaxMarks")?.textContent),
          isGraded: obtText !== "" && obtText !== "-"
        };
      });

      const stats = computeSectionStats(rawRows, localWeightage, BEST_OF_SECTION.test(section.id));
      sectionsData.push({ localWeightage, localObtained, stats });

      // Fill the empty cells of the card's own total row, and name the best-of in its title.
      for (const [cls, value] of [
        ["totalColAverageMarks", stats.average],
        ["totalColMinMarks", stats.minimum],
        ["totalColMaxMarks", stats.maximum]
      ]) {
        const cell = totalRow.querySelector(`.${cls}`);
        if (cell) cell.textContent = stats.hasFigures ? `${value.toFixed(2)}${stats.partial ? "*" : ""}` : "";
      }
      const title = totalRow.closest(".card")?.querySelector(".card-header button, .card-header a");
      title?.querySelector(".jugadu-bestof")?.remove();
      if (stats.bestOf !== null) title?.append(el("span", "jugadu-bestof", ` (Best ${stats.bestOf} of ${rawRows.length})`));
    }

    const totals = computeMarksTotals(sectionsData);
    // "*" marks class figures that are missing something Flex hasn't published.
    const classFigure = (value) => `${value.toFixed(2)}${totals.partial ? "*" : ""}`;
    const grandCollapse = courseEl.querySelector(`div[id="${escapedId}-Grand_Total_Marks"]`);
    const grandContainer = grandCollapse?.querySelector("tbody");
    if (grandContainer) {
      grandCollapse.classList.add("show");
      const tr = el("tr", `totalColumn_${id} jugadu-grand-row`);
      const cells = [
        ["totalColGrandTotal", `GrandtotalColMarks_${id}`, totals.globalWeightage.toFixed(2)],
        ["totalColObtMarks", `GrandtotalObtMarks_${id}`, totals.globalObtained.toFixed(2)],
        ["totalColAverageMark", `GrandtotalClassAvg_${id}`, classFigure(totals.globalAverage)],
        ["totalColMinMarks", `GrandtotalClassMin_${id}`, classFigure(totals.globalMinimum)],
        ["totalColMaxMarks", `GrandtotalClassMax_${id}`, classFigure(totals.globalMaximum)],
        ["totalColStdDev", `GrandtotalClassStdDev_${id}`, "-"]
      ];
      for (const [cls, cid, val] of cells) {
        const td = el("td", `text-center ${cls}`, val);
        td.id = cid;
        tr.appendChild(td);
      }
      grandContainer.replaceChildren(tr);
      flashEl(tr);
    }

    const courseLabel = extractCourseName(courseEl.querySelector("h5")?.textContent) || courseId;
    summaryRows.push([
      courseLabel,
      totals.globalObtained.toFixed(2),
      classFigure(totals.globalAverage),
      classFigure(totals.globalMaximum),
      classFigure(totals.globalMinimum),
      totals.globalGradedWeightage.toFixed(2)
    ]);
  }

  if (summaryRows.length > 0) {
    document.getElementById("jugadu-marks-summary")?.remove();
    const host = getHost(courses[0]);
    if (host) {
      renderSummaryCard(
        host,
        "jugadu-marks-summary",
        "Overview",
        ["Course", "Obtained", "Class Avg", "Max", "Min", "Graded Wt."],
        summaryRows,
        {
          hint: "Class figures are estimates. * = Flex has not published all of them yet.",
          tableCls: "m-table m-table--head-bg-info table-striped"
        }
      );
    }
  }

  return {
    ok: summaryRows.length > 0,
    message: summaryRows.length > 0 ? `Updated marks for ${summaryRows.length} course(s).` : "No marks tables found."
  };
}

function runAttendance() {
  if (!onPage("student/studentattendance")) {
    return { ok: false, message: "Open the Attendance page first." };
  }

  const panes = (document.querySelector(".m-content") || document).querySelectorAll("div.tab-pane");
  let tabMap;
  const rows = [];

  for (const pane of panes) {
    const bar = pane.querySelector(".progress-bar");
    const attRows = pane.querySelectorAll("tbody tr");
    if (!bar && attRows.length === 0) continue;

    const courseLabel =
      extractCourseName(pane.querySelector("h5")?.textContent) ||
      (tabMap ??= buildTabLabelMap()).get(pane.id) ||
      pane.id;
    const parsedRows = [];
    for (const tr of attRows) {
      const cells = tr.cells;
      if (cells.length < 4) continue;
      parsedRows.push({
        duration: parseFloatOrZero(cells[2]?.textContent),
        presence: cells[cells.length - 1]?.textContent
      });
    }
    const stats = computeAttendanceStats(parsedRows);
    const pctNum = stats.totalHours > 0 ? (1 - stats.effectiveAbsentHours / stats.totalHours) * 100 : null;
    const pctText = bar?.textContent?.trim() || (pctNum !== null ? `${pctNum.toFixed(1)}%` : "N/A");
    const parsedPct = parseFloat(pctText);
    const isLow = Number.isFinite(parsedPct) && parsedPct < 80;
    const absText = String(stats.effectiveAbsents);

    const row = [
      courseLabel,
      String(stats.totalClasses),
      absText,
      isLow ? { text: pctText, pill: "jf-pill--err", title: "Below 80% minimum" } : pctText
    ];
    if (isLow) row._rowCls = "jugadu-row--warn";
    rows.push(row);
  }

  if (rows.length === 0) return { ok: false, message: "No attendance tabs found." };

  document.getElementById("jugadu-attendance-summary")?.remove();
  const host = getHost(panes[0]);
  if (host) {
    renderSummaryCard(
      host,
      "jugadu-attendance-summary",
      "Overview",
      ["Course", "Total Classes", "Absents", "Attendance"],
      rows,
      {
        hint: "2L = 1A, 80% min",
        tableCls: "jugadu-att-table"
      }
    );
  }

  return { ok: true, message: `Attendance overview added for ${rows.length} course(s).` };
}

function buildGradeSelect(currGrade) {
  const opts = [
    [String(GRADE_NONE), "-"], ["4", "A/A+"], ["3.67", "A-"], ["3.33", "B+"], ["3", "B"],
    ["2.67", "B-"], ["2.33", "C+"], ["2", "C"], ["1.67", "C-"],
    ["1.33", "D+"], ["1", "D"], ["0", "F"], [String(GRADE_S), "S"], [String(GRADE_U), "U"]
  ];
  const sel = document.createElement("select");
  const norm = String(gradeTextToPoints(currGrade));
  for (const [val, label] of opts) {
    const o = document.createElement("option");
    o.value = val;
    o.textContent = label;
    if (val === norm) o.selected = true;
    sel.appendChild(o);
  }
  return sel;
}

/** Pulls "Roll No: 24F-0727" out of a Home-page document (or its text). */
/** Best-effort write to chrome.storage.local; a failed write must not become an unhandled rejection. */
function saveLocal(items) {
  try {
    Promise.resolve(globalThis.chrome?.storage?.local?.set(items)).catch(() => {});
  } catch {}
}

function extractRollNo(docOrText) {
  const text = typeof docOrText === "string" ? docOrText : docOrText?.body?.textContent || "";
  return text.match(/Roll\s*No\.?\s*:?\s*(\d{2}[A-Z]-\d{4})/i)?.[1]?.toUpperCase() || null;
}

// Roll number lives only on the Home page: read it here, else cache, else fetch Home once.
async function getRollNo() {
  const here = extractRollNo(document);
  if (here) {
    saveLocal({ rollNo: here });
    return here;
  }
  const { rollNo } = (await chrome.storage?.local?.get("rollNo")) || {};
  if (rollNo) return rollNo;
  const home = Array.from(document.querySelectorAll("a")).find((a) => /^home$/i.test(a.textContent.trim()));
  if (!home) return null;
  try {
    const doc = await fetchDoc(home.getAttribute("href"));
    const fetched = extractRollNo(doc);
    if (fetched) saveLocal({ rollNo: fetched });
    return fetched;
  } catch {
    return null;
  }
}

// Flex issues one admit card (the active exam's) at this URL; it takes no term parameter.
async function fetchAdmitCardBlob() {
  const resp = await fetch("/Student/_AdmitCardByRollNoP", { credentials: "same-origin", signal: AbortSignal.timeout(30000) });
  if (!resp.ok || !(resp.headers.get("content-type") || "").includes("pdf")) return null;
  return resp.blob();
}

/** Save a blob as a file through a temporary link. */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = el("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadAdmitCard() {
  const blob = await fetchAdmitCardBlob();
  if (!blob) return { ok: false, message: "No admit card available right now." };
  const filename = `${(await getRollNo()) || "Student"}_AdmitCard.pdf`;
  downloadBlob(blob, filename);
  return { ok: true, message: `Downloaded ${filename}.` };
}

async function printAdmitCard() {
  const blob = await fetchAdmitCardBlob();
  if (!blob) return { ok: false, message: "No admit card available right now." };
  const url = URL.createObjectURL(blob);
  const frame = el("iframe");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
  frame.onload = () => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 60000);
  };
  frame.src = url;
  document.body.appendChild(frame);
  return { ok: true, message: "Opening print dialog..." };
}

function enhanceAdmitPage() {
  const orig = document.getElementById("btnPrintAdmitCard");
  if (!orig || document.getElementById("jugadu-admit-actions")) return;
  const wrap = el("div", "jugadu-admit-actions");
  wrap.id = "jugadu-admit-actions";
  for (const [label, run] of [["Download PDF", downloadAdmitCard], ["Print", printAdmitCard]]) {
    const btn = button(label);
    btn.classList.add("jugadu-admit-btn");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      const res = await run().catch(() => ({ ok: false, message: "Admit card request failed." }));
      btn.disabled = false;
      btn.title = res.message;
      if (!res.ok) alert(res.message);
    });
    wrap.appendChild(btn);
  }
  orig.after(wrap);
}

async function detectAndCacheDegreeHint() {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  try {
    const { degreeHint } = await chrome.storage.local.get("degreeHint");
    if (degreeHint) return;
    const nodes = document.querySelectorAll(".m-portlet__head-text, h3, h4, td");
    let text = "";
    for (const n of nodes) {
      text += " " + n.textContent;
      if (text.length > 2000) break;
    }
    if (!text) text = document.querySelector(".m-content")?.textContent || "";
    const match = text.match(/\b(PhD|PHD|MS|MBA|BS|BBA)\b/);
    if (match) {
      await chrome.storage.local.set({ degreeHint: match[1].toUpperCase() });
    }
  } catch {}
}

function exportTranscriptCsv(semestersData) {
  const lines = ["Semester,Code,Course Name,CrdHrs,GradePoints"];
  semestersData.forEach((sem, idx) => {
    for (const c of sem) {
      const safeCode = `"${String(c.code || "").replace(/"/g, '""')}"`;
      const safeName = `"${String(c.name).replace(/"/g, '""')}"`;
      const pts = c.gradeValue === GRADE_S ? "S" : c.gradeValue === GRADE_U ? "U" : c.gradeValue === GRADE_NONE ? "I" : c.gradeValue;
      lines.push(`Sem ${idx + 1},${safeCode},${safeName},${c.creditHours},${pts}`);
    }
  });
  downloadBlob(new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" }), "FlexStudent_Transcript.csv");
}

var NON_NUMERIC_GRADES = { [GRADE_S]: "S", [GRADE_U]: "U", [GRADE_NONE]: "-" };

function updateNextGradeCell(sel, next) {
  if (!sel || !next) return;
  const letter = NON_NUMERIC_GRADES[sel.value];
  next.textContent = letter ?? sel.value;
  next.classList.toggle("jugadu-gpa-val", !letter);
}

function parseSemesterRows(semEl, isCurrent) {
  return Array.from(semEl.querySelectorAll("tbody > tr"))
    .filter((row) => row.cells.length >= 5)
    .map((row) => {
      const code = row.cells[0].textContent.trim();
      const name = row.cells[1].textContent.trim();
      const creditHours = parseInt(row.cells[3].textContent, 10) || 0;
      const gradeCell = row.cells[4];
      const sel = gradeCell.querySelector("select");
      const rawGrade = gradeCell.dataset.origGrade ?? gradeCell.textContent.trim();
      const gradeValue = sel ? parseFloat(sel.value) : gradeTextToPoints(rawGrade);
      const nextCell = sel?.parentElement?.nextElementSibling || null;
      updateNextGradeCell(sel, nextCell);
      return { code, name, creditHours, gradeValue, rawGrade, isCurrent, sel, nextCell };
    });
}

function runGpa() {
  if (!onPage("student/transcript")) {
    return { ok: false, message: "Open the Transcript page first." };
  }
  if (document.getElementById("jugadu-transcript-col-btn")) {
    return { ok: true, message: "GPA Calculator already active." };
  }

  detectAndCacheDegreeHint();

  const semesters = Array.from(document.getElementsByClassName("col-md-6")).filter((el) => el.querySelector("table"));
  if (semesters.length === 0) return { ok: false, message: "No semesters found." };

  const lastSemester = semesters[semesters.length - 1];
  const findSpan = (elNode, label) => Array.from(elNode.querySelectorAll("span")).find((s) => s.textContent.includes(label));
  const crAttElem = findSpan(lastSemester, "Cr. Att");
  const crErndElem = findSpan(lastSemester, "Cr. Ernd");
  const cgpaElem = findSpan(lastSemester, "CGPA");
  const sgpaElem = findSpan(lastSemester, "SGPA");

  let fallbackCgpa = 0;
  if (semesters.length > 1) {
    const prevCgpa = findSpan(semesters[semesters.length - 2], "CGPA");
    fallbackCgpa = parseFloatOrZero(prevCgpa?.textContent?.split(":")[1]);
  }

  // Inject dropdowns once
  const rows = lastSemester.querySelectorAll("tbody > tr");
  for (const row of rows) {
    const gradeCell = row.querySelector("td:nth-child(5)");
    if (!gradeCell || gradeCell.querySelector("select")) continue;
    const currGrade = gradeCell.textContent.trim();
    gradeCell.dataset.origGrade = currGrade;
    gradeCell.textContent = "";
    gradeCell.appendChild(buildGradeSelect(currGrade));
  }

  const cachedPastSemesters = semesters.slice(0, -1).map((sem) => parseSemesterRows(sem, false));
  const cachedLastRows = parseSemesterRows(lastSemester, true).map((r) => ({ ...r, origValue: r.gradeValue }));
  const latestSemestersData = [...cachedPastSemesters, cachedLastRows];
  let cachedTranscript = false;
  let resetBtn = null;
  const container = lastSemester.closest(".m-portlet__body") || lastSemester.parentElement;
  if (container) {
    const bar = el("div", "jugadu-toolbar");

    const btn = button("Single Column");
    btn.id = "jugadu-transcript-col-btn";
    btn.setAttribute("aria-pressed", "false");
    btn.addEventListener("click", () => {
      const active = container.classList.toggle("jugadu-single-col");
      btn.setAttribute("aria-pressed", String(active));
      btn.textContent = active ? "Two Columns" : "Single Column";
    });

    const csvBtn = button("Export CSV");
    csvBtn.addEventListener("click", () => {
      exportTranscriptCsv(latestSemestersData);
      csvBtn.textContent = "✓ Exported";
      setTimeout(() => { csvBtn.textContent = "Export CSV"; }, 1500);
    });

    resetBtn = button("Reset");
    resetBtn.id = "jugadu-transcript-reset-btn";
    resetBtn.disabled = true;
    resetBtn.addEventListener("click", () => {
      for (const r of cachedLastRows) {
        if (r.sel) {
          r.sel.value = String(r.origValue);
          r.sel.classList.remove("jugadu-select--edited");
        }
      }
      recalc();
    });

    bar.append(btn, csvBtn, resetBtn);
    container.prepend(bar);
  }

  const recalc = (changedSelect = null) => {
    let anyEdited = false;
    for (const r of cachedLastRows) {
      if (r.sel) {
        r.gradeValue = parseFloat(r.sel.value);
        const isEdited = r.gradeValue !== r.origValue;
        r.sel.classList.toggle("jugadu-select--edited", isEdited);
        if (isEdited) anyEdited = true;
        if (!changedSelect || r.sel === changedSelect) {
          updateNextGradeCell(r.sel, r.nextCell);
          if (changedSelect && r.nextCell) flashEl(r.nextCell);
        }
      }
    }
    if (resetBtn) resetBtn.disabled = !anyEdited;

    if (!cachedTranscript && typeof chrome !== "undefined" && chrome.storage?.local) {
      cachedTranscript = true;
      const completedCodes = [];
      const inProgressCodes = [];
      for (const sem of latestSemestersData) {
        for (const c of sem) {
          if (!c.code) continue;
          if (c.gradeValue === GRADE_NONE && (c.rawGrade === "I" || c.rawGrade === "-")) inProgressCodes.push(c.code);
          else if (c.gradeValue > 0 || c.gradeValue === GRADE_S) completedCodes.push(c.code);
        }
      }
      chrome.storage.local.set({ transcriptCache: { completedCodes, inProgressCodes } });
    }

    const res = computeGpa(latestSemestersData);
    const activeCgpa = res.hasCredits ? res.cgpa : fallbackCgpa;

    if (crAttElem) crAttElem.textContent = `Cr. Att:${res.crAtt}`;
    if (crErndElem) crErndElem.textContent = `Cr. Ernd:${res.crErnd}`;
    if (cgpaElem) {
      cgpaElem.textContent = `CGPA: ${activeCgpa.toFixed(2)}`;
      cgpaElem.classList.add("jugadu-gpa-val");
      if (changedSelect) flashEl(cgpaElem);
    }
    if (sgpaElem) {
      sgpaElem.textContent = `SGPA: ${res.sgpa.toFixed(2)}`;
      sgpaElem.classList.add("jugadu-gpa-val");
      if (changedSelect) flashEl(sgpaElem);
    }
  };

  // Single delegated listener on container (runGpa returns early on re-runs)
  if (container) {
    container.addEventListener("change", (e) => {
      if (e.target.tagName === "SELECT") recalc(e.target);
    });
  }

  recalc();
  return { ok: true, message: "GPA Calculator active." };
}

async function runFee(passedFee) {
  if (!onPage("student/tentativestudyplan")) {
    return { ok: false, message: "Open the Tentative Study Plan page first." };
  }

  let feePerCredit = passedFee;
  let transcriptCache = null;
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    const store = await chrome.storage.local.get(["feeCache", "transcriptCache"]);
    if (!feePerCredit) feePerCredit = store.feeCache?.feePerCredit;
    transcriptCache = store.transcriptCache || null;
  }
  feePerCredit = feePerCredit || DEFAULT_FEE_PER_CREDIT;

  const scope = document.querySelector(".m-portlet__body") || document;
  const rawHeadings = Array.from(scope.querySelectorAll("h3, h4, h5, div, span"))
    .filter((node) => node.childElementCount <= 2 && node.textContent?.trim().startsWith("Semester No."));
  const headings = rawHeadings.filter((node) => !rawHeadings.some((other) => other !== node && node.contains(other)));

  if (headings.length === 0) {
    return { ok: false, message: "Could not detect semester headings." };
  }

  const completedSet = new Set(transcriptCache?.completedCodes || []);
  const inProgressSet = new Set(transcriptCache?.inProgressCodes || []);
  let remainingCredits = 0;

  for (const heading of headings) {
    let table = heading.nextElementSibling;
    while (table && table.tagName !== "TABLE") table = table.nextElementSibling;
    if (!table) continue;

    let semesterCredits = 0;
    for (const row of table.querySelectorAll("tbody tr")) {
      const cells = row.cells;
      if (cells.length < 4) continue;

      const code = cells[0].textContent.trim();
      const credits = parseFloatOrZero(cells[2].textContent);
      const type = cells[3].textContent.trim().toLowerCase();

      if (!/non[\s-]*credit/i.test(type) && credits > 0) {
        semesterCredits += credits;
        if (transcriptCache && !completedSet.has(code) && !inProgressSet.has(code)) {
          remainingCredits += credits;
        }
      }

      if (transcriptCache && !row.dataset.jugaduBadged) {
        let badge = null;
        if (completedSet.has(code)) {
          badge = el("span", "m-badge m-badge--success m-badge--wide jugadu-badge", "Done");
        } else if (inProgressSet.has(code)) {
          badge = el("span", "m-badge m-badge--info m-badge--wide jugadu-badge", "Active");
        }
        if (badge) cells[1].appendChild(badge);
        row.dataset.jugaduBadged = "true";
      }
    }

    const tuition = semesterCredits * feePerCredit;
    const saf = semesterCredits > 0 ? SAF : 0;

    table.querySelector("tfoot.jugadu-fee-foot")?.remove();
    const foot = el("tfoot", "jugadu-fee-foot");
    for (const [label, amount] of [["Tuition", tuition], ["SAF", saf], ["Semester Fee", tuition + saf]]) {
      const tr = el("tr");
      const th = el("th", "", label);
      const td = el("td", "", `Rs. ${amount.toLocaleString()}`);
      th.colSpan = td.colSpan = 2;
      tr.append(th, td);
      foot.appendChild(tr);
    }
    table.appendChild(foot);
  }

  if (transcriptCache) {
    document.getElementById("jugadu-fee-summary")?.remove();
    renderSummaryCard(
      scope,
      "jugadu-fee-summary",
      "Degree Fee Projection",
      ["Remaining Credits", "Rate per Credit Hour", "Est. Remaining Tuition"],
      [[String(remainingCredits), `Rs. ${feePerCredit.toLocaleString()}`, `Rs. ${(remainingCredits * feePerCredit).toLocaleString()}`]]
    );
  }

  const extra = transcriptCache ? ` Remaining tracked credits: ${remainingCredits}.` : "";
  return { ok: true, message: `Fees calculated at Rs. ${feePerCredit.toLocaleString()}/cr.${extra}` };
}

function pickRadio(radio) {
  if (!radio) return;
  radio.checked = true;
  radio.dispatchEvent(new Event("change", { bubbles: true }));
}

var normText = (text) => String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
var randomItem = (list) => list[Math.floor(Math.random() * list.length)];

function selectOptionInQuestions(root, option) {
  const target = normText(option);
  const questions = root.getElementsByClassName("m-list-timeline__item");
  for (const q of questions) {
    const spans = q.getElementsByClassName("m-list-timeline__time");
    const span = target === "randomize"
      ? randomItem(spans)
      : Array.from(spans).find((s) => normText(s.textContent) === target);
    pickRadio(span?.querySelector('input[type="radio"]'));
  }
  if (questions.length > 0) return questions.length;

  const groups = new Map();
  for (const r of root.querySelectorAll('input[type="radio"]')) {
    const key = r.name || "__default";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  for (const radios of groups.values()) {
    pickRadio(target === "randomize"
      ? randomItem(radios)
      : radios.find((r) => normText((r.closest("label, td, div, span") || r.parentElement)?.textContent).includes(target)));
  }
  return groups.size;
}

function runFeedbackSingle(option, remember = true) {
  if (!onPage("student/feedbackquestions")) {
    return { ok: false, message: "Open a Feedback Questions page or Course Feedback list." };
  }
  const count = selectOptionInQuestions(document, option);
  if (count === 0) return { ok: false, message: "No feedback questions found on this page." };
  // Remembered so the next course's form is pre-filled; never submits.
  if (remember) saveLocal({ feedbackOption: option });
  // Scrolling to the Submit button works even if an inner container is the one that scrolls.
  const submit = document.querySelector('form[action*="SubmitFeedback" i] [type="submit"]');
  if (submit) submit.scrollIntoView({ behavior: "smooth", block: "center" });
  else window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
  return { ok: true, message: `Selected "${option}" for ${count} question(s).` };
}

var bulkFeedbackBusy = false;

async function fetchDoc(url, opts = {}) {
  const resp = await fetch(url, { credentials: "same-origin", signal: AbortSignal.timeout(20000), ...opts });
  if (!resp.ok || resp.url.toLowerCase().includes("login")) throw new Error("Request failed");
  return new DOMParser().parseFromString(await resp.text(), "text/html");
}

var postForm = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body
});

/** Opens one course's form the way its "Give Feedback" button does, fills it and submits it. */
async function submitCourseFeedback(button, option) {
  const url = button.form.action;
  const doc = await fetchDoc(url, postForm(new URLSearchParams({ GiveFeedback: button.value })));
  const form = doc.querySelector('form[action*="SubmitFeedback" i]');
  if (!form) return;

  selectOptionInQuestions(form, option);
  // Never send a partly filled form.
  const radios = Array.from(form.querySelectorAll('input[type="radio"]'));
  const answered = new Set(radios.filter((r) => r.checked).map((r) => r.name));
  if (radios.length === 0 || radios.some((r) => !answered.has(r.name))) return;

  await fetchDoc(new URL(form.getAttribute("action"), url).href, postForm(new URLSearchParams(new FormData(form))));
}

async function runBulkFeedback(option) {
  if (!onPage("student/coursefeedback")) {
    return runFeedbackSingle(option);
  }
  if (bulkFeedbackBusy) {
    return { ok: false, message: "Bulk feedback submission already in progress." };
  }

  const pendingSelector = 'button[name="GiveFeedback"]';
  const buttons = Array.from(document.querySelectorAll(pendingSelector));
  if (buttons.length === 0) {
    return { ok: false, message: "No Give Feedback buttons found on this page." };
  }

  bulkFeedbackBusy = true;
  const host = getHost();
  let statusEl = document.getElementById("jugadu-bulk-status");
  if (!statusEl && host) {
    statusEl = el("div", "jf-card");
    statusEl.id = "jugadu-bulk-status";
    host.prepend(statusEl);
  }
  const report = (ok, message) => {
    if (statusEl) {
      statusEl.className = ok ? "jf-card" : "jf-card jf-card--warn";
      statusEl.textContent = message;
    }
    return { ok, message };
  };

  try {
    // One at a time: the site may track the opened course in the session.
    for (const [i, button] of buttons.entries()) {
      report(true, `Submitting "${option}": ${i + 1} / ${buttons.length} course(s)...`);
      try {
        await submitCourseFeedback(button, option);
      } catch {}
    }

    // Success means the course is no longer pending on a freshly loaded list.
    let list;
    try {
      list = await fetchDoc(window.location.href);
    } catch {}
    const pending = new Set(Array.from(list?.querySelectorAll(pendingSelector) || [], (b) => b.value));
    if (!list || (pending.size === 0 && !list.body.textContent.includes("Feedback Submitted"))) {
      return report(false, "Couldn't confirm the result. Refresh and check the Status column.");
    }

    const succeeded = buttons.filter((b) => !pending.has(b.value)).length;
    if (succeeded > 0) setTimeout(() => window.location.reload(), 1500);
    return succeeded < buttons.length
      ? report(false, `Submitted ${succeeded}/${buttons.length}; the rest are still pending (try opening them individually).`)
      : report(true, `Submitted feedback for all ${succeeded} course(s). Refreshing...`);
  } finally {
    bulkFeedbackBusy = false;
  }
}

function enhanceFeedbackBar() {
  const host = getHost();
  if (!host || document.getElementById("jugadu-feedback-bar")) return;

  const bar = el("div", "jugadu-feedback-bar");
  bar.id = "jugadu-feedback-bar";
  bar.appendChild(el("strong", "", "Quick Fill:"));

  const buttons = [];
  for (const opt of ["Strongly Agree", "Agree", "Uncertain", "Dissatisfied", "Strongly Disagree", "Randomize"]) {
    const btn = button(opt);
    btn.dataset.opt = opt;
    btn.setAttribute("aria-pressed", "false");
    bar.appendChild(btn);
    buttons.push(btn);
  }

  const stopBtn = button("Stop pre-fill");
  stopBtn.dataset.stop = "true";
  stopBtn.hidden = true;
  bar.appendChild(stopBtn);

  const statusSpan = el("span", "jugadu-bulk-status");
  bar.appendChild(statusSpan);

  const markPressed = (opt) => {
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.opt === opt));
    stopBtn.hidden = !opt;
  };

  bar.addEventListener("click", (e) => {
    if (e.target.closest("button[data-stop]")) {
      chrome.storage.local.remove("feedbackOption");
      markPressed(null);
      statusSpan.textContent = "Pre-fill off. This form keeps its selections.";
      return;
    }
    const btn = e.target.closest("button[data-opt]");
    if (!btn) return;
    const res = runFeedbackSingle(btn.dataset.opt);
    statusSpan.textContent = res.ok ? `Filled: ${btn.dataset.opt}` : res.message;
    if (res.ok) {
      markPressed(btn.dataset.opt);
      const items = document.getElementsByClassName("m-list-timeline__item");
      const limit = Math.min(items.length, 10);
      for (let i = 0; i < limit; i++) {
        flashEl(items[i], "#eff6ff", i * 15);
      }
    }
  });

  host.prepend(bar);

  // Keeps the bar and Stop button in sync when the popup does the filling.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.feedbackOption) markPressed(changes.feedbackOption.newValue);
  });

  chrome.storage.local.get("feedbackOption").then(({ feedbackOption }) => {
    if (!feedbackOption || !runFeedbackSingle(feedbackOption, false).ok) return;
    markPressed(feedbackOption);
    statusSpan.textContent = `Pre-filled: ${feedbackOption}`;
  });
}

function observeUntilReady(fn) {
  if (fn()) return;
  const target = document.querySelector(".m-content") || document.body || document.documentElement;
  const obs = new MutationObserver(() => {
    if (fn()) obs.disconnect();
  });
  obs.observe(target, { childList: true, subtree: true });
  setTimeout(() => obs.disconnect(), 10000);
}

function enhanceGradeReport() {
  const div = document.getElementById("TranscriptDivision");
  if (!div) return false;
  if (document.getElementById("jugadu-grade-legend")) return true;
  const wrap = el("div", "jugadu-legend-chips");
  const chips = [
    ["", "C = Theory Credits"],
    ["", "L = Lab Credits"],
    ["jugadu-swatch jugadu-swatch--cyan", "(I) In Progress"],
    ["jugadu-swatch jugadu-swatch--pink", "(-) Pending"],
    ["jugadu-swatch jugadu-swatch--red", "(N) Not Offered"]
  ];
  for (const [swatchCls, label] of chips) {
    const item = el("span", "jf-pill");
    if (swatchCls) item.appendChild(el("span", swatchCls));
    item.append(label);
    wrap.appendChild(item);
  }
  div.prepend(createCard("jugadu-grade-legend", "", wrap));
  return true;
}

function enhanceChallan() {
  const table = document.querySelector(".m-portlet__body table");
  if (!table) return;

  if (!document.getElementById("jugadu-challan-alert")) {
    const unpaid = [];
    for (const r of table.querySelectorAll("tbody tr")) {
      const cells = r.cells;
      if (cells.length >= 5 && /unpaid|pending|due/i.test(cells[4].textContent)) {
        unpaid.push({ amount: cells[1].textContent.trim(), due: cells[3].textContent.trim() });
      }
    }
    if (unpaid.length > 0) {
      const body = el("div", "jf-num", `Unpaid Challan (${unpaid.length}): Rs. ${unpaid[0].amount} — Due: ${unpaid[0].due}`);
      table.closest(".m-portlet__body")?.prepend(createCard("jugadu-challan-alert", "", body, "warn"));
    }
  }

  if (document.getElementById("jugadu-challan-details")) return;
  if (table.querySelectorAll("tbody > tr").length !== 1) return;
  const outerRow = table.querySelector("tbody > tr");
  if (!outerRow || outerRow.children.length !== 2) return;

  const instrCell = outerRow.children[1];
  if (!/instruction|bank|note|payment/i.test(instrCell.textContent)) return;
  const details = el("details", "jugadu-details");
  details.id = "jugadu-challan-details";
  details.appendChild(el("summary", "", "Payment Instructions (Click to expand)"));
  while (instrCell.firstChild) details.appendChild(instrCell.firstChild);
  instrCell.remove();
  table.parentElement.appendChild(details);
}

function enhanceRegistration() {
  const host = document.querySelector(".m-portlet__body");
  if (!host || document.getElementById("jugadu-reg-filter")) return;
  let rows = Array.from(host.querySelectorAll("tbody tr"));
  if (rows.length === 0) return;

  const bar = el("div", "jugadu-filter-bar");
  const input = el("input", "form-control");
  input.id = "jugadu-reg-filter";
  input.type = "search";
  input.placeholder = "Filter courses, codes, sections...";

  const countEl = el("span", "jugadu-filter-count", `${rows.length} / ${rows.length}`);
  bar.append(input, countEl);

  const emptyEl = el("div", "jugadu-empty-msg", "No matching courses found.");
  emptyEl.hidden = true;

  let rafId = 0;
  input.addEventListener("input", () => {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      if (rows[0] && !rows[0].isConnected) {
        rows = Array.from(host.querySelectorAll("tbody tr"));
      }
      const q = input.value.trim().toLowerCase();
      let visible = 0;
      for (const row of rows) {
        row._jText ??= row.textContent.toLowerCase();
        const hide = q !== "" && !row._jText.includes(q);
        row.hidden = hide;
        if (!hide) visible++;
      }
      countEl.textContent = `${visible} / ${rows.length}`;
      emptyEl.hidden = visible > 0;
    });
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && input.value) {
      input.value = "";
      input.dispatchEvent(new Event("input"));
    }
  });

  host.prepend(bar, emptyEl);
}

function enhanceFeeDetails() {
  const table = document.querySelector(".m-portlet__body table");
  if (!table) return false;
  if (document.getElementById("jugadu-fee-totals")) return true;
  const rows = table.querySelectorAll("tbody tr");
  if (rows.length === 0) return false;

  let totalDue = 0;
  let totalPaid = 0;
  let totalBal = 0;
  for (const r of rows) {
    if (/\btotal\b/i.test(r.textContent)) continue;
    const cells = r.cells;
    if (cells.length >= 7) {
      totalDue += parseFloatOrZero(cells[2].textContent);
      totalPaid += parseFloatOrZero(cells[5].textContent);
      totalBal += parseFloatOrZero(cells[6].textContent);
    }
  }
  if (totalDue === 0 && totalPaid === 0 && totalBal === 0) return false;

  const strip = el("div", "jugadu-metrics-strip");
  const mBal = el("span", totalBal > 0 ? "jf-pill jf-pill--warn" : "jf-pill jf-pill--ok", `Balance: Rs. ${totalBal.toLocaleString()}`);
  strip.append(
    metric("Total Due:", `Rs. ${totalDue.toLocaleString()}`),
    metric("Paid:", `Rs. ${totalPaid.toLocaleString()}`),
    mBal
  );
  table.parentElement.prepend(createCard("jugadu-fee-totals", "", strip, totalBal > 0 ? "warn" : ""));
  return true;
}

var ROUTES = {
  "/": detectAndCacheDegreeHint,
  "/home": detectAndCacheDegreeHint,
  "/student/printadmitcard": enhanceAdmitPage,
  "/student/studentmarks": runMarks,
  "/student/studentattendance": runAttendance,
  "/student/transcript": runGpa,
  "/student/tentativestudyplan": () => runFee(),
  "/student/feedbackquestions": enhanceFeedbackBar,
  "/student/gradereport": () => observeUntilReady(enhanceGradeReport),
  "/student/challan": enhanceChallan,
  "/student/courseregistration": enhanceRegistration,
  "/student/courseregistrationbs": enhanceRegistration,
  "/consolidatedfeereport/consolidatedstdfeereport": () => observeUntilReady(enhanceFeeDetails)
};

var MESSAGE_ACTIONS = {
  runMarks: () => runMarks(),
  runAttendance: () => runAttendance(),
  runGpa: () => runGpa(),
  runFee: (msg) => runFee(msg.feePerCredit),
  downloadAdmit: () => downloadAdmitCard(),
  runFeedback: (msg) => runBulkFeedback(msg.option)
};

function matchRoute(path) {
  const raw = String(path || "").toLowerCase();
  if (/\/login\b/i.test(raw)) return null;
  const norm = raw.replace(/\/+$/, "").replace(/\/index$/, "") || "/";
  if (ROUTES[norm]) return ROUTES[norm];
  const prefix = Object.keys(ROUTES).find((k) => k !== "/" && k !== "/home" && norm.startsWith(k + "/"));
  return prefix ? ROUTES[prefix] : null;
}

if (typeof chrome !== "undefined" && chrome.storage?.local && !globalThis.__jugaduFlexLoaded) {
  globalThis.__jugaduFlexLoaded = true;

  // Keep-alive: re-request the current page so a sliding server timeout keeps resetting.
  // Only works while this tab is open; a hard server limit still ends the session.
  const keepAliveTimer = setInterval(async () => {
    try {
      const resp = await fetch(location.href, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(20000) });
      if (resp.url.toLowerCase().includes("login")) clearInterval(keepAliveTimer); // already signed out
    } catch {}
  }, 10 * 60 * 1000);

  (async () => {
    const handler = matchRoute(window.location.pathname);
    if (!handler) return;

    let autoEnhance = true;
    try {
      const store = await chrome.storage.local.get("autoEnhance");
      autoEnhance = store.autoEnhance !== false;
    } catch {}

    if (autoEnhance) handler();
  })();

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    (async () => {
      try {
        const action = Object.hasOwn(MESSAGE_ACTIONS, msg.action) && MESSAGE_ACTIONS[msg.action];
        sendResponse(action ? await action(msg) : { ok: false, message: "Unknown action." });
      } catch (err) {
        sendResponse({ ok: false, message: err?.message || "Unexpected error." });
      }
    })();
    return true;
  });
}

if (typeof module !== "undefined") {
  module.exports = {
    runFeedbackSingle,
    runBulkFeedback,
    parseFloatOrZero,
    extractCourseId,
    extractCourseName,
    gradeTextToPoints,
    sortBestOffItems,
    computeMarksTotals,
    computeAttendanceStats,
    computeGpa,
    extractRollNo,
    matchRoute,
    runMarks
  };
}
