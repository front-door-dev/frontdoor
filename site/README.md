# Landing page

`site/` is a static landing page (one HTML file, no build step), with a waitlist and design-partner signup form.

Preview: `npx serve site` (or open `index.html`).

## Before deploying (owner)

1. **Pick a form backend** (a serverless function, or a form service you trust with the data). Put its URL in
   `<form id="signup" data-endpoint="…">`. Until you do, the form posts nothing.
2. **Add a privacy notice** link next to the form that says how signup data is used and kept.
3. **Host:** any static host (GitHub Pages, Netlify, Vercel, Cloudflare Pages), pointed at the project domain.
4. Replace `benchmark.svg` with the live-model chart when that exists, and update the note under it.
