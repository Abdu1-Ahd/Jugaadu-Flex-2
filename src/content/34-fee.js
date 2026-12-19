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
