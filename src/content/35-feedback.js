function pickRadio(radio) {
  if (!radio) return;
  radio.checked = true;
  radio.dispatchEvent(new Event("change", { bubbles: true }));
}

var normText = (text) => String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
var randomItem = (list) => list[Math.floor(Math.random() * list.length)];

function selectOptionInQuestions(root, option) {
  const target = normText(option);
  const questions = root.getElementsByClassName("m-list-timeline__item");
  for (const q of questions) {
    const spans = q.getElementsByClassName("m-list-timeline__time");
    const span = target === "randomize"
      ? randomItem(spans)
      : Array.from(spans).find((s) => normText(s.textContent) === target);
    pickRadio(span?.querySelector('input[type="radio"]'));
  }
  if (questions.length > 0) return questions.length;

  const groups = new Map();
  for (const r of root.querySelectorAll('input[type="radio"]')) {
    const key = r.name || "__default";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  for (const radios of groups.values()) {
    pickRadio(target === "randomize"
      ? randomItem(radios)
      : radios.find((r) => normText((r.closest("label, td, div, span") || r.parentElement)?.textContent).includes(target)));
  }
  return groups.size;
}

function runFeedbackSingle(option, remember = true) {
  if (!onPage("student/feedbackquestions")) {
    return { ok: false, message: "Open a Feedback Questions page or Course Feedback list." };
  }
  const count = selectOptionInQuestions(document, option);
  if (count === 0) return { ok: false, message: "No feedback questions found on this page." };
  // Remembered so the next course's form is pre-filled; never submits.
  if (remember) saveLocal({ feedbackOption: option });
  // Scrolling to the Submit button works even if an inner container is the one that scrolls.
  const submit = document.querySelector('form[action*="SubmitFeedback" i] [type="submit"]');
  if (submit) submit.scrollIntoView({ behavior: "smooth", block: "center" });
  else window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
  return { ok: true, message: `Selected "${option}" for ${count} question(s).` };
}

var bulkFeedbackBusy = false;

async function fetchDoc(url, opts = {}) {
  const resp = await fetch(url, { credentials: "same-origin", signal: AbortSignal.timeout(20000), ...opts });
  if (!resp.ok || resp.url.toLowerCase().includes("login")) throw new Error("Request failed");
  return new DOMParser().parseFromString(await resp.text(), "text/html");
}

var postForm = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body
});

/** Opens one course's form the way its "Give Feedback" button does, fills it and submits it. */
async function submitCourseFeedback(button, option) {
  const url = button.form.action;
  const doc = await fetchDoc(url, postForm(new URLSearchParams({ GiveFeedback: button.value })));
  const form = doc.querySelector('form[action*="SubmitFeedback" i]');
  if (!form) return;

  selectOptionInQuestions(form, option);
  // Never send a partly filled form.
  const radios = Array.from(form.querySelectorAll('input[type="radio"]'));
  const answered = new Set(radios.filter((r) => r.checked).map((r) => r.name));
  if (radios.length === 0 || radios.some((r) => !answered.has(r.name))) return;

  await fetchDoc(new URL(form.getAttribute("action"), url).href, postForm(new URLSearchParams(new FormData(form))));
}

