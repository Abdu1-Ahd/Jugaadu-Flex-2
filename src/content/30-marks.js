function buildTabLabelMap() {
  const map = new Map();
  for (const a of document.querySelectorAll('.nav-tabs a[href^="#"]')) {
    map.set(a.getAttribute("href").slice(1), a.getAttribute("title")?.trim() || a.textContent.trim());
  }
  return map;
}

// Final exam marks the student typed. Kept in this browser only, by roll number, then "semester:course".
var savedFinals = {}; // the signed-in student's part
// A final's "out of" is the same for every student, so it is kept once per course for every account here.
var sharedTotals = {}; // "semester:course" -> total marks
// No initial values: a second injection must not forget whose page this is.
var finalsLookup;
var finalsOwner; // roll number; undefined while looking, null when it can't be read
var pendingFinals; // typed while the student was unknown; written once we learn whose they are
var finalsQueue; // storage writes wait for each other, so two quick edits cannot overwrite one another
var finalsRetries; // automatic new attempts after a failed lookup
var finalsRetryTimer;

async function loadFinals() {
  if (!onPage("student/studentmarks")) return; // the popup can ask from any page: answer without a request
  // Looked up once per page load, so signing in as someone else elsewhere doesn't move this page.
  // A lookup that failed is not kept: a slow or failed request would otherwise stick until the page is reloaded.
  finalsLookup ??= getRollNo();
  try {
    sharedTotals = (await globalThis.chrome?.storage?.local?.get("finalTotals"))?.finalTotals || {};
  } catch (err) {
    logError("reading final totals", err);
  }
  const owner = await finalsLookup;
  if (!owner) {
    finalsLookup = undefined;
    finalsOwner = null;
    return;
  }
  finalsOwner = owner;
  const pending = pendingFinals;
  pendingFinals = undefined;
  try {
    const stored = (await globalThis.chrome?.storage?.local?.get("finalMarks"))?.finalMarks?.[owner] || {};
    savedFinals = { ...stored, ...pending }; // what was typed in the meantime wins
  } catch (err) {
    logError("reading final marks", err);
  }
  if (pending && Object.keys(pending).length) await writeFinals(owner, pending);
}

/** After a failed lookup, ask again a few times in the background so the card recovers without a reload. */
function retryFinalsLookup() {
  if (finalsRetryTimer !== undefined || (finalsRetries ||= 0) >= 3) return;
  finalsRetries++;
  finalsRetryTimer = setTimeout(() => {
    finalsRetryTimer = undefined;
    loadFinals().then(runMarks);
  }, 8000 * finalsRetries);
}

/** Add entries to one student's stored finals. Runs after the previous write has finished. */
function writeFinals(owner, entries) {
  finalsQueue = (finalsQueue || Promise.resolve()).then(async () => {
    try {
      // Read again first, so other students' marks and another open tab's courses are not overwritten.
      const stored = (await globalThis.chrome?.storage?.local?.get("finalMarks"))?.finalMarks;
      await globalThis.chrome?.storage?.local?.set({ finalMarks: { ...stored, [owner]: { ...stored?.[owner], ...entries } } });
    } catch (err) {
      logError("saving final marks", err);
    }
  });
  return finalsQueue;
}

/** Remember a final's total for every account. Runs after the previous write has finished. */
function writeSharedTotal(key, total) {
  sharedTotals[key] = total;
  finalsQueue = (finalsQueue || Promise.resolve()).then(async () => {
    try {
      const stored = (await globalThis.chrome?.storage?.local?.get("finalTotals"))?.finalTotals;
      await globalThis.chrome?.storage?.local?.set({ finalTotals: { ...stored, [key]: total } });
    } catch (err) {
      logError("saving final total", err);
    }
  });
  return finalsQueue;
}

