---
'@front-door/vite': patch
---

The shipped manifest, and the copy inside the JS bundle, no longer contain absolute paths from the build machine. Source locations are now relative to the project root (`src/pages/Checkout.tsx`). Build diagnostics printed in the terminal still show full paths.
