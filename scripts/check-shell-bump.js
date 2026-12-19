#!/usr/bin/env node
/*
 * Shell files cannot be updated silently, so changing one needs a higher "version" in manifest.json.
 * Usage: node scripts/check-shell-bump.js <base-ref>      (CI passes the pull request's base branch)
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { SHELL_FILES, compareVersions } = require("../updater-core.js");

const root = path.join(__dirname, "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

/** Null when fine, otherwise a message. `changed` lists the shell files that differ from the base. */
function shellBumpProblem(changed, baseVersion, headVersion) {
  if (!changed.length) return null;
  if (compareVersions(headVersion, baseVersion) > 0) return null;
  return `Shell files changed (${changed.join(", ")}) but manifest.json is still at ${headVersion}. Bump "version" above ${baseVersion}.`;
}

if (require.main === module) {
  const base = process.argv[2];
  if (!base) {
    console.error("Usage: node scripts/check-shell-bump.js <base-ref>");
    process.exit(2);
  }
  const changed = git("diff", "--name-only", `${base}...HEAD`, "--", ...SHELL_FILES).split("\n").filter(Boolean);
  const baseVersion = JSON.parse(git("show", `${base}:manifest.json`)).version;
  const headVersion = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")).version;
  const problem = shellBumpProblem(changed, baseVersion, headVersion);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  console.log(changed.length ? `Shell files changed and version bumped (${baseVersion} -> ${headVersion}).` : "No shell files changed.");
}

module.exports = { shellBumpProblem };
