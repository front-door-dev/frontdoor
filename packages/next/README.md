# @front-door/next

Compile a Next.js app's routes, forms and buttons into typed WebMCP tools for AI agents. The app's own code does not
change.

## Setup

```bash
npm install @front-door/next @front-door/react
```

Wrap the Next.js config:

```js
// next.config.mjs
import { withFrontdoor } from '@front-door/next';

export default withFrontdoor({ /* your Next.js config */ }, { origin: 'https://example.com' });
```

Then wrap the app, in the root layout (App Router) or in `_app` (Pages Router):

```tsx
// app/layout.tsx
import { FrontdoorProvider } from '@front-door/next/client';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <FrontdoorProvider>{children}</FrontdoorProvider>
      </body>
    </html>
  );
}
```

The build writes `ai-catalog.json` and `frontdoor/manifest.json` to `public/.well-known/`, where agents and the provider
find them. They are generated on every build, so you can leave them out of git.

## Options

The second argument of `withFrontdoor`:

| Option | Default | |
| --- | --- | --- |
| `origin` | | Public origin, for absolute URLs in the catalog |
| `app` | from `package.json` | Name and description shown to agents |
| `srcDirs` | `app`, `pages`, `src`, `components`, `lib`, `actions` | Folders to read |
| `failOnUncovered` | `false` | Fail the build when an interactive element gets no tool |
| `expectedMisses` | | Elements left out on purpose: a list, or a JSON file |
| `coverageReport` | `true` | `false` to leave the report out, or a path to also write it to |
| `strict` | `false` | Fail the build on analysis errors |
| `writePublic` | `true` | Write the files to `public/.well-known/` |
| `turbopack` | `true` on Next.js 15.3 and later | Configure Turbopack as well as webpack |

`<FrontdoorProvider>` takes the props of the one in [`@front-door/react`](../react/README.md).

## What is read

- **Routes** of the App Router and the Pages Router, with layouts, route groups and dynamic segments, and `next/link`.
- **Forms**: Server Actions (`<form action={fn}>`, `useActionState`, `.bind()`), React Hook Form with Zod, and plain
  forms from their controls.
- **Buttons, lists and controls**, as in any React app.

To change what agents see, add `data-frontdoor-ignore` to hide an element or `data-frontdoor-confirm` to ask
the user first.

## Requirements

Next.js 15 or later and React 18 or later.
