---
'@front-door/vite': minor
'@front-door/core': minor
---

Links become `navigate` tools. React Router `<Link>` / `<NavLink>` and in-app `<a href="/…">` are extracted as tools such as `go_to_my_trips`, with the destination in a new optional `target` field on the action. Every link to the same place shares one tool, so an agent can reach any page from wherever the link is shown. List keys now also reach the DOM when the mapped element is a component that doesn't pass props on (`<Card key={trip.id}>`).
