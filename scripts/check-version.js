#!/usr/bin/env node
/* Fails if the version shown in the README badge differs from manifest.json (the single source of truth). */
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

/** Problems found, as readable strings. Exported so the tests can exercise it without touching the disk. */
function versionProblems(manifestVersion, readme) {
  const problems = [];
  const badge = /img\.shields\.io\/badge\/version-(\d+(?:\.\d+)*)-/.exec(readme);
  if (!badge) problems.push("README.md has no version badge (expected img.shields.io/badge/version-X.Y.Z-...).");
  else if (badge[1] !== manifestVersion) problems.push(`README badge says ${badge[1]} but manifest.json says ${manifestVersion}.`);
  return problems;
}

if (require.main === module) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const problems = versionProblems(manifest.version, fs.readFileSync(path.join(root, "README.md"), "utf8"));
  if (problems.length) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
  console.log(`Version ${manifest.version} is consistent.`);
}

module.exports = { versionProblems };
