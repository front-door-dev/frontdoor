# @front-door/core

## 0.1.0

### Minor Changes

- a719b0a: First alpha: framework-agnostic IR + validator, FrameworkAdapter contract, WebMCP emitter with AbortSignal lifecycle, `/.well-known/ai-catalog.json` generator, structural state diff engine and the JSON/Diff bridge protocol.
- f26c9f0: Links become `navigate` tools. React Router `<Link>` / `<NavLink>` and in-app `<a href="/…">` are extracted as tools such as `go_to_my_trips`, with the destination in a new optional `target` field on the action. Every link to the same place shares one tool, so an agent can reach any page from wherever the link is shown. List keys now also reach the DOM when the mapped element is a component that doesn't pass props on (`<Card key={trip.id}>`).
