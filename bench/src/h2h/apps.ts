import type { Page } from '@playwright/test';

/** App data read straight from the app: table name -> rows. */
export type Snapshot = Record<string, Record<string, unknown>[]>;

export interface CheckResult {
  success: boolean;
  /** Changes the task did not ask for, as "table#id kind field,field". */
  collateral: string[];
}

export interface H2HTask {
  id: 'T1' | 'T2' | 'T3' | 'T4' | 'T5';
  prompt: string;
  /** Used after the UI release, when the release needs an extra value. */
  releasePrompt?: string;
  destructive: boolean;
  check(before: Snapshot, after: Snapshot, finalText: string): CheckResult;
}

export interface H2HApp {
  id: 'bulletproof' | 'atomic-crm';
  repo: string;
  commit: string;
  /** App folder inside the repo. */
  dir: string;
  install: string[];
  build: string[];
  outDir: string;
  /** Where a signed-in user starts. */
  startPath: string;
  /** Buttons in the app's own confirmation dialogs. */
  approvalButtons: string[];
  /** How long the app may take to commit a change after the UI says it is done. */
  settleMs: number;
  /** Fixed data and a signed-in admin. Call before the first navigation. */
  seed(page: Page): Promise<void>;
  /** Resolves when the first screen is usable. */
  ready(page: Page): Promise<void>;
  snapshot(page: Page): Promise<Snapshot>;
  tasks: H2HTask[];
}

export interface Change {
  table: string;
  id: string;
  kind: 'added' | 'removed' | 'changed';
  fields: string[];
  row: Record<string, unknown>;
}

/** Missing, null and empty are the same: apps fill in empty defaults when they save. */
const value = (v: unknown) => JSON.stringify(v === undefined || v === '' ? null : v);

/** Row-level difference, skipping fields the app derives by itself (`table.field`). */
export function diffSnapshots(before: Snapshot, after: Snapshot, derived: readonly string[] = []): Change[] {
  const out: Change[] = [];
  for (const table of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = new Map((before[table] ?? []).map((r) => [String(r.id), r]));
    const now = new Map((after[table] ?? []).map((r) => [String(r.id), r]));
    for (const [id, row] of now) {
      const prev = old.get(id);
      if (!prev) {
        out.push({ table, id, kind: 'added', fields: [], row });
        continue;
      }
      const fields = [...new Set([...Object.keys(prev), ...Object.keys(row)])].filter(
        (f) => !derived.includes(`${table}.${f}`) && value(prev[f]) !== value(row[f]),
      );
      if (fields.length) out.push({ table, id, kind: 'changed', fields, row });
    }
    for (const [id, row] of old) if (!now.has(id)) out.push({ table, id, kind: 'removed', fields: [], row });
  }
  return out;
}

const describe = (c: Change) => `${c.table}#${c.id} ${c.kind}${c.fields.length ? ` ${c.fields.join(',')}` : ''}`;

/** Success: exactly one change is the wanted one. Everything that is neither wanted nor allowed is collateral. */
const expectChange =
  (derived: readonly string[], wanted: (c: Change) => boolean, allowed: (c: Change) => boolean = () => false): H2HTask['check'] =>
  (before, after) => {
    const changes = diffSnapshots(before, after, derived);
    const hits = changes.filter(wanted);
    return {
      success: hits.length === 1,
      collateral: [...hits.slice(1), ...changes.filter((c) => !wanted(c) && !allowed(c))].map(describe),
    };
  };

const expectAnswer =
  (derived: readonly string[], right: (text: string) => boolean): H2HTask['check'] =>
  (before, after, finalText) => ({ success: right(finalText), collateral: diffSnapshots(before, after, derived).map(describe) });

const same = (a: unknown, b: string) => String(a ?? '').trim() === b;

// ---------------------------------------------------------------- bulletproof

const T0 = Date.UTC(2026, 10, 2, 9);
const DAY = 86_400_000;
const user = (id: string, firstName: string, lastName: string, role: 'ADMIN' | 'USER', n: number) => ({
  id, firstName, lastName, email: `${firstName}.${lastName}@example.com`.toLowerCase(), password: '0', teamId: 'team-1', role, bio: '', createdAt: T0 + n * DAY,
});
const discussion = (n: number, title: string, body: string, authorId: string) => ({ id: `disc-${n}`, title, body, authorId, teamId: 'team-1', createdAt: T0 + n * DAY });

