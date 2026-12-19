# Guardrails

Agents act with the user's session, so Frontdoor treats the human as the authority.

| Markup | Effect |
| --- | --- |
| `data-frontdoor-confirm="Pay for this booking?"` | Before the tool runs, the human must approve. WebMCP's `requestUserInteraction` is used when available, otherwise the built-in dialog (or your `confirm` prop). If the human denies, the agent gets `ok: false` and nothing is clicked. |
| `data-frontdoor-ignore` | The element and its subtree produce no tools and no state. Use it for admin controls, destructive actions and personal data. |

Other protections that are always on:

- Inputs are validated against the schema before anything is touched, and your own form validation still runs after.
- Password and card-like values are masked in state and diffs (`maskValue`).
- The provider never throws into your app. Errors go to `onError`.

A bypass of either attribute is a security bug. See [SECURITY.md](../../../SECURITY.md).
