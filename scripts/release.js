#!/usr/bin/env node
/*
 * Publish a silent update.
 *
 *   1. Commit your changes to content.js / popup.js / popup-ui.html / shared.css / styles.css.
 *   2. node scripts/release.js           -> writes update.json (pins the current commit and file hashes)
 *   3. git add update.json && git commit && git push
 *
 * Installed extensions pick up update.json within a few hours. To roll back, revert update.json.
 * `--check` exits non-zero if update.json does not match the committed files.
 */
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const { PAYLOAD_FILES } = require("../updater-core.js");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
const sha256 = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

const dirty = git("status", "--porcelain", "--", ...PAYLOAD_FILES, "manifest.json").trim();
if (dirty) {
  console.error(`Commit these files first so the release pins exactly what you tested:\n${dirty}`);
  process.exit(1);
}

const ref = git("rev-parse", "HEAD").trim();
const manifest = JSON.parse(git("show", "HEAD:manifest.json"));
const files = Object.fromEntries(PAYLOAD_FILES.map((name) => [name, sha256(git("show", `HEAD:${name}`))]));

const file = path.join(root, "update.json");
const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { build: 0, files: {} };
const changed = PAYLOAD_FILES.some((name) => previous.files?.[name] !== files[name]);

const next = {
  schema: 1,
  build: changed ? (previous.build || 0) + 1 : previous.build,
  ref,
  shellVersion: manifest.version,
  minShellVersion: previous.minShellVersion || manifest.version,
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
