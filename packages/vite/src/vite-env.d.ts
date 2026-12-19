declare module 'virtual:frontdoor/manifest' {
  import type { FrontdoorManifest } from '@front-door/core';
  const manifest: FrontdoorManifest;
  export default manifest;
  /** Live manifest updates during `vite dev` (no-op in production builds). */
  export function subscribe(listener: (manifest: FrontdoorManifest) => void): () => void;
}
