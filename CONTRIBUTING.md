# Contributing

Thanks for helping. The project is dependency-free for users; the tooling below is for contributors only.

## Setup

```bash
git clone <your fork> && cd Jugaadu-Flex-2
npm ci                 # only needed for the browser tests (Playwright)
```

Load the folder with **Load unpacked** on `chrome://extensions/` (see the README).

## Where the code lives

`content.js` is **generated**. Edit the modules in `src/content/` and rebuild:

```bash
npm run build          # src/content/*.js -> content.js (committed, so users need no build)
```

Modules are joined in filename order, so keep the numeric prefixes: `00` constants, `05` logging, `10` pure calculations,
`20` DOM helpers, `25` storage, `3x` one file per page tool, `40` small page fixes, `90` routing and start-up, `99` test exports.
Top-level names must be `var` or `function` (never `const`/`let`): the script can be injected twice into one page, and
a test enforces this.

## Checks

```bash
npm test               # unit tests (no install needed)
npm run check          # content.js is up to date, README version matches manifest.json, every file parses
npm run test:dom       # page enhancers on synthetic pages in tests/fixtures (Playwright)
npm run test:e2e       # the silent updater in a real Chrome (Playwright, takes about a minute)
```

CI runs all of these on every pull request. If FlexStudent changes its markup, update the matching fixture first.

## Shell files and releases

Some files cannot be updated silently: `manifest.json`, `background.js`, `updater-core.js`, `userscript-shim.js`,
`popup.html`, `popup-shell.js`, `sandbox.html`, `sandbox-boot.js`, `sandbox-bridge.js`. If you change one, bump `version`
in `manifest.json` (CI checks this), because installed copies then ask users to reload the extension.

Only a maintainer publishes a silent update. After merging to `v3.0`, run `node scripts/release.js` and push `update.json`
(see "Publishing a silent update" in the README). Please do not run it in a pull request.
