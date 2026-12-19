/** True when the current FlexStudent page path contains `route` (lower case, e.g. "student/transcript"). */
function onPage(route) {
  return window.location.pathname.toLowerCase().includes(route);
}

function parseFloatOrZero(value) {
  const parsed = parseFloat(String(value ?? "").replace(/,/g, ""));
  return Number.isNaN(parsed) ? 0 : parsed;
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

/** Aggregate section totals and weighted class stats while guarding total === 0. */
function computeMarksTotals(sectionsData) {
  let globalWeightage = 0;
  let globalObtained = 0;
  let globalGradedWeightage = 0;
  let globalAverage = 0;
  let globalMinimum = 0;
  let globalMaximum = 0;

  for (const sec of sectionsData) {
    globalWeightage += sec.localWeightage;
    globalObtained += sec.localObtained;

    for (const row of sec.bestOffRows) {
      if (row.isGraded) globalGradedWeightage += row.weightage;
      if (row.total > 0 && row.isGraded !== false) {
        const ratio = row.weightage / row.total;
        globalAverage += row.average * ratio;
        globalMinimum += row.minimum * ratio;
        globalMaximum += row.maximum * ratio;
      }
    }
  }

  return {
    globalWeightage,
    globalObtained,
    globalGradedWeightage,
    globalAverage,
    globalMinimum,
    globalMaximum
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

function getCountBestOff(rows, localWeightage) {
  let sum = 0;
  let count = 0;
  for (const row of rows) {
    sum += row.weightage;
    if (localWeightage + 1e-6 < sum) return count;
    count++;
  }
  return count;
}
