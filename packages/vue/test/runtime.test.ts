// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { IR_VERSION, type FrontdoorManifest } from '@front-door/core';
import type { FrontdoorWindowApi } from '@front-door/adapter-kit';
import { createFrontdoor, useFrontdoor, type FrontdoorState } from '../src';

const manifest: FrontdoorManifest = {
  irVersion: IR_VERSION,
  app: { name: 'test' },
  routes: [{ id: 'route:/', path: '/', params: [] }],
  actions: [
    { id: 'action:add', name: 'add', description: 'Add', kind: 'click', bindingId: 'fd-add', inputSchema: { type: 'object', properties: {} }, guardrails: { confirm: false } },
    { id: 'action:go', name: 'go', description: 'Go', kind: 'click', bindingId: 'fd-go', inputSchema: { type: 'object', properties: {} }, guardrails: { confirm: false } },
  ],
} as unknown as FrontdoorManifest;

const api = () => (window as unknown as { __frontdoor?: FrontdoorWindowApi }).__frontdoor;
let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

test('runs tools, waits for lazy pages, exposes state and cleans up', async () => {
  let state: FrontdoorState | undefined;
  const Home = defineComponent({
    setup() {
      state = useFrontdoor();
      const n = ref(0);
      return () => h('main', [h('p', `Count ${n.value}`), h('button', { 'data-fd-id': 'fd-add', onClick: () => n.value++ }, 'Add'), h('button', { 'data-fd-id': 'fd-go', onClick: () => void router.push('/slow') }, 'Go')]);
    },
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Home },
      { path: '/slow', component: () => new Promise<ReturnType<typeof defineComponent>>((r) => setTimeout(() => r(defineComponent({ render: () => h('main', 'Slow page') })), 400)) },
    ],
  });
  await router.push('/');
  const el = document.body.appendChild(document.createElement('div'));
  const app = createApp({ render: () => h(RouterView) }).use(router).use(createFrontdoor({ manifest, modelContext: null }));
  app.mount(el);
  unmount = () => app.unmount();
  await nextTick();
  expect(state?.status).toBe('ready');
  await api()!.callTool('add', {});
  expect(el.textContent).toContain('Count 1');
  await api()!.callTool('go', {});
  expect(el.textContent).toBe('Slow page');
  app.unmount();
  unmount = undefined;
  expect(api()).toBeUndefined();
});
