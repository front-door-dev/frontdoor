import { defineNuxtPlugin } from '#app';
import manifest, { subscribe } from 'virtual:frontdoor/manifest';
import { createFrontdoor } from '@front-door/vue';

export default defineNuxtPlugin({
  name: 'frontdoor',
  enforce: 'post',
  setup(nuxtApp) {
    // Buttons rendered on the server do nothing until Vue has hydrated them.
    const after = new Promise<void>((resolve) => {
      nuxtApp.hook('app:suspense:resolve', () => resolve());
      nuxtApp.hook('app:error', () => resolve());
    });
    nuxtApp.vueApp.use(createFrontdoor({ manifest, subscribe, after }));
  },
});
