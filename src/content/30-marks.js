function buildTabLabelMap() {
  const map = new Map();
  for (const a of document.querySelectorAll('.nav-tabs a[href^="#"]')) {
    map.set(a.getAttribute("href").slice(1), a.getAttribute("title")?.trim() || a.textContent.trim());
  }
  return map;
}

// Final exam marks the student typed. Kept in this browser only, by roll number, then "semester:course".
var savedFinals = {}; // the signed-in student's part
// No initial values: a second injection must not forget whose page this is.
var finalsLookup;
var finalsOwner; // roll number; undefined while looking, null when it can't be read

async function loadFinals() {
  if (!onPage("student/studentmarks")) return; // the popup can ask from any page: answer without a request
  // Looked up once per page load, so signing in as someone else elsewhere doesn't move this page.
  finalsLookup ??= getRollNo();
  finalsOwner = await finalsLookup;
  if (!finalsOwner) return;
  try {
    savedFinals = (await globalThis.chrome?.storage?.local?.get("finalMarks"))?.finalMarks?.[finalsOwner] || {};
  } catch (err) {
    logError("reading final marks", err);
  }
}

async function saveFinal(key, marks) {
  savedFinals[key] = marks;
  const owner = finalsOwner;
  if (!owner) return; // unknown student: never write where another account could read it
  try {
    // Read again first, so other students' marks and another open tab's courses are not overwritten.
    const stored = (await globalThis.chrome?.storage?.local?.get("finalMarks"))?.finalMarks;
    saveLocal({ finalMarks: { ...stored, [owner]: { ...stored?.[owner], [key]: marks } } });
  } catch (err) {
    logError("saving final marks", err);
  }
}

/** True once Flex itself shows a mark in the card. */
function hasPublishedMarks(section) {
  return Array.from(section?.querySelectorAll(".ObtMarks") || []).some((cell) => !["", "-"].includes(cell.textContent.trim()));
}

/** An empty Final Exam card, copied from a neighbouring card so it keeps the portal's own look. */
function buildFinalCard(template, courseId) {
  const card = template.cloneNode(true);
  const id = `${courseId}-Final_Exam`;
  const header = card.querySelector(".card-header");
  const toggle = header.querySelector("button, a");
  const collapse = card.querySelector(".collapse");
  const table = card.querySelector("table");

  header.id = `${id}-head`;
  toggle.textContent = "Final Exam";
  toggle.removeAttribute("onclick");
  toggle.classList.add("collapsed");
  toggle.setAttribute("data-target", `#${id}`);
  toggle.setAttribute("aria-controls", id);
  toggle.setAttribute("aria-expanded", "false");
  collapse.id = id;
  collapse.className = "collapse";
  collapse.setAttribute("aria-labelledby", header.id);

  const headRow = el("tr", "titlerow");
  for (const title of ["Question #", "Weightage", "Obtained Marks", "Total Marks", "Average", "Standard Deviation", "Minimum", "Maximum"]) {
    headRow.appendChild(el("th", "text-center", title));
  }
  const thead = el("thead");
  thead.appendChild(headRow);
  table.replaceChildren(thead, el("tbody"));
  return card;
}

/** The input row and the total row of a final Flex has not published. Built once, so typing survives re-runs. */
function finalRows(section, key) {
  const table = section.querySelector("table");
  if (!table) return null;
  const tbody = table.querySelector("tbody") || table.appendChild(el("tbody"));
  if (!tbody.querySelector(".jugadu-final-row")) {
    const inputs = ["obtained", "total"].map((name) => {
      const input = el("input", "form-control form-control-sm jugadu-final-input");
      input.type = "number";
      input.min = "0";
      input.step = "any";
      input.name = name;
      input.value = savedFinals[key]?.[name] ?? "";
      input.setAttribute("aria-label", `Final exam ${name} marks`);
      return input;
    });
    const row = (cls, values) => {
      const tr = el("tr", cls);
      for (const value of values) {
        const td = el("td", "text-center");
        td.append(value);
        tr.appendChild(td);
      }
      return tr;
    };
    for (const input of inputs) {
      input.addEventListener("change", () => {
        saveFinal(key, { obtained: inputs[0].value, total: inputs[1].value });
        runMarks();
      });
    }
    for (const other of table.querySelectorAll("tbody")) {
      if (other !== tbody) other.remove();
    }
    tbody.replaceChildren(
      row("jugadu-final-row", ["1", "", inputs[0], inputs[1], "", "", "", ""]),
      row("jugadu-final-row jugadu-final-total", ["Total", "", "", "", "", "", "", ""])
    );
  }
  return {
    obtained: tbody.querySelector('input[name="obtained"]'),
    total: tbody.querySelector('input[name="total"]'),
    totalCells: tbody.querySelector(".jugadu-final-total").cells
  };
}

/**
 * Show the final exam card of a course whose final Flex has not published, creating the card if needed.
 * Returns the marks to count, or null while there is nothing valid to count.
 */
