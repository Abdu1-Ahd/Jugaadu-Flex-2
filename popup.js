const FLEX_HOST = "flexstudent.nu.edu.pk";

const handlers = {
  "grand-marks": () => runOnFlex(marksMainFunction),
  "gpa-calculator": () => runOnFlex(calculatorMainFunction),
  "fee-calc": () => runOnFlex(feeCalculatorMainFunction),
  "admit-card": () =>
    runOnFlex(admitCardMainFunction, [document.getElementById("admit-card-type").value]),
  "feedback-form": handleFeedbackSubmit,
};

for (const [id, handler] of Object.entries(handlers)) {
  document.getElementById(id).addEventListener("submit", (event) => {
    event.preventDefault();
    handler();
  });
}

// Runs `func` in the active tab, but only if that tab is on FlexStudent.
// `func` is serialized by Chrome, so it must not reference anything from this file.
async function runOnFlex(func, args = []) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  let isFlex = false;
  try {
    isFlex = new URL(tab.url).hostname === FLEX_HOST;
  } catch {
    // tab or tab.url missing/invalid: treat as not FlexStudent
  }

  if (!isFlex) {
    alert("Please open the FlexStudent website first.");
    return;
  }

  await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args });
}

function handleFeedbackSubmit() {
  const input = document.querySelector('input[name="feedback-radio"]:checked');
  if (!input) {
    alert("Please select a feedback option first.");
    return;
  }
  runOnFlex(feedbackMainFunction, [input.value]);
}

