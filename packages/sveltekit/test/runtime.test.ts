// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { IR_VERSION, type FrontdoorManifest } from '@front-door/core';
import type { FrontdoorWindowApi } from '@front-door/adapter-kit';
import type { FrontdoorState } from '../src/context';

const Root = (await import('./fixtures/Root.svelte' as string)) as { default: Component<Record<string, unknown>> };
const click = (name: string) => ({ id: `action:${name}`, name, description: name, kind: 'click', bindingId: `fd-${name}`, inputSchema: { type: 'object', properties: {} }, guardrails: { confirm: false } });
const manifest = { irVersion: IR_VERSION, app: { name: 'test' }, routes: [{ id: 'route:/', path: '/', params: [] }], actions: [click('add'), click('go')] } as unknown as FrontdoorManifest;
const api = () => (window as unknown as { __frontdoor?: FrontdoorWindowApi }).__frontdoor;

test('runs tools, waits for navigations, exposes state and cleans up', async () => {
  let state: FrontdoorState | undefined;
  const app = mount(Root.default, { target: document.body, props: { manifest, onstate: (s: FrontdoorState) => (state = s) } });
  flushSync();
  expect(state?.status).toBe('ready');
  expect(state?.tools).toContain('add');
  await api()!.callTool('add', {});
  expect(document.body.textContent).toContain('Count 1');
  await api()!.callTool('go', {});
  expect(document.body.textContent).toContain('Slow page');
  await unmount(app);
  expect(api()).toBeUndefined();
});
