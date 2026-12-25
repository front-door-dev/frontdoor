import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FrontdoorManifest, ModelContextLike, WebMcpTool } from '@front-door/core';
import { FrontdoorProvider } from '../src/index';

function createMockModelContext() {
  const tools = new Map<string, WebMcpTool>();
  const mc: ModelContextLike = {
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
  };
  return { tools, mc };
}

/** Realistic Radix-style portaled Select that opens ONLY on pointerdown/mousedown (not plain synthetic click). */
function MockRadixSelect({
  bindingId,
  id,
  label,
  value,
  onValueChange,
  options,
}: {
  bindingId?: string;
  id?: string;
  label: string;
  value: string;
  onValueChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        id={id}
        data-fd-id={bindingId}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="listbox"
        onPointerDown={(e) => {
          if (e.button === 0) setOpen((prev) => !prev);
        }}
      >
        {options.find((o) => o.value === value)?.label ?? value}
      </button>
      {open &&
        createPortal(
          <div data-radix-popper-content-wrapper="">
            <div role="listbox">
              {options.map((o) => (
                <div
                  key={o.value}
                  role="option"
                  data-value={o.value}
                  aria-selected={o.value === value}
                  onPointerDown={() => {
                    onValueChange(o.value);
                    setOpen(false);
                  }}
                >
                  {o.label}
                </div>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Realistic Radix-style Switch (`role="switch"`, `data-state`, `aria-checked`). */
function MockRadixSwitch({
  bindingId,
  id,
  label,
  checked,
  onCheckedChange,
}: {
  bindingId?: string;
  id?: string;
  label: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      id={id}
      data-fd-id={bindingId}
      role="switch"
      aria-label={label}
      aria-checked={checked}
      data-state={checked ? 'checked' : 'unchecked'}
      onClick={() => onCheckedChange(!checked)}
    />
  );
}

/** Realistic Radix-style Tabs activating on pointerdown (matching Radix TabsTrigger default activationMode). */
function MockRadixTabs({
  bindingId,
  value,
  onValueChange,
  tabs,
}: {
  bindingId: string;
  value: string;
  onValueChange: (v: string) => void;
  tabs: { value: string; label: string }[];
}) {
  return (
    <div>
      <div role="tablist" aria-label="Workspace section" data-fd-id={bindingId}>
        {tabs.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            data-value={t.value}
            aria-selected={t.value === value}
            onPointerDown={() => onValueChange(t.value)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel">Active tab: {value}</div>
    </div>
  );
}

/** Realistic Radix-style RadioGroup (`role="radiogroup"` -> `button[role="radio"]`). */
function MockRadixRadioGroup({
  bindingId,
  value,
  onValueChange,
  options,
}: {
  bindingId: string;
  value: string;
  onValueChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div role="radiogroup" aria-label="Billing cycle" data-fd-id={bindingId}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          value={o.value}
          aria-checked={o.value === value}
          onClick={() => onValueChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Realistic Radix/MUI Slider (`span[role="slider"]` driven by ArrowRight / ArrowLeft). */
function MockAriaSlider({
  bindingId,
  value,
  onValueChange,
}: {
  bindingId: string;
  value: number;
  onValueChange: (n: number) => void;
}) {
  return (
    <span data-fd-id={bindingId}>
      <span
        role="slider"
        tabIndex={0}
        aria-label="Seat limit"
        aria-valuemin={1}
        aria-valuemax={20}
        aria-valuenow={value}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') onValueChange(Math.min(20, value + 1));
          if (e.key === 'ArrowLeft') onValueChange(Math.max(1, value - 1));
        }}
      />
    </span>
  );
}

/** Realistic Radix-style portaled DropdownMenu. */
function MockRadixDropdownMenu({
  triggerBindingId,
  itemBindingId,
  onExport,
}: {
  triggerBindingId: string;
  itemBindingId: string;
  onExport: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-fd-id={triggerBindingId}
        aria-haspopup="menu"
        aria-expanded={open}
        onPointerDown={() => setOpen((o) => !o)}
      >
        Actions
      </button>
      {open &&
        createPortal(
          <div role="menu">
            <div
              role="menuitem"
              data-fd-id={itemBindingId}
              onPointerDown={() => {
                onExport();
                setOpen(false);
              }}
            >
              Export audit log
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

// jsdom has no PointerEvent; the mocks below, like Radix, act on `pointerdown`.
if (typeof PointerEvent === 'undefined') {
  vi.stubGlobal('PointerEvent', class extends MouseEvent {});
}

describe('@front-door/react — React ecosystem', () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, '', '/');
  });

  it('executes portaled Radix/shadcn Select, Switch, Tabs, RadioGroup, Slider, DropdownMenu, and Radix controls inside forms', async () => {
    window.history.replaceState({}, '', '/settings');
    const { tools, mc } = createMockModelContext();

    const manifest: FrontdoorManifest = {
      irVersion: '0.1',
      app: { name: 'ui-kits-runtime', framework: 'react' },
      routes: [{ id: 'route:/settings', path: '/settings', title: 'Settings', params: [] }],
      actions: [
        {
          id: 'action:set_plan',
          name: 'set_plan',
          description: 'Select workspace plan.',
          kind: 'input',
          routeId: 'route:/settings',
          bindingId: 'fd-sel-plan',
          inputSchema: {
            type: 'object',
            properties: { value: { type: 'string', enum: ['starter', 'pro', 'enterprise'] } },
            required: ['value'],
            additionalProperties: false,
          },
          guardrails: { confirm: false },
        },
        {
          id: 'action:toggle_sso',
          name: 'toggle_sso',
          description: 'Toggle SSO enforcement.',
          kind: 'input',
          routeId: 'route:/settings',
          bindingId: 'fd-sw-sso',
          inputSchema: {
            type: 'object',
            properties: { checked: { type: 'boolean' } },
            required: ['checked'],
            additionalProperties: false,
          },
          guardrails: { confirm: false },
        },
        {
          id: 'action:set_section',
          name: 'set_section',
          description: 'Switch workspace section tab.',
          kind: 'input',
          routeId: 'route:/settings',
          bindingId: 'fd-tabs-sec',
          inputSchema: {
            type: 'object',
            properties: { value: { type: 'string', enum: ['general', 'security', 'billing'] } },
            required: ['value'],
            additionalProperties: false,
          },
          guardrails: { confirm: false },
        },
        {
          id: 'action:set_cycle',
          name: 'set_cycle',
          description: 'Choose billing cycle.',
          kind: 'input',
          routeId: 'route:/settings',
          bindingId: 'fd-rg-cycle',
          inputSchema: {
            type: 'object',
            properties: { value: { type: 'string', enum: ['monthly', 'annual'] } },
            required: ['value'],
            additionalProperties: false,
          },
          guardrails: { confirm: false },
        },
        {
          id: 'action:set_seats',
          name: 'set_seats',
          description: 'Set seat limit slider.',
          kind: 'input',
          routeId: 'route:/settings',
          bindingId: 'fd-sl-seats',
          inputSchema: {
            type: 'object',
            properties: { value: { type: 'number', minimum: 1, maximum: 20 } },
            required: ['value'],
            additionalProperties: false,
          },
          guardrails: { confirm: false },
        },
        {
          id: 'action:open_actions',
          name: 'open_actions',
          description: 'Open actions menu.',
          kind: 'click',
          routeId: 'route:/settings',
          bindingId: 'fd-dd-trig',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          guardrails: { confirm: false },
        },
        {
          id: 'action:export_audit_log',
          name: 'export_audit_log',
          description: 'Export audit log.',
          kind: 'click',
          routeId: 'route:/settings',
          bindingId: 'fd-dd-export',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          guardrails: { confirm: false },
        },
        {
          id: 'action:save_preferences',
          name: 'save_preferences',
          description: 'Save preferences form containing Radix Select and Switch.',
          kind: 'submit',
          routeId: 'route:/settings',
          bindingId: 'fd-form-prefs',
          inputSchema: {
            type: 'object',
            properties: {
              orgName: { type: 'string' },
              region: { type: 'string', enum: ['us-east', 'eu-central'] },
              auditAlerts: { type: 'boolean' },
            },
            required: ['orgName'],
            additionalProperties: false,
          },
          guardrails: { confirm: false },
        },
      ],
    };

    function EcosystemSettingsTestbed() {
      const [plan, setPlan] = useState('starter');
      const [sso, setSso] = useState(false);
      const [tab, setTab] = useState('general');
      const [cycle, setCycle] = useState('monthly');
      const [seats, setSeats] = useState(5);
      const [exported, setExported] = useState(false);

      const [orgName, setOrgName] = useState('');
      const [region, setRegion] = useState('us-east');
      const [auditAlerts, setAuditAlerts] = useState(false);
      const [savedSummary, setSavedSummary] = useState('');

      return (
        <FrontdoorProvider manifest={manifest} modelContext={mc}>
          <main>
            <MockRadixSelect
              bindingId="fd-sel-plan"
              label="Plan"
              value={plan}
              onValueChange={setPlan}
              options={[
                { value: 'starter', label: 'Starter' },
                { value: 'pro', label: 'Pro' },
                { value: 'enterprise', label: 'Enterprise' },
              ]}
            />
            <MockRadixSwitch bindingId="fd-sw-sso" label="Enforce SSO" checked={sso} onCheckedChange={setSso} />
            <MockRadixTabs
              bindingId="fd-tabs-sec"
              value={tab}
              onValueChange={setTab}
              tabs={[
                { value: 'general', label: 'General' },
                { value: 'security', label: 'Security' },
                { value: 'billing', label: 'Billing' },
              ]}
            />
            <MockRadixRadioGroup
              bindingId="fd-rg-cycle"
              value={cycle}
              onValueChange={setCycle}
              options={[
                { value: 'monthly', label: 'Monthly' },
                { value: 'annual', label: 'Annual' },
              ]}
            />
            <MockAriaSlider bindingId="fd-sl-seats" value={seats} onValueChange={setSeats} />
            <MockRadixDropdownMenu
              triggerBindingId="fd-dd-trig"
              itemBindingId="fd-dd-export"
              onExport={() => setExported(true)}
            />

            <form
              data-fd-id="fd-form-prefs"
              onSubmit={(e) => {
                e.preventDefault();
                setSavedSummary(`${orgName}|${region}|${auditAlerts}`);
              }}
            >
              <label htmlFor="org-input">Org name</label>
              <input id="org-input" name="orgName" value={orgName} onChange={(e) => setOrgName(e.target.value)} />

              <label htmlFor="region-trigger">Region</label>
              <MockRadixSelect
                id="region-trigger"
                label="Region"
                value={region}
                onValueChange={setRegion}
                options={[
                  { value: 'us-east', label: 'US East' },
                  { value: 'eu-central', label: 'EU Central' },
                ]}
              />

              <label htmlFor="alerts-switch">Audit alerts</label>
              <MockRadixSwitch
                id="alerts-switch"
                label="Audit alerts"
                checked={auditAlerts}
                onCheckedChange={setAuditAlerts}
              />

              <button type="submit">Save preferences</button>
            </form>

            <output data-testid="state-out">
              {`plan=${plan} sso=${sso} tab=${tab} cycle=${cycle} seats=${seats} exported=${exported} saved=${savedSummary}`}
            </output>
          </main>
        </FrontdoorProvider>
      );
    }

    render(<EcosystemSettingsTestbed />);

    await tools.get('set_plan')!.execute({ value: 'enterprise' });
    await tools.get('toggle_sso')!.execute({ checked: true });
    await tools.get('set_section')!.execute({ value: 'security' });
    await tools.get('set_cycle')!.execute({ value: 'annual' });
    await tools.get('set_seats')!.execute({ value: 9 });
    await tools.get('open_actions')!.execute({});
    await tools.get('export_audit_log')!.execute({});
    await tools.get('save_preferences')!.execute({
      orgName: 'Northstar',
      region: 'eu-central',
      auditAlerts: true,
    });

    const out = document.querySelector('[data-testid="state-out"]')!.textContent;
    expect(out).toBe(
      'plan=enterprise sso=true tab=security cycle=annual seats=9 exported=true saved=Northstar|eu-central|true',
    );
  });

  it('executes Formik/TanStack controlled forms with validation errors and TanStack Router validateSearch query navigation', async () => {
    window.history.replaceState({}, '', '/');
    const { tools, mc } = createMockModelContext();

    const manifest: FrontdoorManifest = {
      irVersion: '0.1',
      app: { name: 'tanstack-formik-runtime', framework: 'react' },
      routes: [
        { id: 'route:/', path: '/', title: 'Home', params: [] },
        { id: 'route:/orders', path: '/orders', title: 'Orders', params: [] },
      ],
      actions: [
        {
          id: 'action:go_to_orders',
          name: 'go_to_orders',
          description: 'Navigate to orders with optional search filters.',
          kind: 'navigate',
          routeId: 'route:/',
          bindingId: 'fd-link-orders',
          target: '/orders',
          inputSchema: {
            type: 'object',
            properties: {
              status: { type: 'string', enum: ['open', 'paid'] },
              page: { type: 'integer', minimum: 1 },
            },
            additionalProperties: false,
          },
          guardrails: { confirm: false },
        },
        {
          id: 'action:create_order',
          name: 'create_order',
          description: 'Submit controlled Formik/TanStack order form.',
          kind: 'submit',
          routeId: 'route:/orders',
          bindingId: 'fd-order-form',
          inputSchema: {
            type: 'object',
            properties: {
              customerEmail: { type: 'string' },
              seats: { type: 'integer', minimum: 1 },
            },
            required: ['customerEmail', 'seats'],
            additionalProperties: false,
          },
          guardrails: { confirm: false },
        },
      ],
    };

    function MiniRouterAndFormApp() {
      const [loc, setLoc] = useState(() => `${window.location.pathname}${window.location.search}`);
      const [email, setEmail] = useState('');
      const [seats, setSeats] = useState('1');
      const [err, setErr] = useState('');
      const [created, setCreated] = useState('');

      React.useEffect(() => {
        const onPop = () => setLoc(`${window.location.pathname}${window.location.search}`);
        window.addEventListener('popstate', onPop);
        return () => window.removeEventListener('popstate', onPop);
      }, []);

      const pathname = loc.split('?')[0];

      return (
        <FrontdoorProvider manifest={manifest} modelContext={mc}>
          <nav>
            <a
              href="/orders"
              data-fd-id="fd-link-orders"
              onClick={(e) => {
                e.preventDefault();
                window.history.pushState({}, '', '/orders');
                window.dispatchEvent(new PopStateEvent('popstate'));
              }}
            >
              Orders
            </a>
          </nav>
          {pathname === '/orders' && (
            <section>
              <h1>Orders ({loc})</h1>
              <form
                data-fd-id="fd-order-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!email.includes('@')) {
                    setErr('Customer email must contain @');
                    return;
                  }
                  setErr('');
                  setCreated(`${email}:${seats}`);
                }}
              >
                {err && <div role="alert">{err}</div>}
                <input
                  name="customerEmail"
                  aria-invalid={err ? 'true' : 'false'}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <input name="seats" type="number" value={seats} onChange={(e) => setSeats(e.target.value)} />
                <button type="submit">Create order</button>
              </form>
              {created && <output data-testid="order-created">{created}</output>}
            </section>
          )}
        </FrontdoorProvider>
      );
    }

    render(<MiniRouterAndFormApp />);

    // 1. Navigate to /orders with TanStack validateSearch query params
    const navRes = await tools.get('go_to_orders')!.execute({ status: 'paid', page: 2 });
    const navJson = JSON.parse(navRes.content[0]!.text) as { ok: boolean; url: string };
    expect(navJson.ok).toBe(true);
    expect(navJson.url).toBe('/orders?status=paid&page=2');
    expect(document.body.textContent).toContain('Orders (/orders?status=paid&page=2)');

    // 2. Route-scoped form tool is now live; invalid email reports app error
    const badRes = await tools.get('create_order')!.execute({ customerEmail: 'invalid-email', seats: 3 });
    const badJson = JSON.parse(badRes.content[0]!.text) as { ok: boolean; errors?: { message: string }[] };
    expect(badJson.ok).toBe(false);
    expect(badJson.errors?.some((e) => e.message.includes('Customer email must contain @'))).toBe(true);

    // 3. Valid email succeeds
    const okRes = await tools.get('create_order')!.execute({ customerEmail: 'ops@acme.dev', seats: 12 });
    const okJson = JSON.parse(okRes.content[0]!.text) as { ok: boolean };
    expect(okJson.ok).toBe(true);
    expect(document.querySelector('[data-testid="order-created"]')?.textContent).toBe('ops@acme.dev:12');
  });

  it('says so when a slider cannot take the value, instead of reporting the nearest one as success', async () => {
    window.history.replaceState({}, '', '/');
    const manifest: FrontdoorManifest = {
      irVersion: '0.1',
      app: { name: 'sliders', framework: 'react' },
      routes: [{ id: 'route:/', path: '/', title: 'Home', params: [] }],
      actions: ['aria'].map((kind) => ({
        id: `action:set_${kind}`,
        name: `set_${kind}`,
        description: 'Budget.',
        kind: 'input',
        bindingId: `fd-${kind}`,
        inputSchema: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] },
        guardrails: { confirm: false },
      })),
    };
    function Sliders() {
      const [aria, setAria] = useState(20);
      return (
        <FrontdoorProvider manifest={manifest} modelContext={null}>
          <span data-fd-id="fd-aria">
            <span
              role="slider"
              tabIndex={0}
              aria-valuenow={aria}
              onKeyDown={(e) => setAria((v) => (e.key === 'ArrowRight' ? v + 20 : v - 20))}
            />
          </span>
          <output>{aria}</output>
        </FrontdoorProvider>
      );
    }
    render(<Sliders />);
    const call = (name: string, value: number) => window.__frontdoor!.callTool(name, { value });

    expect((await call('set_aria', 80)).isError).toBeUndefined();
    expect(document.querySelector('output')!.textContent).toBe('80');
    expect((await call('set_aria', 50)).isError).toBe(true);
  });

  it.each([
    ['the URL changes late', 300, 0],
    ['the page renders late', 0, 300],
  ])('waits for the new page when %s', async (_, urlDelay, renderDelay) => {
    window.history.replaceState({}, '', '/');
    const manifest: FrontdoorManifest = {
      irVersion: '0.1',
      app: { name: 'slow-router', framework: 'react' },
      routes: ['/', '/orders'].map((path) => ({ id: `route:${path}`, path, title: path, params: [] })),
      actions: [
        {
          id: 'action:go_to_orders',
          name: 'go_to_orders',
          description: 'Open orders.',
          kind: 'navigate',
          target: '/orders',
          bindingId: 'fd-orders',
          inputSchema: { type: 'object', properties: {} },
          guardrails: { confirm: false },
        },
      ],
    };
    function SlowApp() {
      const [page, setPage] = useState('Home');
      return (
        <FrontdoorProvider manifest={manifest} modelContext={null}>
          <a
            href="/orders"
            data-fd-id="fd-orders"
            onClick={(e) => {
              e.preventDefault();
              setTimeout(() => {
                window.history.pushState({}, '', '/orders');
                setTimeout(() => setPage('Orders'), renderDelay);
              }, urlDelay);
            }}
          >
            Orders
          </a>
          <main key={page}>{page}</main>
        </FrontdoorProvider>
      );
    }
    render(<SlowApp />);
    const result = await window.__frontdoor!.callTool('go_to_orders');
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, url: '/orders' });
    expect(document.querySelector('main')!.textContent).toBe('Orders');
  });
});
