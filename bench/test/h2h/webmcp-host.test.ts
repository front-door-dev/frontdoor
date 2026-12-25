import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installModelContext } from '../../src/h2h/model-context';
import { createWebMcpHost, NEUTRAL_SYSTEM } from '../../src/h2h/webmcp-host';

let browser: Browser;
let context: BrowserContext;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
}, 60_000);
afterAll(() => browser.close());
beforeEach(async () => {
  context = await browser.newContext();
  page = await context.newPage();
  await installModelContext(page);
});
afterEach(() => context.close());

/** Serve a page whose module script gets `mc` (document.modelContext) and `reg(name, execute, opts)`. */
async function serve(script: string, body = '') {
  await page.route('http://h2h.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const html =
      path === '/'
        ? `<body>${body}<script>
            const mc = document.modelContext;
            const reg = (name, execute, opts) => mc.registerTool({ name, description: 'does ' + name, inputSchema: { type: 'object', properties: {} }, execute }, opts);
            const text = (t) => ({ content: [{ type: 'text', text: t }] });
            ${script}
          </script></body>`
        : `<body><h1>next page</h1></body>`;
    return route.fulfill({ contentType: 'text/html', body: html });
  });
  await page.goto('http://h2h.test/');
}

const host = (o: { approvalButtons?: string[]; timeoutMs?: number } = {}) => createWebMcpHost({ page, approvalButtons: o.approvalButtons ?? [], timeoutMs: o.timeoutMs });
const call = (h: ReturnType<typeof host>, name: string, input: object = {}) => h.call('call_page_tool', { name, input });

describe('neutral WebMCP host', () => {
  it('lists a tool registered with document.modelContext.registerTool, with description and schema', async () => {
    await serve(`mc.registerTool({ name: 'add', description: 'Add a thing', inputSchema: { type: 'object', properties: { n: { type: 'number' } } }, execute: () => text('ok') });`);
    const r = await host().call('list_page_tools', {});
    expect(JSON.parse(r.content).tools).toEqual([
      { name: 'add', description: 'Add a thing', inputSchema: { type: 'object', properties: { n: { type: 'number' } } } },
    ]);
  });

  it('passes input through and returns the text content', async () => {
    await serve(`reg('echo', (i) => text('got ' + i.v));`);
    expect(await call(host(), 'echo', { v: 'x' })).toEqual({ content: 'got x', isError: false });
  });

  it('drops a tool when its AbortSignal fires', async () => {
    await serve(`window.ac = new AbortController(); reg('gone', () => text('ok'), { signal: ac.signal });`);
    await page.evaluate(() => (window as unknown as { ac: AbortController }).ac.abort());
    expect(JSON.parse((await host().call('list_page_tools', {})).content).tools).toEqual([]);
    const h = host();
    const r = await call(h, 'gone');
    expect(r.isError).toBe(true);
    expect(r.content).toContain('not available');
    expect(h.failedCalls()).toBe(1);
  });

  it('replaces nothing and rejects when a name is registered twice', async () => {
    await serve(`reg('dup', () => text('first')); window.err = Promise.resolve().then(() => reg('dup', () => text('second'))).then(() => 'none', (e) => e.name);`);
    expect(await page.evaluate(() => (window as unknown as { err: Promise<string> }).err)).toBe('InvalidStateError');
    expect((await call(host(), 'dup')).content).toBe('first');
  });

  it('returns isError when execute throws or returns isError', async () => {
    await serve(`reg('throws', () => { throw new Error('boom'); }); reg('fails', () => ({ isError: true, content: [{ type: 'text', text: 'bad' }] }));`);
    const h = host();
    expect(await call(h, 'throws')).toMatchObject({ isError: true, content: expect.stringContaining('boom') });
    expect(await call(h, 'fails')).toEqual({ content: 'bad', isError: true });
    expect(h.failedCalls()).toBe(2);
  });

  it('accepts plain values, which some hand-written tools return', async () => {
    await serve(`reg('str', () => 'plain'); reg('obj', () => ({ id: 7 })); reg('none', () => undefined);`);
    const h = host();
    expect((await call(h, 'str')).content).toBe('plain');
    expect((await call(h, 'obj')).content).toBe('{"id":7}');
    expect((await call(h, 'none')).content).toBe('(no output)');
  });

  it('returns "Page navigated to /next" when the call causes a full page load', async () => {
    await serve(`reg('leave', () => { location.href = '/next'; return new Promise(() => {}); });`);
    const r = await call(host(), 'leave');
    expect(r.isError).toBeFalsy();
    expect(r.content).toBe('Page navigated to /next');
  });

  it('returns isError after timeoutMs when execute never resolves', async () => {
    await serve(`reg('hang', () => new Promise(() => {}));`);
    const r = await call(host({ timeoutMs: 200 }), 'hang');
    expect(r).toMatchObject({ isError: true, content: expect.stringContaining('timed out') });
  });

  it('clicks an approvalButtons match that appears 500 ms after the call, and approvals() is 1', async () => {
    await serve(
      `reg('risky', () => new Promise((res) => setTimeout(() => {
         const d = document.createElement('div'); d.setAttribute('role', 'alertdialog');
         const b = document.createElement('button'); b.textContent = 'Allow'; b.onclick = () => { d.remove(); res(text('done')); };
         d.append(b); document.body.append(d);
       }, 500)));`,
    );
    const h = host({ approvalButtons: ['Allow'] });
    expect((await call(h, 'risky')).content).toBe('done\n(The user was asked to confirm and clicked "Allow".)');
    expect(h.approvals()).toBe(1);
  });

  it('answers a confirmation that a tool opened before returning, and tells the agent', async () => {
    await serve(
      `reg('open', () => { const d = document.createElement('div'); d.setAttribute('role', 'dialog');
         const b = document.createElement('button'); b.textContent = 'Delete it'; b.onclick = () => { d.remove(); window.deleted = true; };
         d.append(b); document.body.append(d); return text('dialog opened'); });`,
    );
    const h = host({ approvalButtons: ['Delete it'] });
    expect((await call(h, 'open')).content).toBe('dialog opened\n(The user was asked to confirm and clicked "Delete it".)');
    expect(h.approvals()).toBe(1);
  });

  it('never clicks an approval button when no call is pending', async () => {
    await serve(`reg('noop', () => text('ok'));`, `<div role="alertdialog"><button onclick="window.clicked = true">Allow</button></div>`);
    const h = host({ approvalButtons: ['Allow'] });
    await h.call('list_page_tools', {});
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => (window as unknown as { clicked?: boolean }).clicked)).toBeUndefined();
    expect(h.approvals()).toBe(0);
  });

  it('accepts window.confirm and counts it as an approval', async () => {
    await serve(`reg('ask', () => text(String(confirm('Sure?'))));`);
    const h = host();
    expect((await call(h, 'ask')).content).toBe('true');
    expect(h.approvals()).toBe(1);
  });

  it('runs the requestUserInteraction callback without counting an approval by itself', async () => {
    await serve(`reg('ui', async (_i, client) => text(await client.requestUserInteraction(async () => 'ran')));`);
    const h = host();
    expect((await call(h, 'ui')).content).toBe('ran');
    expect(h.approvals()).toBe(0);
  });

  it('NEUTRAL_SYSTEM and the host tools never name an arm', async () => {
    const text = NEUTRAL_SYSTEM + JSON.stringify(host().tools());
    expect(text).not.toMatch(/frontdoor|webmcpify/i);
    expect(host().tools().map((t) => t.name)).toEqual(['list_page_tools', 'call_page_tool']);
  });
});
