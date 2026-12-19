# Tool lifecycle and state diffs

**Lifecycle.** `LifecycleManager` watches the current route and the DOM. A tool is registered when
its route matches and its target element is mounted, and its signal is aborted when either stops being true.
A disabled button shows up as a disabled tool in state instead of disappearing.

**Execution.** The executor validates the input against the schema, then fills and clicks the real elements.
It waits for the UI to settle (no DOM mutations for a quiet window) and collects form errors from
`aria-invalid` / `role="alert"`. A failed form returns `ok: false, errors: [{ field, message }]`.

**State diffs.** `StateTracker` keeps a compact model of the page: route, headings, messages, list items
with keys, form errors and `data-frontdoor-state` values. Every tool result carries an RFC-6902-style diff
against the previous snapshot. The agent reads the full state once (`frontdoor_state`) and then only
deltas, which is most of the token saving measured in the [benchmark](../../benchmark/report.md).
