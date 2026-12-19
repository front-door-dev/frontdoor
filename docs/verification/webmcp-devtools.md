# Verifying SkyBook's tools in Chrome's WebMCP DevTools

Automated coverage lives in `apps/sample-flights/e2e/webmcp.spec.ts`. It
exercises the WebMCP path in Chromium:

- `document.modelContext.registerTool` with `AbortSignal`;
- `execute(input, client)`;
- `client.requestUserInteraction`.

It uses the browser's native `modelContext` when one exists, and otherwise a
spec-shaped registry injected before load.

As of Dec 2026, native WebMCP and its DevTools pane are behind `chrome://flags`
in Chrome 149+. They are not reachable through command-line feature flags in
Playwright's Chromium, so the final check is manual.

## Steps (about 5 minutes)

1. Chrome 149 or newer. Open `chrome://flags` and enable **WebMCP for testing**
   (`#enable-webmcp-testing`) and **DevTools WebMCP support** (`#devtools-webmcp-support`).
   Relaunch.
2. `pnpm --filter sample-flights build && pnpm --filter sample-flights preview`, then open
   http://localhost:4173.
3. DevTools → **Application** → **WebMCP**. Expect:
   - `/`: `search_flights`, `frontdoor_state`
   - Run `search_flights` with `{"from":"TLV","to":"JFK","date":"2027-02-01","passengers":2}`.
     The page navigates and the list becomes `apply_filters`, `clear_filters`, `view_details`,
     `frontdoor_state`. The old tool disappears; that's the `AbortSignal`.
4. Run `frontdoor_state`, copy a `view_details` key, then run `view_details` with it,
   `set_fare` `{"key":"standard"}`, and `continue_to_checkout`.
5. Run `review_booking` with an invalid card (`4242424242424241`). Expect
   `ok:false` with "Card number is invalid". Run it again with `4242424242424242`.
6. Run `confirm_and_pay`. Chrome should prompt (requestUserInteraction) or the
   Frontdoor dialog appears. **Allow** leads to "Booking confirmed"; **Deny** gives an error result.
7. In the console, `await navigator.modelContextTesting?.listTools?.()` should list the same tools.

Record the Chrome version and any differences in an issue.