function marksMainFunction() {
  if (!window.location.href.includes("Student/StudentMarks")) {
    alert("Please Open Marks Page First");
    return;
  }

  const parseFloatOrZero = (value) => {
    const parsed = parseFloat(value);
    return isNaN(parsed) ? 0 : parsed;
  };

  const getTd = (className, id) => {
    const td = document.createElement("td");
    td.classList.add("text-center", className);
    td.id = id;
    return td;
  };

  const getTr = (id) => {
    const tr = document.createElement("tr");
    tr.classList.add("totalColumn_" + id);
    tr.append(
      getTd("totalColGrandTotal", "GrandtotalColMarks_" + id),
      getTd("totalColObtMarks", "GrandtotalObtMarks_" + id),
      getTd("totalColAverageMark", "GrandtotalClassAvg_" + id),
      getTd("totalColMinMarks", "GrandtotalClassMin_" + id),
      getTd("totalColMaxMarks", "GrandtotalClassMax_" + id),
      getTd("totalColStdDev", "GrandtotalClassStdDev_" + id)
    );
    return tr;
  };

  // Number of assessments (taken in page order) needed to reach the section weightage.
  const checkBestOff = (section, weightage) => {
    const calculationRows = section.querySelectorAll(".calculationrow");
    let weightsOfAssessments = 0;
    let count = 0;
    for (const row of calculationRows) {
      weightsOfAssessments += parseFloatOrZero(row.querySelector(".weightage").textContent);
      if (weightage < weightsOfAssessments) return count;
      count++;
    }
    return count;
  };

  // The `bestOff` rows with the highest obtained marks.
  const bestCalculationRows = (section, bestOff) =>
    Array.from(section.querySelectorAll(".calculationrow"))
      .sort(
        (a, b) =>
          parseFloatOrZero(b.querySelector(".ObtMarks").textContent) -
          parseFloatOrZero(a.querySelector(".ObtMarks").textContent)
      )
      .slice(0, bestOff);

  const setMarks = (courseId, id) => {
    const course = document.getElementById(courseId);
    const sections = course.querySelectorAll(
      `div[id^="${courseId}"]:not([id$="Grand_Total_Marks"])`
    );

    let globalWeightage = 0;
    let globalObtained = 0;
    let globalAverage = 0;
    let globalMinimum = 0;
    let globalMaximum = 0;

    for (const section of sections) {
      const totalRow = section.querySelector(`.totalColumn_${id}`);
      if (!totalRow) continue;

      const localWeightage = parseFloatOrZero(totalRow.querySelector(".totalColweightage").textContent);
      const localObtained = parseFloatOrZero(totalRow.querySelector(".totalColObtMarks").textContent);

      globalWeightage += localWeightage;
      globalObtained += localObtained;

      const bestOff = checkBestOff(section, localWeightage);
      for (const row of bestCalculationRows(section, bestOff)) {
        const text = (selector) => parseFloatOrZero(row.querySelector(selector).textContent);
        const total = text(".GrandTotal");
        if (total === 0) continue;

        const ratio = text(".weightage") / total;
        globalAverage += text(".AverageMarks") * ratio;
        globalMinimum += text(".MinMarks") * ratio;
        globalMaximum += text(".MaxMarks") * ratio;
      }
    }

    const setText = (cellId, value) => {
      document.getElementById(cellId).textContent = value.toFixed(2);
    };
    setText(`GrandtotalColMarks_${id}`, globalWeightage);
    setText(`GrandtotalObtMarks_${id}`, globalObtained);
    setText(`GrandtotalClassAvg_${id}`, globalAverage);
    setText(`GrandtotalClassMin_${id}`, globalMinimum);
    setText(`GrandtotalClassMax_${id}`, globalMaximum);
  };

  for (const course of document.querySelectorAll(".tab-pane")) {
    const button = course.querySelector('button[onclick*="ftn_calculateMarks"]');
    const grandTotal = document.getElementById(`${course.id}-Grand_Total_Marks`);
    if (!button || !grandTotal) continue;

    const match = /ftn_calculateMarks\(\s*['"]?(\d+)/.exec(button.getAttribute("onclick"));
    if (!match) continue;
    const id = parseInt(match[1], 10);

    grandTotal.querySelector("tbody").replaceChildren(getTr(id));
    setMarks(course.id, id);
  }
}

function feedbackMainFunction(input) {
  if (!window.location.href.includes("Student/FeedBackQuestions")) {
    alert("Please Open Feedback Page of a Specific Course First");
    return;
  }

  const questions = document.getElementsByClassName("m-list-timeline__item");

  for (const question of questions) {
    const options = Array.from(question.getElementsByClassName("m-list-timeline__time"));
    if (options.length === 0) continue;

    const option =
      input === "Randomize"
        ? options[Math.floor(Math.random() * options.length)]
        : options.find((el) => el.textContent.trim() === input);

    const radio = option?.querySelector('input[type="radio"]');
    if (radio) radio.checked = true;
  }
}

function calculatorMainFunction() {
  if (!window.location.href.includes("Student/Transcript")) {
    alert("Please Open Transcript Page first");
    return;
  }

  // Grade-select values for "no grade", "S" and "U". None of them count towards GPA.
  const NONE = -1;
  const S_GRADE = -2;
  const U_GRADE = -3;
  const isGraded = (value) => value !== NONE && value !== S_GRADE && value !== U_GRADE;

  // Column positions (1-based, for :nth-child) in a transcript row.
  const COL_COURSE_NAME = 2;
  const COL_CREDITS = 4;
  const COL_GRADE = 5;

  const GRADE_POINTS = {
    "A+": 4, A: 4, "A-": 3.67,
    "B+": 3.33, B: 3, "B-": 2.67,
    "C+": 2.33, C: 2, "C-": 1.67,
    "D+": 1.33, D: 1, F: 0,
    S: S_GRADE, U: U_GRADE,
  };

  const SELECT_OPTIONS = [
    { value: NONE, label: "-", grades: [] },
    { value: 4, label: "A/A+", grades: ["A+", "A"] },
    { value: 3.67, label: "A-", grades: ["A-"] },
    { value: 3.33, label: "B+", grades: ["B+"] },
    { value: 3, label: "B", grades: ["B"] },
    { value: 2.67, label: "B-", grades: ["B-"] },
    { value: 2.33, label: "C+", grades: ["C+"] },
    { value: 2, label: "C", grades: ["C"] },
    { value: 1.67, label: "C-", grades: ["C-"] },
    { value: 1.33, label: "D+", grades: ["D+"] },
    { value: 1, label: "D", grades: ["D"] },
    { value: 0, label: "F", grades: ["F"] },
    { value: S_GRADE, label: "S", grades: ["S"] },
    { value: U_GRADE, label: "U", grades: ["U"] },
  ];

  const buildSelect = (currentGrade) => {
    const select = document.createElement("select");
    for (const { value, label, grades } of SELECT_OPTIONS) {
      const option = new Option(label, value, false, grades.includes(currentGrade));
      select.add(option);
    }
    return select;
  };

  const semesters = document.getElementsByClassName("col-md-6");
  if (semesters.length === 0) {
    alert("Could not find any semester on this page.");
    return;
  }

  const lastSemester = semesters[semesters.length - 1];
  if (lastSemester.dataset.jugaaduGpa) return; // already enabled

  const spans = lastSemester.querySelectorAll("span");
  const cgpaElem = spans[2];
  const sgpaElem = spans[3];
  if (!cgpaElem || !sgpaElem) {
    alert("Could not find the CGPA/SGPA fields on this page.");
    return;
  }
  lastSemester.dataset.jugaaduGpa = "true";

  // CGPA shown before any change, taken from the previous semester.
  let previousCgpa = 0;
  if (semesters.length > 1) {
    const previousSpans = semesters[semesters.length - 2].querySelectorAll("span");
    previousCgpa = parseFloat(previousSpans[2]?.innerText.split(":")[1]) || 0;
  }

  const gradeCellOf = (row) => row.querySelector(`td:nth-child(${COL_GRADE})`);
  const selects = [];

  for (const row of lastSemester.querySelectorAll("tbody > tr")) {
    const gradeCell = gradeCellOf(row);
    if (!gradeCell) continue;
    const select = buildSelect(gradeCell.innerText.trim());
    gradeCell.replaceChildren(select);
    selects.push(select);
  }

  const creditsOf = (row) => parseInt(row.querySelector(`td:nth-child(${COL_CREDITS})`).innerText, 10);

  const gradeValueOf = (gradeCell) => {
    const select = gradeCell.querySelector("select");
    if (select) return parseFloat(select.value);
    return GRADE_POINTS[gradeCell.innerText.trim()] ?? NONE;
  };

  const updateGradeDisplay = (select) => {
    const display = select.parentElement.nextElementSibling;
    const value = parseFloat(select.value);
    if (isGraded(value)) {
      display.innerText = select.value;
      display.style.fontWeight = "bold";
    } else {
      display.innerText = value === S_GRADE ? "S" : value === U_GRADE ? "U" : "-";
      display.style.fontWeight = "normal";
    }
  };

  const update = () => {
    // Latest attempt of each course across all semesters (retakes overwrite earlier grades).
    const latestByCourse = new Map();
    for (const semester of semesters) {
      for (const row of semester.querySelectorAll("tbody > tr")) {
        const gradeCell = gradeCellOf(row);
        const nameCell = row.querySelector(`td:nth-child(${COL_COURSE_NAME})`);
        if (!gradeCell || !nameCell) continue;

        const gradeValue = gradeValueOf(gradeCell);
        if (!isGraded(gradeValue)) continue;

        latestByCourse.set(nameCell.innerText.trim(), {
          credits: creditsOf(row),
          gradeValue,
        });
      }
    }

    let cgpaCredits = 0;
    let cgpaPoints = 0;
    for (const { credits, gradeValue } of latestByCourse.values()) {
      cgpaCredits += credits;
      cgpaPoints += credits * gradeValue;
    }

    selects.forEach(updateGradeDisplay);

    if (cgpaCredits === 0) {
      cgpaElem.textContent = `CGPA: ${previousCgpa.toFixed(2)}`;
      sgpaElem.textContent = "SGPA: 0";
      return;
    }

    let sgpaCredits = 0;
    let sgpaPoints = 0;
    for (const select of selects) {
      const value = parseFloat(select.value);
      if (!isGraded(value)) continue;
      const credits = creditsOf(select.closest("tr"));
      sgpaCredits += credits;
      sgpaPoints += credits * value;
    }

    const sgpa = sgpaCredits > 0 ? sgpaPoints / sgpaCredits : 0;
    cgpaElem.textContent = `CGPA: ${(cgpaPoints / cgpaCredits).toFixed(2)}`;
    sgpaElem.textContent = `SGPA: ${sgpa.toFixed(2)}`;
    cgpaElem.style.fontWeight = "bold";
    sgpaElem.style.fontWeight = "bold";
  };

  selects.forEach((select) => select.addEventListener("change", update));
  update();
}

function feeCalculatorMainFunction() {
  if (!window.location.href.includes("Student/TentativeStudyPlan")) {
    alert("Please Open Tentative Study Plan Page first");
    return;
  }

  const FEE_PER_CREDIT = 11000;
  const COL_CREDITS = 2; // 0-based index into a row's cells
  const COL_TYPE = 3;

  const candidates = Array.from(document.querySelectorAll("h3, h4, h5, div, span")).filter(
    (el) => el.textContent.trim().startsWith("Semester No.")
  );
  // Skip wrappers that merely contain another matching heading.
  const headings = candidates.filter(
    (el) => !candidates.some((other) => other !== el && el.contains(other))
  );

  if (headings.length === 0) {
    alert("Could not detect semester headings.");
    return;
  }

  for (const heading of headings) {
    if (heading.dataset.feeInjected) continue;

    let table = heading.nextElementSibling;
    while (table && table.tagName !== "TABLE") {
      table = table.nextElementSibling;
    }
    if (!table) continue;

    let semesterCredits = 0;
    for (const row of table.querySelectorAll("tbody tr")) {
      const cells = row.querySelectorAll("td");
      if (cells.length <= COL_TYPE) continue;

      const credits = Number(cells[COL_CREDITS].textContent.trim());
      const type = cells[COL_TYPE].textContent.trim().toLowerCase();
      if (type === "non credit" || isNaN(credits)) continue;

      semesterCredits += credits;
    }

    const feeSpan = document.createElement("span");
    feeSpan.textContent = ` — Fee: Rs. ${(semesterCredits * FEE_PER_CREDIT).toLocaleString()}`;
    feeSpan.style.marginLeft = "10px";
    feeSpan.style.fontWeight = "600";
    feeSpan.style.color = "#0ccccc";

    heading.appendChild(feeSpan);
    heading.dataset.feeInjected = "true";
  }
}

async function admitCardMainFunction(cardType) {
  if (!["Sessional-I", "Sessional-II", "Final"].includes(cardType)) return;

  const resp = await fetch(
    `https://flexstudent.nu.edu.pk/Student/AdmitCardByRollNo?cardtype=${cardType}&type=pdf`,
    { method: "POST" }
  );
  if (!resp.ok) {
    alert(`Could not fetch the admit card (HTTP ${resp.status}).`);
    return;
  }

  const url = URL.createObjectURL(await resp.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = `Admit_Card_${cardType}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
