import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer, type ViteDevServer } from 'vite';
import type { FrontdoorManifest } from '@front-door/core';
import { frontdoor, FRONTDOOR_HMR_EVENT } from '../src/index';
import { MINI } from './helpers';

const TMP = `${MINI}/../.tmp-hmr-${process.pid}`;

describe('dev server HMR', () => {
  let server: ViteDevServer;
  const events: FrontdoorManifest[] = [];
  const nextUpdate = (pred: (m: FrontdoorManifest) => boolean) =>
    new Promise<FrontdoorManifest>((resolve, reject) => {
      const t0 = Date.now();
      const from = events.length;
      const tick = () => {
        const hit = events.slice(from).find(pred);
        if (hit) return resolve(hit);
        if (Date.now() - t0 > 8000) return reject(new Error('no frontdoor update event'));
        setTimeout(tick, 50);
      };
      tick();
    });

  beforeAll(async () => {
    await cp(MINI, TMP, { recursive: true });
    server = await createServer({ root: TMP, configFile: false, logLevel: 'silent', server: { port: 0, host: '127.0.0.1' }, plugins: [frontdoor({ app: { name: 'Mini' } })] });
    const send = server.ws.send.bind(server.ws);
    server.ws.send = ((payload: { type: string; event?: string; data?: unknown }, ...rest: unknown[]) => {
      if (payload?.type === 'custom' && payload.event === FRONTDOOR_HMR_EVENT) events.push(payload.data as FrontdoorManifest);
      return (send as (...a: unknown[]) => void)(payload, ...rest);
    }) as typeof server.ws.send;
    await server.listen();
    await server.transformRequest('virtual:frontdoor/manifest');
  });
  afterAll(async () => {
    await server.close();
    await rm(TMP, { recursive: true, force: true });
  });

  it('re-extracts when a component changes and pushes the new manifest', async () => {
    const file = `${TMP}/src/pages/PayPage.tsx`;
    const src = await readFile(file, 'utf8');
    await writeFile(file, src.replace('</div>\n  );', '  <button type="button" onClick={() => setBusy(false)}>Request refund</button>\n    </div>\n  );'));
    const m = await nextUpdate((x) => x.actions.some((a) => a.name === 'request_refund'));
    expect(m.actions.find((a) => a.name === 'request_refund')).toMatchObject({ routeId: 'route:/pay/:orderId' });

    // the virtual module and the transformed file reflect the edit
    const virt = await server.transformRequest('virtual:frontdoor/manifest');
    expect(virt?.code).toContain('request_refund');
    expect(virt?.code).toContain('export function subscribe');
    expect(virt?.code).toContain('frontdoor:update');
    const tr = await server.transformRequest('/src/pages/PayPage.tsx');
    const id = m.actions.find((a) => a.name === 'request_refund')!.bindingId;
    expect(tr?.code).toContain(id);
  });

  it('handles new and deleted files', async () => {
    const extra = `${TMP}/src/pages/Extra.tsx`;
    await writeFile(extra, `export function Extra() { return <button onClick={() => {}}>Ping server</button>; }\n`);
    await nextUpdate((x) => x.actions.some((a) => a.name === 'ping_server'));
    await unlink(extra);
    const m = await nextUpdate((x) => !x.actions.some((a) => a.name === 'ping_server'));
    expect(m.actions.some((a) => a.name === 'ping_server')).toBe(false);
  });

  it('does not push an update when the manifest is unchanged', async () => {
    const before = events.length;
    const file = `${TMP}/src/data.ts`;
    await writeFile(file, (await readFile(file, 'utf8')) + '\n// comment only\n');
    await new Promise((r) => setTimeout(r, 1200));
    expect(events.length).toBe(before);
  });
});
