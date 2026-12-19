// Top-level bindings use `var` on purpose: this file can be injected twice into one page
// (userscript + popup fallback), and `const`/`let` would throw "already declared" the second time.
var DEFAULT_FEE_PER_CREDIT = 12000;
var SAF = 2500; // semester activity fee, Rs.

// Grade values that are not grade points.
var GRADE_NONE = -1;
var GRADE_S = -2;
var GRADE_U = -3;

var GRADE_MAP = {
  "A+": 4, A: 4, "A-": 3.67,
  "B+": 3.33, B: 3, "B-": 2.67,
  "C+": 2.33, C: 2, "C-": 1.67,
  "D+": 1.33, D: 1, F: 0, FA: 0,
  S: GRADE_S, U: GRADE_U
};
