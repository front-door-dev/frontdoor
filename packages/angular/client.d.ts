declare module 'virtual:frontdoor/manifest' {
  import type { FrontdoorManifest } from '@front-door/core';
  const manifest: FrontdoorManifest;
  export default manifest;
  /** Same shape as the Vite adapter's module. The Angular dev server reloads the page instead, so this never fires. */
  export function subscribe(listener: (manifest: FrontdoorManifest) => void): () => void;
}
