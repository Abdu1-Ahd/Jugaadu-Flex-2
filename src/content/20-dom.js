var REDUCED_MOTION = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text) {
  const btn = el("button", "jf-btn jf-btn--secondary", text);
  btn.type = "button";
  return btn;
}

function metric(label, value) {
  const span = el("span", "jf-num");
  span.append(el("span", "jugadu-metric-label", label), value);
  return span;
}

function getHost(anchor) {
  return anchor?.closest(".m-portlet__body") || document.querySelector(".m-portlet__body") || document.querySelector(".m-content");
}

function createCard(id, titleText, bodyNode, tone = "") {
  const card = el("div", tone ? `jf-card jf-card--${tone}` : "jf-card");
  card.id = id;
  if (titleText) card.appendChild(el("h5", "", titleText));
  card.appendChild(bodyNode);
  return card;
}

function flashEl(node, color = "#dbeafe", delay = 0) {
  if (REDUCED_MOTION || typeof node?.animate !== "function") return;
  node._jfAnim?.cancel();
  node._jfAnim = node.animate([{ backgroundColor: color }, { backgroundColor: "transparent" }], { duration: 450, delay, easing: "ease-out" });
}

function renderSummaryCard(host, id, titleText, headers, rows, opts = {}) {
  const { hint = "", tableCls = "table-striped" } = opts;
  const card = el("div", "card jugadu-overview-card");
  card.id = id;

  const header = el("div", "card-header jugadu-overview-header");
  const toggle = el("a", "card-link jugadu-overview-toggle", titleText);
  toggle.href = `#${id}-body`;
  toggle.setAttribute("data-toggle", "collapse");
  toggle.setAttribute("aria-expanded", "true");
  if (hint) toggle.title = hint;
  header.appendChild(toggle);
  card.appendChild(header);

  const collapse = el("div", "collapse show");
  collapse.id = `${id}-body`;
  const body = el("div", "card-body jugadu-overview-body");
  const table = el("table", `table table-bordered ${tableCls} text-center jugadu-summary-table`);
  const thead = el("thead");
  const headRow = el("tr");
  for (const h of headers) {
    headRow.appendChild(el("th", "", h));
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = el("tbody");
  for (const rowVals of rows) {
    const tr = el("tr", rowVals._rowCls);
    for (const val of rowVals) {
      if (val && typeof val === "object") {
        const span = el("span", `jf-pill ${val.pill}`, val.text);
        span.title = val.title;
        const td = el("td");
        td.appendChild(span);
        tr.appendChild(td);
      } else {
        tr.appendChild(el("td", "", val));
      }
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  body.appendChild(table);
  collapse.appendChild(body);
  card.appendChild(collapse);
  host.prepend(card);
}
