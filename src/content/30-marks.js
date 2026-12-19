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
          average: parseFloatOrZero(r.querySelector(".AverageMarks")?.textContent),
          minimum: parseFloatOrZero(r.querySelector(".MinMarks")?.textContent),
          maximum: parseFloatOrZero(r.querySelector(".MaxMarks")?.textContent),
          isGraded: obtText !== "" && obtText !== "-"
        };
      });

      // Fallback to all graded rows when Flex hasn't populated localWeightage yet
      const bestOffRows = localWeightage > 0
        ? sortBestOffItems(rawRows, getCountBestOff(rawRows, localWeightage))
        : rawRows.filter((r) => r.isGraded);

      sectionsData.push({ localWeightage, localObtained, bestOffRows });
    }

    const totals = computeMarksTotals(sectionsData);
    const grandCollapse = courseEl.querySelector(`div[id="${escapedId}-Grand_Total_Marks"]`);
    const grandContainer = grandCollapse?.querySelector("tbody");
    if (grandContainer) {
      grandCollapse.classList.add("show");
      const tr = el("tr", `totalColumn_${id} jugadu-grand-row`);
      const cells = [
        ["totalColGrandTotal", `GrandtotalColMarks_${id}`, totals.globalWeightage.toFixed(2)],
        ["totalColObtMarks", `GrandtotalObtMarks_${id}`, totals.globalObtained.toFixed(2)],
        ["totalColAverageMark", `GrandtotalClassAvg_${id}`, totals.globalAverage.toFixed(2)],
        ["totalColMinMarks", `GrandtotalClassMin_${id}`, totals.globalMinimum.toFixed(2)],
        ["totalColMaxMarks", `GrandtotalClassMax_${id}`, totals.globalMaximum.toFixed(2)],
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
      totals.globalAverage.toFixed(2),
      totals.globalMaximum.toFixed(2),
      totals.globalMinimum.toFixed(2),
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
        summaryRows
      );
    }
  }

  return {
    ok: summaryRows.length > 0,
    message: summaryRows.length > 0 ? `Updated marks for ${summaryRows.length} course(s).` : "No marks tables found."
  };
}