function fillFinal(courseEl, courseId, otherTotal, template, grandCard) {
  let section = courseEl.querySelector('[id$="-Final_Exam"]');
  // No boxes until we know whose they are; the router runs this again once the lookup ends.
  if (finalsOwner === undefined || computeFinal(otherTotal).weight <= 0) return null;
  if (!section) {
    if (typeof template?.cloneNode !== "function") return null;
    const card = buildFinalCard(template, courseId);
    if (grandCard) grandCard.before(card);
    else template.after(card);
    section = card.querySelector(".collapse");
  }
  const semester = document.querySelector("#SemId")?.value || "";
  const rows = finalRows(section, `${semester}:${courseId}`);
  if (!rows) return null;

  const title = section.closest(".card")?.querySelector(".card-header button, .card-header a");
  if (finalsOwner === null && title && !title.querySelector(".jugadu-not-saved")) {
    const note = el("span", "jugadu-not-saved", " (Not saved)");
    note.title = "Your roll number could not be read, so this final is not kept.";
    title.append(note);
  }

  const { weight, absolute } = computeFinal(otherTotal, rows.obtained.value, rows.total.value);
  rows.totalCells[1].textContent = String(weight);
  rows.totalCells[2].textContent = absolute === null ? "" : absolute.toFixed(2);
  const wrong = absolute === null && rows.obtained.value !== "" && rows.total.value !== "";
  for (const input of [rows.obtained, rows.total]) {
    input.classList.toggle("is-invalid", wrong);
    input.setAttribute("aria-invalid", String(wrong));
  }
  return absolute === null ? null : { weight, absolute };
}

function runMarks() {
  if (!onPage("student/studentmarks")) {
    return { ok: false, message: "Open the Marks page first." };
  }

  const courses = document.querySelectorAll("div.tab-pane");
  const summaryRows = [];
  let typedFinalCounted = false;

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
    const finalSection = courseEl.querySelector('[id$="-Final_Exam"]');
    const finalPublished = hasPublishedMarks(finalSection);
    let lastCard = null;

    for (const totalRow of totalRows) {
      // The grand total row shares this class; reading it back would add the total to itself.
      if (totalRow.closest('[id$="-Grand_Total_Marks"]')) continue;
      const section = totalRow.closest("div[id]");
      if (!section || (section === finalSection && !finalPublished)) continue;

      // Remember what Flex sent: the cell is overwritten with the corrected total below.
      const weightCell = totalRow.querySelector(".totalColweightage");
      if (weightCell) weightCell.jfFlexTotal ??= weightCell.textContent;
      const flexTotal = parseFloatOrZero(weightCell?.jfFlexTotal);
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

      const stats = computeSectionStats(rawRows, flexTotal, BEST_OF_SECTION.test(section.id));
      sectionsData.push({ localObtained, stats });
      if (weightCell) weightCell.textContent = String(Number(stats.total.toFixed(2)));
      lastCard = totalRow.closest(".card");

      // Fill the empty cells of the card's own total row, and name the best-of in its title.
      for (const [cls, value] of [
        ["totalColAverageMarks", stats.average],
        ["totalColMinMarks", stats.minimum],
        ["totalColMaxMarks", stats.maximum]
      ]) {
        const cell = totalRow.querySelector(`.${cls}`);
        if (cell) cell.textContent = stats.hasFigures ? `${value.toFixed(2)}${stats.partial ? "*" : ""}` : "";
      }
      const title = lastCard?.querySelector(".card-header button, .card-header a");
      title?.querySelector(".jugadu-bestof")?.remove();
      if (stats.bestOf !== null) title?.append(el("span", "jugadu-bestof", ` (Best ${stats.bestOf} of ${rawRows.length})`));
    }

    const grandCollapse = courseEl.querySelector(`div[id="${escapedId}-Grand_Total_Marks"]`);
    if (sectionsData.length > 0 && !finalPublished) {
      const published = computeMarksTotals(sectionsData);
      const final = fillFinal(courseEl, courseId, published.globalWeightage, lastCard, grandCollapse?.closest?.(".card"));
      if (final) {
        // Typed marks add to obtained and total only; the class figures stay "before final".
        sectionsData.push({ localObtained: final.absolute, stats: { total: final.weight, average: 0, minimum: 0, maximum: 0, partial: false } });
        typedFinalCounted = true;
      }
    }

    const totals = computeMarksTotals(sectionsData);
    // "*" marks class figures that are missing something Flex hasn't published.
    const classFigure = (value) => `${value.toFixed(2)}${totals.partial ? "*" : ""}`;
    const grandContainer = grandCollapse?.querySelector("tbody");
    if (grandContainer) {
      grandCollapse.classList.add("show");
      const tr = el("tr", `totalColumn_${id} jugadu-grand-row`);
      const cells = [
        // No Flex ids on these two: its own script would overwrite them without the typed final.
        ["totalColGrandTotal", null, totals.globalWeightage.toFixed(2)],
        ["totalColObtMarks", null, totals.globalObtained.toFixed(2)],
        ["totalColAverageMark", `GrandtotalClassAvg_${id}`, classFigure(totals.globalAverage)],
        ["totalColMinMarks", `GrandtotalClassMin_${id}`, classFigure(totals.globalMinimum)],
        ["totalColMaxMarks", `GrandtotalClassMax_${id}`, classFigure(totals.globalMaximum)],
        ["totalColStdDev", `GrandtotalClassStdDev_${id}`, "-"]
      ];
      for (const [cls, cid, val] of cells) {
        const td = el("td", `text-center ${cls}`, val);
        if (cid) td.id = cid;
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
      totals.globalWeightage.toFixed(2)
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
        ["Course", "Obtained Marks", "Class Average", "Total Marks"],
        summaryRows,
        {
          hint: "Class figures are estimates. * = Flex has not published all of them yet.",
          tableCls: "m-table m-table--head-bg-info table-striped"
        }
      );
      if (typedFinalCounted) {
        const tag = el("span", "jugadu-before-final", "before final");
        tag.title = "Class figures do not include the finals you typed.";
        document.querySelector("#jugadu-marks-summary th:nth-child(3)")?.append(tag);
      }
    }
  }

  return {
    ok: summaryRows.length > 0,
    message: summaryRows.length > 0 ? `Updated marks for ${summaryRows.length} course(s).` : "No marks tables found."
  };
}