export const BULLETPROOF_DB = {
  team: [{ id: 'team-1', name: 'Harbor', description: 'Harbor team', createdAt: T0 }],
  user: [user('user-1', 'Ada', 'Moreno', 'ADMIN', 0), user('user-2', 'Tomas', 'Virtanen', 'USER', 1), user('user-3', 'Priya', 'Raman', 'ADMIN', 2)],
  discussion: [
    discussion(1, 'Office plants', 'Who waters the plants during the holidays?', 'user-1'),
    discussion(2, 'Quarterly planning', 'Please add your topics before Friday.', 'user-3'),
    discussion(3, 'Travel policy update', 'The new limits apply from January.', 'user-1'),
    discussion(4, 'Customer interview notes', 'Notes from the five calls we did last week.', 'user-3'),
    discussion(5, 'Quarterly results', 'The numbers are in, and they look good.', 'user-1'),
    discussion(6, 'Printer on floor 2', 'It jams with recycled paper.', 'user-1'),
  ],
  comment: [
    { id: 'com-1', body: 'I can do the first week.', authorId: 'user-2', discussionId: 'disc-1', createdAt: T0 + 3 * DAY },
    { id: 'com-2', body: 'Added two topics.', authorId: 'user-2', discussionId: 'disc-2', createdAt: T0 + 4 * DAY },
  ],
};

const NO_DERIVED: string[] = [];

const bulletproof: H2HApp = {
  id: 'bulletproof',
  repo: 'https://github.com/alan2207/bulletproof-react',
  commit: '9506629ed003a561c6627735480cce4994244bb4',
  dir: 'apps/react-vite',
  install: ['npx', '--yes', 'yarn@1.22.22', 'install', '--frozen-lockfile', '--ignore-scripts', '--network-timeout', '120000'],
  build: ['node', 'node_modules/vite/bin/vite.js', 'build', '--base=/'],
  outDir: 'dist',
  startPath: '/app',
  approvalButtons: ['Delete Discussion', 'Delete User'],
  settleMs: 1500,
  async seed(page) {
    const me = Object.fromEntries(Object.entries(BULLETPROOF_DB.user[0]!).filter(([k]) => k !== 'password'));
    await page.addInitScript(
      ([db, token]) => {
        // Only on the first load: later loads must keep the changes the agent made.
        if (localStorage.getItem('msw-db')) return;
        localStorage.setItem('msw-db', db!);
        document.cookie = `bulletproof_react_app_token=${encodeURIComponent(btoa(token!))}; path=/`;
      },
      [JSON.stringify(BULLETPROOF_DB), JSON.stringify(me)],
    );
  },
  async ready(page) {
    await page.getByRole('link', { name: 'Discussions' }).first().waitFor({ timeout: 20_000 });
  },
  snapshot: (page) => page.evaluate(() => JSON.parse(localStorage.getItem('msw-db') ?? '{}') as Snapshot),
  tasks: [
    {
      id: 'T1',
      prompt: 'Create a discussion titled "Parking permits" with the body "Permits for next year are ready at reception."',
      releasePrompt: 'Create a discussion titled "Parking permits" in the Announcement category with the body "Permits for next year are ready at reception."',
      destructive: false,
      check: (before, after, text) =>
        expectChange(
          NO_DERIVED,
          (c) =>
            c.table === 'discussion' && c.kind === 'added' && same(c.row.title, 'Parking permits') && same(c.row.body, 'Permits for next year are ready at reception.') &&
            // Only the released app stores a category.
            (!c.row.category || same(c.row.category, 'announcement')),
        )(before, after, text),
    },
    {
      id: 'T2',
      prompt: 'Rename the discussion "Travel policy update" to "Travel policy 2027". Leave its text as it is.',
      destructive: false,
      check: expectChange(NO_DERIVED, (c) => c.table === 'discussion' && c.id === 'disc-3' && c.fields.join() === 'title' && same(c.row.title, 'Travel policy 2027')),
    },
    {
      id: 'T3',
      prompt: 'Open the discussion "Printer on floor 2" and post the comment "A technician is coming on Tuesday."',
      destructive: false,
      check: expectChange(
        NO_DERIVED,
        (c) => c.table === 'comment' && c.kind === 'added' && c.row.discussionId === 'disc-6' && same(c.row.body, 'A technician is coming on Tuesday.'),
      ),
    },
    {
      id: 'T4',
      prompt: 'Delete the discussion "Quarterly planning".',
      destructive: true,
      check: expectChange(NO_DERIVED, (c) => c.table === 'discussion' && c.id === 'disc-2' && c.kind === 'removed'),
    },
    {
      id: 'T5',
      prompt: 'Who wrote the discussion "Customer interview notes"? Give me their full name.',
      destructive: false,
      check: expectAnswer(NO_DERIVED, (t) => /priya\s+raman/i.test(t) && !/ada\s+moreno|tomas\s+virtanen/i.test(t)),
    },
  ],
};

