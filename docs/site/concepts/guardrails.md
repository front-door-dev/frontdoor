# Guardrails

Agents act with the user's session, so Frontdoor treats the human as the authority.

| Markup | Effect |
| --- | --- |
| `data-frontdoor-confirm="Pay for this booking?"` | Before the tool runs, the human must approve. WebMCP's `requestUserInteraction` is used when available, otherwise the built-in dialog (or your `confirm` prop). If the human denies, the agent gets `ok: false` and nothing is clicked. |
| `data-frontdoor-confirm={false}` | Opts an action out of the automatic guard below. |
| `data-frontdoor-ignore` | The element and its subtree produce no tools and no state. Use it for admin controls, destructive actions and personal data. |
| `data-frontdoor-tool="name"` | Forces a tool for this element's handler, named `name`, whatever the heuristics say. The opposite of `data-frontdoor-ignore`. |

## Guarded by default

You don't have to find every risky button yourself. The compiler asks the human first, even with no
attribute, when an action:

- is labelled like something with consequences: pay, buy, purchase, place order, delete, send,
  transfer, refund, unsubscribe, "cancel trip/booking/order/subscription", and similar.
  Navigation such as "Continue to payment" is not guarded, and neither is any link;
- is styled as dangerous: `variant`, `color`, `intent` or `tone` set to `danger`/`destructive`; or
- submits payment details (card number, CVC, IBAN, account number). This one steps back when the
  same page already guards an action explicitly, so a review-then-pay flow asks once.

The build lists every automatically guarded tool, with the reason, so you can review them. Add
`data-frontdoor-confirm={false}` to opt one out, or a message to word the prompt yourself.

Other protections that are always on:

- Inputs are validated against the schema before anything is touched, and your own form validation still runs after.
- Password and card-like values are masked in state and diffs (`maskValue`).
- The provider never throws into your app. Errors go to `onError`.

A bypass of either attribute is a security bug. See [SECURITY.md](../../../SECURITY.md).
