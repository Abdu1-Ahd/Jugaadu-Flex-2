#!/usr/bin/env node
/*
 * Publish a silent update.
 *
 *   1. Commit your changes to content.js / popup.js / popup-ui.html / shared.css / styles.css.
 *   2. git push                          (the release pins this commit, and GitHub must have it)
 *   3. node scripts/release.js           -> writes update.json (pins the current commit and file hashes)
 *   4. git add update.json && git commit && git push
 *
 * Installed extensions pick up update.json within a few hours. To roll back, revert update.json.
 *
 * If shell files changed since the last release (manifest, background, bridge, popup shell...) bump "version" in
 * manifest.json first. Add --compatible when the new payload still works on the older shell.
 * `--check` exits non-zero if update.json does not match the committed files.
 */
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const { PAYLOAD_FILES, SHELL_FILES, BRANCH, planShellVersion } = require("../updater-core.js");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
const sha256 = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

const dirty = git("status", "--porcelain", "--", ...PAYLOAD_FILES, "manifest.json").trim();
if (dirty) {
  console.error(`Commit these files first so the release pins exactly what you tested:\n${dirty}`);
  process.exit(1);
}

// content.js is generated from src/content/. Never pin a build that does not match its sources.
if (require("./build.js").buildContent() !== fs.readFileSync(path.join(root, "content.js"), "utf8")) {
  console.error("content.js is out of date with src/content/. Run `npm run build`, commit, then release.");
  process.exit(1);
}

const ref = git("rev-parse", "HEAD").trim();

if (!process.argv.includes("--check")) {
  // Installed copies download files from this exact commit, so GitHub must already have it.
  try { git("fetch", "--quiet", "origin"); } catch { console.error("Could not reach origin to verify the commit is pushed."); process.exit(1); }
  const remote = git("branch", "-r", "--contains", ref).trim();
  if (!remote) {
    console.error(`Commit ${ref.slice(0, 7)} is not on GitHub yet. Push it (git push), then run this again.`);
    process.exit(1);
  }
  if (!remote.split("\n").some((b) => b.trim() === `origin/${BRANCH}`)) {
    console.warn(`Warning: ${ref.slice(0, 7)} is not on origin/${BRANCH}; installed copies read update.json from ${BRANCH}.`);
  }
}
const manifest = JSON.parse(git("show", "HEAD:manifest.json"));
const files = Object.fromEntries(PAYLOAD_FILES.map((name) => [name, sha256(git("show", `HEAD:${name}`))]));

const file = path.join(root, "update.json");
const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { build: 0, files: {} };
const changed = PAYLOAD_FILES.some((name) => previous.files?.[name] !== files[name]);

// Did any shell file change since the last release? (Shell changes need a manual reload on installed copies.)
let shellChanged = false;
if (previous.ref) {
  try {
    shellChanged = git("diff", "--name-only", previous.ref, "HEAD", "--", ...SHELL_FILES).trim().length > 0;
  } catch {
    console.warn("Could not compare against the previous release commit; skipping the shell-change check.");
  }
}
const shellPlan = planShellVersion({ shellChanged, manifestVersion: manifest.version, previous, compatible: process.argv.includes("--compatible") });
if (shellPlan.error) {
  console.error(shellPlan.error);
  process.exit(1);
}

const next = {
  schema: 1,
  build: changed ? (previous.build || 0) + 1 : previous.build,
  ref,
  shellVersion: manifest.version,
  minShellVersion: shellPlan.minShellVersion,
  disabled: false,
  notes: previous.notes || "",
  files
};

if (process.argv.includes("--check")) {
  const same = PAYLOAD_FILES.every((name) => previous.files?.[name] === files[name]);
  console.log(same ? "update.json matches the committed files." : "update.json is out of date: run node scripts/release.js");
  process.exit(same ? 0 : 1);
}

fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
console.log(`update.json: build ${next.build}, ref ${ref.slice(0, 7)}, shell ${next.shellVersion}`);