async function runBulkFeedback(option) {
  if (!onPage("student/coursefeedback")) {
    return runFeedbackSingle(option);
  }
  if (bulkFeedbackBusy) {
    return { ok: false, message: "Bulk feedback submission already in progress." };
  }

  const pendingSelector = 'button[name="GiveFeedback"]';
  const buttons = Array.from(document.querySelectorAll(pendingSelector));
  if (buttons.length === 0) {
    return { ok: false, message: "No Give Feedback buttons found on this page." };
  }

  bulkFeedbackBusy = true;
  const host = getHost();
  let statusEl = document.getElementById("jugadu-bulk-status");
  if (!statusEl && host) {
    statusEl = el("div", "jf-card");
    statusEl.id = "jugadu-bulk-status";
    host.prepend(statusEl);
  }
  const report = (ok, message) => {
    if (statusEl) {
      statusEl.className = ok ? "jf-card" : "jf-card jf-card--warn";
      statusEl.textContent = message;
    }
    return { ok, message };
  };

  try {
    // One at a time: the site may track the opened course in the session.
    for (const [i, button] of buttons.entries()) {
      report(true, `Submitting "${option}": ${i + 1} / ${buttons.length} course(s)...`);
      try {
        await submitCourseFeedback(button, option);
      } catch (err) {
        logError("feedback submit", err); // the pending list is re-checked below, so one failed course is reported there
      }
    }

    // Success means the course is no longer pending on a freshly loaded list.
    let list;
    try {
      list = await fetchDoc(window.location.href);
    } catch (err) {
      logError("feedback list reload", err); // list stays undefined, which is reported as "couldn't confirm"
    }
    const pending = new Set(Array.from(list?.querySelectorAll(pendingSelector) || [], (b) => b.value));
    if (!list || (pending.size === 0 && !list.body.textContent.includes("Feedback Submitted"))) {
      return report(false, "Couldn't confirm the result. Refresh and check the Status column.");
    }

    const succeeded = buttons.filter((b) => !pending.has(b.value)).length;
    if (succeeded > 0) setTimeout(() => window.location.reload(), 1500);
    return succeeded < buttons.length
      ? report(false, `Submitted ${succeeded}/${buttons.length}; the rest are still pending (try opening them individually).`)
      : report(true, `Submitted feedback for all ${succeeded} course(s). Refreshing...`);
  } finally {
    bulkFeedbackBusy = false;
  }
}

function enhanceFeedbackBar() {
  const host = getHost();
  if (!host || document.getElementById("jugadu-feedback-bar")) return;

  const bar = el("div", "jugadu-feedback-bar");
  bar.id = "jugadu-feedback-bar";
  bar.appendChild(el("strong", "", "Quick Fill:"));

  const buttons = [];
  for (const opt of ["Strongly Agree", "Agree", "Uncertain", "Dissatisfied", "Strongly Disagree", "Randomize"]) {
    const btn = button(opt);
    btn.dataset.opt = opt;
    btn.setAttribute("aria-pressed", "false");
    bar.appendChild(btn);
    buttons.push(btn);
  }

  const stopBtn = button("Stop pre-fill");
  stopBtn.dataset.stop = "true";
  stopBtn.hidden = true;
  bar.appendChild(stopBtn);

  const statusSpan = el("span", "jugadu-bulk-status");
  bar.appendChild(statusSpan);

  const markPressed = (opt) => {
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.opt === opt));
    stopBtn.hidden = !opt;
  };

  bar.addEventListener("click", (e) => {
    if (e.target.closest("button[data-stop]")) {
      Promise.resolve(chrome.storage.local.remove("feedbackOption")).catch((err) => logError("stop pre-fill", err));
      markPressed(null);
      statusSpan.textContent = "Pre-fill off. This form keeps its selections.";
      return;
    }
    const btn = e.target.closest("button[data-opt]");
    if (!btn) return;
    const res = runFeedbackSingle(btn.dataset.opt);
    statusSpan.textContent = res.ok ? `Filled: ${btn.dataset.opt}` : res.message;
    if (res.ok) {
      markPressed(btn.dataset.opt);
      const items = document.getElementsByClassName("m-list-timeline__item");
      const limit = Math.min(items.length, 10);
      for (let i = 0; i < limit; i++) {
        flashEl(items[i], "#eff6ff", i * 15);
      }
    }
  });

  host.prepend(bar);

  // Keeps the bar and Stop button in sync when the popup does the filling.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.feedbackOption) markPressed(changes.feedbackOption.newValue);
  });

  chrome.storage.local.get("feedbackOption").then(({ feedbackOption }) => {
    if (!feedbackOption || !runFeedbackSingle(feedbackOption, false).ok) return;
    markPressed(feedbackOption);
    statusSpan.textContent = `Pre-filled: ${feedbackOption}`;
  }).catch((err) => logError("reading the saved feedback choice", err));
}