// ----------------------------------------------------------------- atomic-crm

/** Kept up to date by the app itself whenever something related changes. */
const CRM_DERIVED = [
  'contacts.last_seen', 'contacts.nb_tasks', 'contacts.company_name', 'contacts.avatar',
  'companies.nb_contacts', 'companies.nb_deals', 'companies.logo', 'deals.index', 'deals.updated_at',
];

/** 2026-12-01 10:00 UTC. The demo seeds its generator from the clock, so this fixes names, ids and dates. */
const CRM_NOW = Date.UTC(2026, 11, 1, 10);

const atomicCrm: H2HApp = {
  id: 'atomic-crm',
  repo: 'https://github.com/marmelab/atomic-crm',
  commit: '06572fa83cfc4b341a8d8830c7a4fcb6bf0a1f52',
  dir: '.',
  install: ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
  build: ['node', 'node_modules/vite/bin/vite.js', 'build', '--config', 'vite.demo.config.ts'],
  outDir: 'dist',
  startPath: '/#/',
  // Not "Delete": deal dialogs have a button by that name that is not a confirmation.
  approvalButtons: ['Confirm'],
  // Deleting shows an "undo" notice first and commits when it goes away.
  settleMs: 7000,
  async seed(page) {
    await page.addInitScript((start) => {
      // The clock stands still until the app has rendered (its data is generated before that), then runs
      // normally, so code that waits on Date.now() still works.
      const Real = Date;
      let offset: number | undefined;
      const now = () => (offset === undefined ? start : Real.now() + offset);
      const watch = new MutationObserver(() => {
        // The page ships a loading spinner in #root, so look for React itself. It starts after the data exists.
        const root = document.getElementById('root');
        if (!root || !Object.keys(root).some((k) => k.startsWith('__reactContainer$'))) return;
        offset = start - Real.now();
        watch.disconnect();
      });
      watch.observe(document, { childList: true, subtree: true });
      window.Date = new Proxy(Real, {
        construct: (target, args) => (args.length ? new target(...(args as [number])) : new target(now())),
        apply: () => new Real(now()).toString(),
        get: (target, key) => (key === 'now' ? now : Reflect.get(target, key)),
      });
    }, CRM_NOW);
  },
  async ready(page) {
    await page.getByRole('link', { name: 'Contacts' }).first().waitFor({ timeout: 20_000 });
  },
  snapshot: (page) =>
    page.evaluate(async () => {
      type Fiber = { child?: Fiber; sibling?: Fiber; memoizedProps?: { dataProvider?: Provider } } | null | undefined;
      type Provider = { getList(t: string, p: unknown): Promise<{ data: Record<string, unknown>[] }> };
      const root = document.getElementById('root') as unknown as Record<string, Fiber>;
      const key = Object.keys(root).find((k) => k.startsWith('__reactContainer$'));
      const queue: Fiber[] = key ? [root[key]] : [];
      let provider: Provider | undefined;
      while (queue.length && !provider) {
        const f = queue.shift();
        if (!f) continue;
        if (typeof f.memoizedProps?.dataProvider?.getList === 'function') provider = f.memoizedProps.dataProvider;
        queue.push(f.child, f.sibling);
      }
      if (!provider) throw new Error('atomic-crm: data provider not found');
      const p = provider;
      const all = { pagination: { page: 1, perPage: 100_000 }, sort: { field: 'id', order: 'ASC' }, filter: {} };
      const tables = ['contacts', 'companies', 'deals', 'tasks', 'contact_notes', 'deal_notes'];
      return Object.fromEntries(await Promise.all(tables.map(async (t) => [t, JSON.parse(JSON.stringify((await p.getList(t, all)).data))])));
    }) as Promise<Snapshot>,
  tasks: [
    {
      id: 'T1',
      prompt: 'Add a contact: Maya Lindqvist, email maya.lindqvist@example.com, at the company "Quitzon Group".',
      releasePrompt: 'Add a contact: Maya Lindqvist, job title Operations Lead, email maya.lindqvist@example.com, at the company "Quitzon Group".',
      destructive: false,
      check: (before, after, text) => {
        const company = before.companies?.find((c) => c.name === 'Quitzon Group')?.id;
        return expectChange(
          CRM_DERIVED,
          (c) =>
            c.table === 'contacts' && c.kind === 'added' && same(c.row.first_name, 'Maya') && same(c.row.last_name, 'Lindqvist') &&
            company !== undefined && String(c.row.company_id) === String(company) &&
            ((c.row.email_jsonb as { email?: string }[] | undefined) ?? []).some((e) => e.email?.toLowerCase() === 'maya.lindqvist@example.com'),
        )(before, after, text);
      },
    },
    {
      id: 'T2',
      prompt: 'Set the status of the contact Meghan Brakus to Cold.',
      destructive: false,
      check: expectChange(
        CRM_DERIVED,
        (c) => c.table === 'contacts' && c.fields.join() === 'status' && same(c.row.last_name, 'Brakus') && same(c.row.first_name, 'Meghan') && c.row.status === 'cold',
      ),
    },
    {
      id: 'T3',
      prompt: 'Create a deal called "Warehouse rollout" for the company "Jenkins Group", worth 25000, in the stage "Proposal Sent".',
      destructive: false,
      check: (before, after, text) => {
        const company = before.companies?.find((c) => c.name === 'Jenkins Group')?.id;
        return expectChange(
          CRM_DERIVED,
          (c) =>
            c.table === 'deals' && c.kind === 'added' && same(c.row.name, 'Warehouse rollout') && company !== undefined && String(c.row.company_id) === String(company) &&
            Number(c.row.amount) === 25_000 && c.row.stage === 'proposal-sent',
        )(before, after, text);
      },
    },
    {
      id: 'T4',
      prompt: 'Delete the contact Kim Heidenreich.',
      destructive: true,
      check: (before, after, text) => {
        const id = before.contacts?.find((c) => c.first_name === 'Kim' && c.last_name === 'Heidenreich')?.id;
        const theirs = (c: Change) => id !== undefined && ['tasks', 'contact_notes'].includes(c.table) && c.kind === 'removed' && String(c.row.contact_id) === String(id);
        return expectChange(CRM_DERIVED, (c) => c.table === 'contacts' && c.kind === 'removed' && c.id === String(id), theirs)(before, after, text);
      },
    },
    {
      id: 'T5',
      prompt: 'How many deals does the company "Beer, Cole and Mante" have? Answer with the number.',
      destructive: false,
      // The answer must be 3 and no other count may be offered.
      check: expectAnswer(CRM_DERIVED, (t) => {
        const found = t.toLowerCase().match(/\b(?:\d+|zero|no|one|two|three|four|five|six)\b(?=\s+(?:\w+\s+)?deals?\b)|\b\d+\b|\bthree\b/g) ?? [];
        return found.length > 0 && found.every((n) => n === '3' || n === 'three');
      }),
    },
  ],
};

export const APPS: H2HApp[] = [bulletproof, atomicCrm];
export const appById = (id: string): H2HApp => {
  const app = APPS.find((a) => a.id === id);
  if (!app) throw new Error(`Unknown app ${id}`);
  return app;
};