async function saveFinal(key, marks) {
  savedFinals[key] = marks;
  // The total is not private: keep it for other accounts even while this student is unknown.
  if (Number(marks.total) > 0 && sharedTotals[key] !== marks.total) writeSharedTotal(key, marks.total);
  const owner = finalsOwner;
  if (!owner) {
    // Unknown student: never write where another account could read it. Keep it until we know.
    (pendingFinals ||= {})[key] = marks;
    return;
  }
  await writeFinals(owner, { [key]: marks });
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
    // Save shortly after typing stops, not only when the box is left: a reload must not lose the last digits.
    let timer;
    const commit = () => {
      clearTimeout(timer);
      saveFinal(key, { obtained: inputs[0].value, total: inputs[1].value });
    };
    for (const input of inputs) {
      input.addEventListener("input", () => {
        input.jfTyped = true; // what the student typed is never replaced by a saved value
        clearTimeout(timer);
        timer = setTimeout(commit, 400);
      });
      input.addEventListener("change", () => {
        commit();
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
  const key = `${semester}:${courseId}`;
  const rows = finalRows(section, key);
  if (!rows) return null;

  // The total is shared by every account, so it is filled even before we know whose page this is.
  if (!rows.total.jfTyped && !rows.total.value && sharedTotals[key]) rows.total.value = sharedTotals[key];
  // The boxes can be drawn before we know whose they are: fill them once we do, unless something was typed.
  if (finalsOwner && !rows.obtained.jfFilled) {
    rows.obtained.jfFilled = true;
    const saved = savedFinals[key];
    if (saved) {
      if (!rows.obtained.jfTyped && !rows.obtained.value) rows.obtained.value = saved.obtained ?? "";
      if (!rows.total.jfTyped && saved.total) rows.total.value = saved.total;
    }
  }

  const title = section.closest(".card")?.querySelector(".card-header button, .card-header a");
  const notSaved = title?.querySelector(".jugadu-not-saved");
  if (finalsOwner) notSaved?.remove();
  else if (finalsOwner === null && title) {
    if (!notSaved) {
      const note = el("span", "jugadu-not-saved", " (Not saved)");
      note.title = "Your roll number could not be read yet, so this final is not kept. Trying again.";
      title.append(note);
    }
    retryFinalsLookup();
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

/** Highlight an obtained-marks cell that includes a final the student typed. */
function markCountsFinal(cell) {
  cell.classList.add("jugadu-counts-final");
  cell.title = "Includes the final exam you typed.";
}

/** Make an overview course name open that course's tab, as if its tab at the top had been clicked. */
function linkToCourse(cell, courseId) {
  const name = cell.textContent;
  const link = el("a", "jugadu-course-link", name);
  link.href = `#${courseId}`;
  link.title = "Open this course";
  link.addEventListener("click", (event) => {
    event.preventDefault();
    const tab = Array.from(document.querySelectorAll('.nav-tabs a[href^="#"]')).find((a) => a.getAttribute("href") === `#${courseId}`);
    tab?.click();
    document.getElementById(courseId)?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  cell.replaceChildren(link);
}

function runMarks() {
  if (!onPage("student/studentmarks")) {
    return { ok: false, message: "Open the Marks page first." };
  }

  const courses = document.querySelectorAll("div.tab-pane");
  const summaryRows = [];
  const summaryCourses = []; // the tab each overview row belongs to
  const withFinal = []; // overview rows whose obtained marks include a typed final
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
        sectionsData.push({ localObtained: final.absolute, typedFinal: true, stats: { total: final.weight, average: 0, minimum: 0, maximum: 0, partial: false } });
        typedFinalCounted = true;
      }
    }

    const totals = computeMarksTotals(sectionsData);
    // "*" marks class figures that are missing something Flex hasn't published.
    const classFigure = (value) => `${value.toFixed(2)}${totals.partial ? "*" : ""}`;
    const countsFinal = sectionsData.some((d) => d.typedFinal);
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
        if (countsFinal && cls === "totalColObtMarks") markCountsFinal(td);
        tr.appendChild(td);
      }
      grandContainer.replaceChildren(tr);
      flashEl(tr);
    }

    const courseLabel = extractCourseName(courseEl.querySelector("h5")?.textContent) || courseId;
    summaryCourses.push(courseId);
    withFinal.push(countsFinal);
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
      const bodyRows = document.querySelectorAll("#jugadu-marks-summary tbody tr");
      summaryCourses.forEach((courseId, i) => {
        const cells = bodyRows[i]?.cells;
        if (!cells) return;
        linkToCourse(cells[0], courseId);
        if (withFinal[i]) markCountsFinal(cells[1]);
      });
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
