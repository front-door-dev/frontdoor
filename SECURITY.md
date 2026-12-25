# Security policy

Frontdoor runs inside your app and decides what AI agents can do in it, so we take
reports seriously. These count as security issues:

- A way to bypass `data-frontdoor-confirm` or `data-frontdoor-ignore`
- Tools exposed that should not be
- Input that escapes the tool's schema

Please **do not open a public issue**. Report vulnerabilities privately through
[GitHub Private Vulnerability Reporting](https://github.com/front-door-dev/frontdoor/security/advisories/new)
with steps to reproduce. We aim to reply within 3 business days.

Supported versions: the latest `0.x` release.
