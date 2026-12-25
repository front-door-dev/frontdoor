// @vitest-environment jsdom
import type { ActionIR, FrontdoorManifest, ModelContextLike, WebMcpTool } from '@front-door/core';
import { afterEach, expect, test, vi } from 'vitest';
import { startFrontdoor, type FrontdoorRuntime, type FrontdoorRuntimeOptions } from '../src/runtime';

const action = (name: string, kind: ActionIR['kind'], properties: Record<string, unknown> = {}, extra: Partial<ActionIR> = {}): ActionIR =>
  ({ id: `action:${name}`, name, description: name, kind, bindingId: `fd-${name}`, inputSchema: { type: 'object', properties, additionalProperties: false }, guardrails: { confirm: false }, ...extra }) as ActionIR;
const manifestOf = (...actions: ActionIR[]): FrontdoorManifest => ({ irVersion: '0.1', app: { name: 'Test' }, routes: [], actions });

function modelContext() {
  const tools = new Map<string, WebMcpTool>();
  const mc: ModelContextLike = {
    registerTool(tool, options) {
      tools.set(tool.name, tool);
      options?.signal?.addEventListener('abort', () => tools.delete(tool.name));
    },
  };
  return { mc, tools };
}

let runtime: FrontdoorRuntime | undefined;
function start(html: string, manifest: FrontdoorManifest, options: FrontdoorRuntimeOptions = {}) {
  document.body.innerHTML = html;
  const { mc, tools } = modelContext();
  runtime = startFrontdoor({ manifest, modelContext: mc, settle: { quietMs: 10 }, ...options });
  return tools;
}
const call = (name: string, args: Record<string, unknown> = {}) => (window as unknown as { __frontdoor: { callTool(n: string, a: object): Promise<{ content: string; isError?: true }> } }).__frontdoor.callTool(name, args);

afterEach(() => {
  runtime?.stop();
  runtime = undefined;
});

test('tools follow the page, and stop() removes everything', async () => {
  const tools = start('<button data-fd-id="fd-save">Save</button>', manifestOf(action('save', 'click'), action('other', 'click')));
  expect([...tools.keys()].sort()).toEqual(['frontdoor_read', 'frontdoor_state', 'save']);
  expect(runtime!.status).toBe('ready');
  document.body.innerHTML = '<button data-fd-id="fd-other">Other</button>';
  await vi.waitFor(() => expect(runtime!.tools).toEqual(['other']));
  runtime!.stop();
  expect(tools.size).toBe(0);
  expect('__frontdoor' in window).toBe(false);
});

test('an invalid manifest is reported and never thrown', () => {
  const onError = vi.fn();
  start('', { nope: true } as unknown as FrontdoorManifest, { onError });
  expect(onError).toHaveBeenCalledOnce();
  expect(runtime!.status).toBe('error');
});

test('live manifest updates replace the tools', async () => {
  let push!: (m: FrontdoorManifest) => void;
  start('<button data-fd-id="fd-a"></button><button data-fd-id="fd-b"></button>', manifestOf(action('a', 'click')), { subscribe: (l) => ((push = l), () => {}) });
  push(manifestOf(action('b', 'click')));
  expect(runtime!.tools).toEqual(['b']);
});

test('a component host stands for the control inside it', async () => {
  start(
    '<x-button data-fd-id="fd-save"><button>Save</button></x-button><x-button data-fd-id="fd-off"><button disabled>Off</button></x-button><x-check data-fd-id="fd-dark"><input type="checkbox"></x-check>',
    manifestOf(action('save', 'click'), action('off', 'click'), action('dark', 'input', { checked: { type: 'boolean' } })),
  );
  const clicked = vi.fn();
  document.querySelector('button')!.addEventListener('click', clicked);
  await call('save');
  expect(clicked).toHaveBeenCalledOnce();
  expect(await call('off')).toMatchObject({ isError: true });
  await call('dark', { checked: true });
  expect(document.querySelector<HTMLInputElement>('x-check input')!.checked).toBe(true);
});

test('fields are found by data-fd-field, radio groups and select-like components included', async () => {
  start(
    `<form data-fd-id="fd-book">
      <input data-fd-field="email">
      <x-radio data-fd-field="cabin"><input type="radio" name="r1" value="eco"><input type="radio" name="r1" value="biz"></x-radio>
      <input name="travelers[0].name">
      <x-select data-fd-field="plan" role="combobox" aria-expanded="false"><span>Pick</span></x-select>
    </form>`,
    manifestOf(
      action('book', 'submit', {
        email: { type: 'string' },
        cabin: { type: 'string' },
        plan: { type: 'string' },
        travelers: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } } } },
      }),
    ),
  );
  const form = document.querySelector('form')!;
  const submitted = vi.fn((e: Event) => e.preventDefault());
  form.addEventListener('submit', submitted);
  const select = form.querySelector('x-select')!;
  let chosen = '';
  // Listens on the inner element and renders its options in an overlay, like mat-select.
  select.firstElementChild!.addEventListener('click', () => {
    select.setAttribute('aria-expanded', 'true');
    select.setAttribute('aria-controls', 'panel');
    document.body.insertAdjacentHTML('beforeend', '<div id="panel" role="listbox"><div role="option">Basic</div><div role="option">Pro</div></div>');
    for (const o of document.querySelectorAll('[role=option]')) o.addEventListener('click', () => (chosen = o.textContent!));
  });
  const result = await call('book', { email: 'a@b.co', cabin: 'biz', plan: 'Pro', travelers: [{ name: 'Ada' }] });
  expect(result.isError).toBeUndefined();
  expect(submitted).toHaveBeenCalledOnce();
  expect(form.querySelector<HTMLInputElement>('[data-fd-field=email]')!.value).toBe('a@b.co');
  expect(form.querySelector<HTMLInputElement>('[value=biz]')!.checked).toBe(true);
  expect(form.querySelector<HTMLInputElement>('[name^=travelers]')!.value).toBe('Ada');
  expect(chosen).toBe('Pro');
});

test('waits while the framework says it is busy', async () => {
  let busy = true;
  start('<button data-fd-id="fd-go"></button>', manifestOf(action('go', 'click')), { settle: { quietMs: 5, isBusy: () => busy } });
  setTimeout(() => {
    document.title = 'Loaded';
    busy = false;
  }, 60);
  expect((await call('go')).content).toContain('Loaded');
});

test('a declined confirmation does not click', async () => {
  const confirm = vi.fn(async () => false);
  start('<button data-fd-id="fd-wipe">Delete</button>', manifestOf(action('wipe', 'click', {}, { guardrails: { confirm: true } })), { confirm });
  const clicked = vi.fn();
  document.querySelector('button')!.addEventListener('click', clicked);
  expect(await call('wipe')).toMatchObject({ isError: true });
  expect(confirm).toHaveBeenCalledOnce();
  expect(clicked).not.toHaveBeenCalled();
});
