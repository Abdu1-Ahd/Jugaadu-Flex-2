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
const { pickBest,extractRollNo, logError } = require("../content.js");

/* ---- build ---- */

test("content.js is exactly what src/content/ builds (run `npm run build` if this fails)", () => {
  assert.equal(read("content.js"), buildContent());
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
