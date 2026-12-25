export default defineNuxtConfig({
  // Relative to the copy the tests make in the package folder.
  modules: ['../dist/module.js'],
  compatibilityDate: '2026-01-01',
  telemetry: false,
  frontdoor: { app: { name: 'Fixture' }, failOnUncovered: true },
});
