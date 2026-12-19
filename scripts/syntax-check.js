#!/usr/bin/env node
/* Parses every JavaScript file in the repo (without running it) so a typo fails fast, and checks JSON files too. */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "*.js", "*.json"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
let failed = 0;
for (const file of files) {
  try {
    if (file.endsWith(".json")) JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
    else execFileSync(process.execPath, ["--check", path.join(root, file)], { stdio: "pipe" });
  } catch (err) {
    failed++;
    const lines = String(err.stderr || err.message).trim().split("\n");
    console.error(`${file}: ${lines.find((l) => /Error/.test(l)) || lines[0]}`);
  }
}
if (failed) process.exit(1);
console.log(`Parsed ${files.length} files.`);
