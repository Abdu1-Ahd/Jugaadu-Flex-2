/** Pulls "Roll No: 24F-0727" out of a Home-page document (or its text). */
function extractRollNo(docOrText) {
  const text = typeof docOrText === "string" ? docOrText : docOrText?.body?.textContent || "";
  return text.match(/Roll\s*No\.?\s*:?\s*(\d{2}[A-Z]-\d{4})/i)?.[1]?.toUpperCase() || null;
}

// Roll number lives only on the Home page: read it here, else cache, else fetch Home once.
async function getRollNo() {
  const here = extractRollNo(document);
  if (here) {
    saveLocal({ rollNo: here });
    return here;
  }
  const { rollNo } = (await chrome.storage?.local?.get("rollNo")) || {};
  if (rollNo) return rollNo;
  const home = Array.from(document.querySelectorAll("a")).find((a) => /^home$/i.test(a.textContent.trim()));
  if (!home) return null;
  try {
    const doc = await fetchDoc(home.getAttribute("href"));
    const fetched = extractRollNo(doc);
    if (fetched) saveLocal({ rollNo: fetched });
    return fetched;
  } catch (err) {
    logError("roll number fetch", err);
    return null;
  }
}

// Flex issues one admit card (the active exam's) at this URL; it takes no term parameter.
async function fetchAdmitCardBlob() {
  const resp = await fetch("/Student/_AdmitCardByRollNoP", { credentials: "same-origin", signal: AbortSignal.timeout(30000) });
  if (!resp.ok || !(resp.headers.get("content-type") || "").includes("pdf")) return null;
  return resp.blob();
}

/** Save a blob as a file through a temporary link. */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = el("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadAdmitCard() {
  const blob = await fetchAdmitCardBlob();
  if (!blob) return { ok: false, message: "No admit card available right now." };
  const filename = `${(await getRollNo()) || "Student"}_AdmitCard.pdf`;
  downloadBlob(blob, filename);
  return { ok: true, message: `Downloaded ${filename}.` };
}

async function printAdmitCard() {
  const blob = await fetchAdmitCardBlob();
  if (!blob) return { ok: false, message: "No admit card available right now." };
  const url = URL.createObjectURL(blob);
  const frame = el("iframe");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
  frame.onload = () => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 60000);
  };
  frame.src = url;
  document.body.appendChild(frame);
  return { ok: true, message: "Opening print dialog..." };
}

function enhanceAdmitPage() {
  const orig = document.getElementById("btnPrintAdmitCard");
  if (!orig || document.getElementById("jugadu-admit-actions")) return;
  const wrap = el("div", "jugadu-admit-actions");
  wrap.id = "jugadu-admit-actions";
  for (const [label, run] of [["Download PDF", downloadAdmitCard], ["Print", printAdmitCard]]) {
    const btn = button(label);
    btn.classList.add("jugadu-admit-btn");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      const res = await run().catch(() => ({ ok: false, message: "Admit card request failed." }));
      btn.disabled = false;
      btn.title = res.message;
      if (!res.ok) alert(res.message);
    });
    wrap.appendChild(btn);
  }
  orig.after(wrap);
}
