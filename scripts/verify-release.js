#!/usr/bin/env node
/*
 * Checks that the published release (update.json) is one installed copies can actually apply:
 * the pinned commit is part of this branch, and every hash matches that file at that commit.
 * Code that is newer than the release is fine; it simply has not been released yet.
 */
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { PAYLOAD_FILES, parseUpdateInfo } = require("../updater-core.js");

const root = path.join(__dirname, "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe", maxBuffer: 16 * 1024 * 1024 });

/** Problems found, as readable strings. `readAtRef` and `isInHistory` are passed in so tests need no repository. */
function releaseProblems(raw, readAtRef, isInHistory) {
  const info = parseUpdateInfo(raw);
  if (!info) return ["update.json is not a valid release: installed copies would reject it."];
  if (!isInHistory(info.ref)) return [`update.json pins ${info.ref.slice(0, 7)}, which is not in this branch's history.`];
  const problems = [];
  for (const name of PAYLOAD_FILES) {
    let text;
    try {
      text = readAtRef(info.ref, name);
    } catch {
      problems.push(`${name} does not exist at ${info.ref.slice(0, 7)}.`);
      continue;
    }
    const hash = crypto.createHash("sha256").update(text, "utf8").digest("hex");
    if (hash !== info.files[name]) problems.push(`${name} does not match its hash at ${info.ref.slice(0, 7)}: installs would refuse this release.`);
  }
  return problems;
}

function isInHistory(ref) {
  try {
    git("merge-base", "--is-ancestor", ref, "HEAD");
    return true;
  } catch {
    return false;
  }
}

if (require.main === module) {
  const raw = JSON.parse(fs.readFileSync(path.join(root, "update.json"), "utf8"));
  const problems = releaseProblems(raw, (ref, name) => git("show", `${ref}:${name}`), isInHistory);
  if (problems.length) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
  console.log(`update.json build ${raw.build} matches commit ${raw.ref.slice(0, 7)}.`);
}

module.exports = { releaseProblems };
