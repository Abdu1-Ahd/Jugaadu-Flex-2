<div align="center">

<img src="favicon.png" width="96" alt="Jugaadu Flex logo">

# Jugaadu Flex

**FlexStudent, but with the missing parts filled in.**

![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4?logo=googlechrome&logoColor=white)
![Version](https://img.shields.io/badge/version-3.3.0-00adef)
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

1. Get the **`v3.0` branch** (the repository's default branch is an older version without these features):
   - [download the `v3.0` ZIP](https://github.com/Abdu1-Ahd/Jugaadu-Flex-2/archive/refs/heads/v3.0.zip) and unzip it, or
   - `git clone -b v3.0 https://github.com/Abdu1-Ahd/Jugaadu-Flex-2.git`
2. Open `chrome://extensions/`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the project folder (the one containing `manifest.json`).
5. Open the extension's **Details** page and turn on **Allow User Scripts** (Chrome 138+; on older versions Developer mode is enough). This is what lets updates install silently.
6. Pin the extension, then log in to [FlexStudent](https://flexstudent.nu.edu.pk).

Page-load enhancements need **Auto-run** to be on.

### 🔄 Updates

Once installed, the extension keeps itself current without the Chrome Web Store. Every few hours (and when you open the popup) it checks `update.json` in this repository. If there is a new release it downloads the page scripts, styles and popup, verifies their SHA-256 hashes, and uses them from the next page load. No reload or reinstall.

- Only changes to `manifest.json`, `background.js` or the popup shell need a manual reload. The popup tells you when that is the case.
- If **Allow User Scripts** is off, the extension still works using the bundled files, and the popup reminds you to turn it on.
- Updates are pinned to a commit, so a bad release is rolled back by reverting `update.json`.

## ✨ Features

### 🎛️ The popup

- **Auto-run** (on by default) enhances supported pages as soon as they load. Turn it off to run tools manually.
- The tool for your current page is highlighted. **Jump to another page** takes you to the others.
- Off FlexStudent, it shows a shortcut to open the portal.

<div align="center">
<img width="340" alt="Popup with the page list expanded" src="docs/popup-expanded.png">
</div>

### 📊 Marks

Open `/Student/StudentMarks`. Every course gets its **Grand Total Marks** row filled in, plus an **Overview** table (obtained marks, class average, total marks). Card totals that Flex cuts down to a whole number are rebuilt from the rows. Each section card gets its class figures filled in, and a card with a best-of rule says so in its title, for example **(Best 3 of 4)**.

Until Flex publishes a final, the **Final Exam** card (added if the course has none) takes your own obtained and total marks. It is worth whatever the other cards leave of 100, and counts only once both are filled in. The Overview then marks the class average **before final**. What you type stays in this browser, saved under your roll number, so another student signing in here sees only their own. If the roll number can't be read, the card says **Not saved**.

> [!NOTE]
> Your own totals come straight from your marks. Class **average, minimum and maximum** are *estimates* built from the per-assessment statistics on the page, because other students' data isn't available. A **\*** after a class figure means Flex has not published everything it is built from.

### 🗓️ Attendance

Open `/Student/StudentAttendance` for one table covering every course: total classes, absents and attendance %. Courses **below 80%** are highlighted. **2 Lates = 1 Absent**, and holidays are ignored.

### 🎓 What-if GPA

Open `/Student/Transcript`.

- Grade dropdowns appear on your latest semester. SGPA, CGPA and credits update as you pick.
- Retaken courses count only the latest grade.
- Toolbar: **Single / Two Columns**, **Export CSV**, **Reset**.

<div align="center">
<img width="600" alt="Transcript with grade dropdowns, updated SGPA and CGPA, and the toolbar" src="docs/gpa.png">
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

- Talks only to `flexstudent.nu.edu.pk` (using your existing session), `www.nu.edu.pk` (fee rate) and GitHub (`raw.githubusercontent.com`, with `cdn.jsdelivr.net` as a backup) to check for updates every few hours. Update checks send no personal data. No analytics, no other third-party servers.
- Stores settings and caches locally in `chrome.storage.local`: auto-run, feedback choice, fee rate, degree level, completed/in-progress course codes and the final exam marks you typed (by roll number).
- While a FlexStudent tab is open, it reloads that page in the background every 10 minutes so that you are not signed out for being idle. This happens even with Auto-run off. It stops once you are signed out. On a shared computer, sign out when you are done.
- Does not run on login pages.

| Permission | Why |
|---|---|
| `scripting` | Run tools in your FlexStudent tab |
| `storage` | Remember settings and caches |
| `userScripts` | Run the downloaded, hash-verified page scripts |
| `alarms` | Check for updates every few hours |
| Host access | FlexStudent pages, the public fee structure, and `raw.githubusercontent.com` / `cdn.jsdelivr.net` for updates |

## 🛠️ Development

```text
manifest.json         Extension config (MV3)
background.js         Service worker: update checks and script registration
updater-core.js       Update rules (version/hash checks), unit tested
userscript-shim.js    chrome.* bridge for the user-script world
popup.html            Popup shell: banner + sandboxed frame
popup-shell.js        Shell that serves chrome.* to the sandboxed UI
sandbox.html, sandbox-boot.js, sandbox-bridge.js   Sandboxed popup host
--- silently updated files (listed in update.json) ---
content.js            Page enhancements and calculations (generated from src/content/)
popup-ui.html         Popup UI
popup.js              Popup logic and fee fetcher
shared.css, styles.css  Design tokens and page styles
--- ---
src/content/          Sources of content.js, one module per page tool
update.json           Current release (commit + file hashes)
scripts/              build.js (content.js), release.js (update.json), CI checks
tests/                Unit tests, page tests on synthetic fixtures, updater end-to-end test
docs/                 README screenshots
.github/              CI, code owners, issue and PR templates
```

`content.js` is built from `src/content/`. Edit the sources, then run `npm run build` and commit both. Users never need a build step.

```bash
npm run build       # src/content/*.js -> content.js
npm test            # unit tests (Node.js only, nothing to install)
npm run check       # content.js is current, README version matches manifest.json, files parse
```

Browser tests need Playwright (`npm ci`):

```bash
npm run test:dom    # page enhancers on synthetic pages (tests/fixtures)
npm run test:e2e    # the silent updater in a real Chrome
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for details. CI runs all of this on every pull request.

After editing the shell files, click reload on the extension in `chrome://extensions/`. Edits to the silently updated files only show up locally after a reload too, unless you publish them as below.

### Publishing a silent update

1. Commit your changes to `src/content/` and the rebuilt `content.js` (`npm run build`), `popup.js`, `popup-ui.html`, `shared.css` or `styles.css`, and push.
2. Run `node scripts/release.js`. It pins the current commit and the file hashes in `update.json`. It refuses to run if that commit isn't on GitHub yet.
3. Commit `update.json` and push to `v3.0`. Installed extensions pick it up within a few hours.

Rules of thumb:

- **Shell files** (`manifest.json`, `background.js`, `updater-core.js`, `userscript-shim.js`, `popup.html`, `popup-shell.js`, `sandbox*.js/html`) can't be updated silently. If you change one, bump `version` in `manifest.json` before releasing. Older installs then show an "update available" banner. Pass `--compatible` if the new payload still works on the old shell; otherwise older installs hold back until they reload.
- **New files** (images, extra scripts) aren't part of the silent update. Only the five listed files are. Adding one needs a shell update.
- **Roll back** by reverting `update.json`; installs switch to the older commit at their next check. `"disabled": true` only pauses new updates and doesn't undo a bad one.
- **Moving the branch:** set `"movedTo": "<new-branch>"` in `update.json` before retiring the old branch, so installed copies follow.
- **Developing locally:** set `jfSource` to `{ "paused": true }` in the extension's storage (service worker console: `chrome.storage.local.set({ jfSource: { paused: true } })`). The extension then keeps the bundled files and your edits show after a reload.

Anyone who can push to `v3.0` can change the code that runs for every user, so keep two-factor authentication on and protect the branch. See [SECURITY.md](SECURITY.md).

## 🤝 Contributing

Contributions and recommendations are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md), keep the extension dependency-free and make sure the tests pass.

## ⚠️ Disclaimer

This code is provided for educational purposes only. It is not intended to be used for malicious purposes or to gain unauthorized access to any system. This is an unofficial project, not affiliated with FAST-NUCES. The author takes no responsibility for any misuse of the code. Use at your own risk.

---

<div align="center">

Made with ♥ by <a href="https://fahad.secpose.com">Fahad Sheikh</a> &amp; <a href="https://github.com/Abdu1-Ahd">Abdul Ahad</a>

</div>
