declare module 'virtual:frontdoor/manifest' {
  import type { FrontdoorManifest } from '@front-door/core';
  const manifest: FrontdoorManifest;
  export default manifest;
  export function subscribe(listener: (manifest: FrontdoorManifest) => void): () => void;
}
