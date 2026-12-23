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
