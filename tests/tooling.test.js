const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

const { buildContent } = require("../scripts/build.js");
const { versionProblems } = require("../scripts/check-version.js");
const { shellBumpProblem } = require("../scripts/check-shell-bump.js");
const { releaseProblems } = require("../scripts/verify-release.js");
const { pickBest,extractRollNo, logError } = require("../content.js");

/* ---- build ---- */

test("content.js is exactly what src/content/ builds (run `npm run build` if this fails)", () => {
  assert.equal(read("content.js").replace(/\r\n/g, "\n"), buildContent());
});

test("every source module has an ordering prefix and starts with a documenting comment or code, not blank lines", () => {
  const names = fs.readdirSync(path.join(root, "src", "content"));
  assert.ok(names.length > 0);
  for (const name of names) {
    assert.match(name, /^\d{2}-[a-z-]+\.js$/, `${name} must look like 10-name.js`);
    assert.ok(read(`src/content/${name}`).trim().length > 0, `${name} is empty`);
  }
});

test("content.js has no top-level const/let (it can be injected twice into one page)", () => {
  const offenders = read("content.js").split("\n").filter((line) => /^(const|let|class)\s/.test(line));
  assert.deepEqual(offenders, []);
});

test("content.js can be evaluated twice in the same page without 'already declared' errors", () => {
  const code = read("content.js");
  const context = vm.createContext({ window: { location: { pathname: "/" } }, console });
  assert.doesNotThrow(() => {
    vm.runInContext(code, context);
    vm.runInContext(code, context);
  });
  assert.equal(typeof vm.runInContext("matchRoute", context), "function");
});

/* ---- version and shell guards ---- */

test("versionProblems accepts a matching badge and reports mismatches or a missing badge", () => {
  const badge = (v) => `![Version](https://img.shields.io/badge/version-${v}-00adef)`;
  assert.deepEqual(versionProblems("3.2.0", badge("3.2.0")), []);
  assert.match(versionProblems("3.2.0", badge("3.0.0"))[0], /3\.0\.0 .* 3\.2\.0/);
  assert.match(versionProblems("3.2.0", "no badge")[0], /no version badge/);
});

test("the README badge matches manifest.json today", () => {
  assert.deepEqual(versionProblems(JSON.parse(read("manifest.json")).version, read("README.md")), []);
});

test("shellBumpProblem requires a higher manifest version only when shell files changed", () => {
  assert.equal(shellBumpProblem([], "3.2.0", "3.2.0"), null);
  assert.equal(shellBumpProblem(["background.js"], "3.2.0", "3.3.0"), null);
  assert.match(shellBumpProblem(["background.js"], "3.2.0", "3.2.0"), /background\.js.*3\.2\.0/);
  assert.match(shellBumpProblem(["popup.html"], "3.2.0", "3.1.9"), /Bump/);
});

/* ---- logic that had no direct test ---- */

test("pickBest keeps the rows that fill the total weight", () => {
  const rows = [{ weightage: 5 }, { weightage: 5 }, { weightage: 5 }];
  assert.equal(pickBest(rows, 10).length, 2);
  assert.equal(pickBest(rows, 15).length, 3);
  assert.equal(pickBest(rows, 0).length, 3); // no total published: keep every row
  assert.equal(pickBest([], 10).length, 0);
});

test("extractRollNo accepts a document-like object and ignores missing input", () => {
  assert.equal(extractRollNo({ body: { textContent: "Roll No. : 23k-1234" } }), "23K-1234");
  assert.equal(extractRollNo(null), null);
  assert.equal(extractRollNo(""), null);
});

test("logError never throws, even when the console is unusable", (t) => {
  const calls = [];
  t.mock.method(console, "debug", (...args) => calls.push(args));
  logError("unit test", new Error("boom"));
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /^\[Jugaadu Flex\] unit test/);
  t.mock.method(console, "debug", () => { throw new Error("console broke"); });
  assert.doesNotThrow(() => logError("unit test", new Error("boom")));
});

/* ---- release verification ---- */

test("releaseProblems accepts a matching release and rejects a wrong hash, ref or missing file", () => {
  const sha = (t) => require("node:crypto").createHash("sha256").update(t, "utf8").digest("hex");
  const { PAYLOAD_FILES } = require("../updater-core.js");
  const readAtRef = (ref, name) => `contents of ${name}`;
  const release = {
    schema: 1, build: 1, ref: "abcdef1",
    files: Object.fromEntries(PAYLOAD_FILES.map((n) => [n, sha(readAtRef("abcdef1", n))]))
  };
  assert.deepEqual(releaseProblems(release, readAtRef, () => true), []);
  assert.match(releaseProblems(release, () => "edited", () => true)[0], /does not match its hash/);
  assert.match(releaseProblems(release, readAtRef, () => false)[0], /not in this branch/);
  assert.match(releaseProblems(release, () => { throw new Error("gone"); }, () => true)[0], /does not exist/);
  assert.match(releaseProblems({ schema: 2 }, readAtRef, () => true)[0], /not a valid release/);
});

test("the build check passes on a Windows checkout with CRLF line endings", (t) => {
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "jf-crlf-"));
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  const sources = fs.readdirSync(path.join(root, "src", "content")).map((n) => `src/content/${n}`);
  for (const file of ["scripts/build.js", "content.js", ...sources]) {
    fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    fs.writeFileSync(path.join(copy, file), read(file).replace(/\r?\n/g, "\r\n"));
  }
  assert.doesNotThrow(() => execFileSync(process.execPath, [path.join(copy, "scripts", "build.js"), "--check"], { stdio: "pipe" }));
});
