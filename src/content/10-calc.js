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
  const add = (key) => picked.reduce((acc, r) => acc + (r[key] * r.weightage) / r.total, 0);
  const ownWeight = own.reduce((acc, r) => acc + r.weightage, 0);
  return {
    bestOf: count < rows.length ? count : null,
    hasFigures: picked.length > 0,
    gradedWeight: limit > 0 ? Math.min(ownWeight, limit) : ownWeight,
    average: add("average"),
    minimum: add("minimum"),
    maximum: add("maximum"),
    // Class data only, so the "*" is the same on every account. A row with no class figures at all
    // just hasn't been published; one with a min or max but no average has a gap.
    partial:
      picked.some((r) => r.minimum === null || r.maximum === null) ||
      (picked.length < count && rows.some((r) => r.average === null && (r.minimum !== null || r.maximum !== null)))
  };
}

