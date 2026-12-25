# Landing page

`site/` is a static landing page (no build step), served at https://frontdoor.mykka.ai.

Preview: `npx serve site` (or open `index.html`).

## Hosting

GitHub Pages serves the `gh-pages` branch of the public repository (`front-door-dev/frontdoor`). That branch holds:

- `index.html`, `privacy.html`, `CNAME`, and an empty `.nojekyll`
- `demo.gif`, `benchmark.svg`, and `og.png` (`1200×630` social preview card)
- `llms.txt`, `robots.txt`, `sitemap.xml`
- `.well-known/ai-catalog.json` and `.well-known/frontdoor/manifest.json`

To publish a change, copy the `site/` contents (excluding `README.md`) to `gh-pages` and push.

`benchmark.svg` is a copy of `docs/benchmark/report.svg`, and `demo.gif` is a copy of `docs/benchmark/demo.gif`.

## Opening signups

The form stays hidden, and the page says that signups open soon, until `<form id="signup" data-endpoint="…">` holds the
address of a Formspree form. `privacy.html` describes what is collected and by whom: keep it true when a service changes.
