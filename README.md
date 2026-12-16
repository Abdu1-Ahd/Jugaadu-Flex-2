<div align="center">

<img src="favicon.png" width="96" alt="Jugaadu Flex logo">

# Jugaadu Flex 3.0

**FlexStudent, but with the missing parts filled in.**

![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4?logo=googlechrome&logoColor=white)
![Version](https://img.shields.io/badge/version-3.0.0-00adef)
![Vanilla JS](https://img.shields.io/badge/vanilla-JS-F7DF1E?logo=javascript&logoColor=black)
![Dependencies](https://img.shields.io/badge/dependencies-0-A1C83C)

Grand totals · Attendance overview · What-if GPA · Fee projection · Feedback autofill · Admit cards

[Install](#-install) · [Features](#-features) · [Privacy](#-privacy--permissions) · [Development](#-development)

<img width="340" alt="Jugaadu Flex popup with Auto-run toggle and admit card download" src="docs/popup.png">

</div>

---

## ⚡ At a glance

| FlexStudent page | What you get | Runs on page load |
|---|---|:-:|
| Marks | Grand totals per course + all-courses overview | ✅ |
| Attendance | All-courses overview with 80% warnings | ✅ |
| Transcript | What-if GPA calculator + CSV export | ✅ |
| Tentative Study Plan | Semester fees + degree fee projection | ✅ |
| Course Feedback | One-click fill, single or all pending | Quick Fill bar |
| Any FlexStudent page | Admit card PDF download (from the popup) | — |
| Grade Report | Colour legend | ✅ |
| Challan | Unpaid alert + collapsible payment instructions | ✅ |
| Course Registration | Instant search filter | ✅ |
| Consolidated Fee Report | Due / Paid / Balance totals | ✅ |

## 🚀 Install

No build step, no dependencies. Just Chrome (or another Chromium browser).

1. Clone this repository, or download the ZIP and unzip it.
2. Open `chrome://extensions/`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the project folder (the one containing `manifest.json`).
5. Pin the extension, then log in to [FlexStudent](https://flexstudent.nu.edu.pk).

Page-load enhancements need **Auto-run** to be on.

## ✨ Features

### 🎛️ The popup

- **Auto-run** (on by default) enhances supported pages as soon as they load. Turn it off to run tools manually.
- The tool for your current page is highlighted. **Jump to another page** takes you to the others.
- Off FlexStudent, it shows a shortcut to open the portal.

<div align="center">
<img width="340" alt="Popup with the page list expanded" src="docs/popup-expanded.png">
</div>

### 📊 Marks

Open `/Student/StudentMarks`. Every course gets its **Grand Total Marks** row filled in, plus an **Overview** table (obtained, class average, graded weightage). Best-of rules are applied by percentage.

> [!NOTE]
> Your own totals come straight from your marks. Class **average, minimum and maximum** are *estimates* built from the per-assessment statistics on the page, because other students' data isn't available.

### 🗓️ Attendance

Open `/Student/StudentAttendance` for one table covering every course: total classes, absents and attendance %. Courses **below 80%** are highlighted. **2 Lates = 1 Absent**, and holidays are ignored.

### 🎓 What-if GPA

Open `/Student/Transcript`.

- Grade dropdowns appear on your latest semester. SGPA, CGPA and credits update as you pick.
- Retaken courses count only the latest grade.
- Toolbar: **Single / Two Columns**, **Export CSV**, **Reset**.

<div align="center">
<img alt="GPA calculator" src="https://github.com/fahadsheikh003/Jugaadu-Flex-2.0/assets/87650614/2f3f1407-7284-41d4-8fb3-fb6735b6cb98">
</div>

### 💰 Study plan & fees

Open `/Student/TentativeStudyPlan`.

- Each semester table gets **Tuition**, **SAF (Rs. 2,500)** and **Semester Fee** rows. Non-credit courses are not counted.
- The popup fetches the live per-credit rate from [nu.edu.pk](https://www.nu.edu.pk/Admissions/FeeStructure) and caches it for 7 days. Use ↻ to refresh. If no rate has been fetched, Rs. 12,000 is used.
- Visit your **Transcript** first (with the GPA calculator running) to also get **Done / Active** badges, a **Degree Fee Projection** table with remaining credits and estimated remaining tuition.

<div align="center">
<img width="600" alt="Semester table with Active badges and fee rows" src="docs/study-plan-fees.png">
</div>

### 📝 Course feedback

Options: Strongly Agree, Agree, Uncertain, Dissatisfied, Strongly Disagree, Randomize.

| Where you are | What happens |
|---|---|
| One course form (`/Student/FeedBackQuestions`) | Fills the answers and scrolls to **Submit**. You submit it yourself. |
| Pending list (`/Student/CourseFeedback`) | Fills **and submits** every pending course. |

- On a single form your choice is remembered. With Auto-run on, the next one is pre-filled. **Stop pre-fill** turns this off.
- With Auto-run on, the form also gets a **Quick Fill** bar.

> [!WARNING]
> Bulk mode really submits your feedback. The popup asks for a second click to confirm.

### 🪪 Admit card

From any FlexStudent page, click **Download Admit Card** in the popup (the Print Admit Card page also gets **Download PDF** and **Print** buttons). Flex issues one card for the active exam, saved as `<roll number>_AdmitCard.pdf`.

### 🧩 Small fixes

Compact sidebar, no more topbar overlap on narrow windows, a fixed double-arrow semester dropdown and unclipped Grade Report badges.

## 🔒 Privacy & permissions

- Talks only to `flexstudent.nu.edu.pk` (using your existing session) and `www.nu.edu.pk` (fee rate). No analytics, no third-party servers.
- Stores settings and caches locally in `chrome.storage.local`: auto-run, feedback choice, fee rate, degree level and completed/in-progress course codes.
- Does not run on login pages.

| Permission | Why |
|---|---|
| `scripting` | Run tools in your FlexStudent tab |
| `storage` | Remember settings and caches |
| Host access | FlexStudent pages and the public fee structure |

## 🛠️ Development

```text
manifest.json         Extension config (MV3)
content.js            Page enhancements and calculations
popup.html, popup.js  Popup UI and fee fetcher
shared.css            Design tokens and shared components
styles.css            Styles injected into FlexStudent
tests/logic.test.js   Unit tests
docs/                 README screenshots
```

Run the tests (Node.js, nothing to install):

```bash
node --test tests/logic.test.js
```

After editing, click reload on the extension in `chrome://extensions/` and refresh the FlexStudent tab.

## 🤝 Contributing

Contributions and recommendations are welcome. Please keep it dependency-free and make sure the tests pass.

## ⚠️ Disclaimer

This code is provided for educational purposes only. It is not intended to be used for malicious purposes or to gain unauthorized access to any system. This is an unofficial project, not affiliated with FAST-NUCES. The author takes no responsibility for any misuse of the code. Use at your own risk.

---

<div align="center">

Made with ♥ by <a href="https://fahad.secpose.com">Fahad Sheikh</a> &amp; <a href="https://github.com/Abdu1-Ahd">Abdul Ahad</a>

</div>
