declare module 'virtual:frontdoor/manifest' {
  import type { FrontdoorManifest } from '@front-door/core';
  const manifest: FrontdoorManifest;
  export default manifest;
  /** Called with the new manifest whenever it changes in dev. Pass it to `<FrontdoorProvider>`. */
  export function subscribe(listener: (manifest: FrontdoorManifest) => void): () => void;
}
