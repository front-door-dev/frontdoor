# Landing page

`site/` is a static landing page (one HTML file, no build step), served at https://frontdoor.mykka.ai.

Preview: `npx serve site` (or open `index.html`).

## Hosting

GitHub Pages serves the `gh-pages` branch of the public repository. That branch holds `index.html`,
`privacy.html`, `benchmark.svg`, `CNAME` and an empty `.nojekyll`. To publish a change, copy the first four from here to that
branch and push it.

`benchmark.svg` is a copy of `docs/benchmark/report.svg`. When the benchmark changes, copy it again and update
the numbers on the page.

## Opening signups

The form is hidden, and the page says that signups open soon, until `<form id="signup" data-endpoint="…">` holds the
address of a Formspree form. `privacy.html` describes what is collected and by whom: keep it true when a service changes.
