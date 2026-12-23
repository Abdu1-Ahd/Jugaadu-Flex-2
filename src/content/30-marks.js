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
