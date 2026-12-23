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
  } catch (err) {
    logError("degree hint", err);
  }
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
