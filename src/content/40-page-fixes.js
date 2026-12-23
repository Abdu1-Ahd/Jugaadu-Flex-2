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
