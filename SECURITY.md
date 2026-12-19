# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use GitHub's
[private vulnerability reporting](../../security/advisories/new) on this repository, or contact the maintainers directly.

## How updates are trusted

Installed copies download the page scripts, styles and popup UI from this repository and run them in the browser
on FlexStudent. Each download is checked against the SHA-256 hashes in `update.json`, and files are fetched from
a pinned commit. That protects against a corrupted or swapped download, including from the jsDelivr mirror.

It does **not** protect against someone who can push to the `v3.0` branch: they can publish a new `update.json`
with matching hashes. Anyone with write access to this repository can therefore change the code that runs for every user.

Maintainers should:

- turn on two-factor authentication for every account with write access,
- protect `v3.0` (require pull requests, passing CI and code owner review; see `.github/CODEOWNERS`),
- keep the number of people with write access small.

## What the extension can reach

Only `flexstudent.nu.edu.pk` (your own session), `www.nu.edu.pk` (public fee table), and `raw.githubusercontent.com`
with `cdn.jsdelivr.net` (update checks). It sends no analytics and no personal data.
