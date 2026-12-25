declare module '#app' {
  import type { App } from 'vue';
  interface NuxtApp {
    vueApp: App;
    hook(name: string, fn: () => void): void;
  }
  export function defineNuxtPlugin(plugin: { name: string; enforce?: 'pre' | 'post'; setup(nuxtApp: NuxtApp): void }): unknown;
}
declare module 'virtual:frontdoor/manifest' {
  import type { FrontdoorManifest } from '@front-door/core';
  const manifest: FrontdoorManifest;
  export default manifest;
  export function subscribe(listener: (manifest: FrontdoorManifest) => void): () => void;
}
