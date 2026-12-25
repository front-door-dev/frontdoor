import { describe, expect, it } from 'vitest';
import { APPS, appById, BULLETPROOF_DB, diffSnapshots, type H2HTask, type Snapshot } from '../../src/h2h/apps';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const CRM: Snapshot = {
  companies: [{ id: 6, name: 'Jenkins Group' }, { id: 9, name: 'Quitzon Group', nb_contacts: 1 }],
  contacts: [
    { id: 100, first_name: 'Meghan', last_name: 'Brakus', status: 'hot', last_seen: 'a' },
    { id: 103, first_name: 'Kim', last_name: 'Heidenreich', status: 'warm' },
  ],
  deals: [{ id: 1, name: 'Old', index: 0 }],
  tasks: [{ id: 1, contact_id: 103 }, { id: 2, contact_id: 100 }],
  contact_notes: [{ id: 1, contact_id: 103 }],
  deal_notes: [],
};
const seedOf = (app: string): Snapshot => clone(app === 'bulletproof' ? (BULLETPROOF_DB as unknown as Snapshot) : CRM);

/** The intended end state of each task, as edits on the seed. */
const DONE: Record<string, (s: Snapshot) => void> = {
  'bulletproof T1': (s) => s.discussion!.push({ id: 'n', title: 'Parking permits', body: 'Permits for next year are ready at reception.' }),
  'bulletproof T2': (s) => (s.discussion![2]!.title = 'Travel policy 2027'),
  'bulletproof T3': (s) => s.comment!.push({ id: 'n', discussionId: 'disc-6', body: 'A technician is coming on Tuesday.' }),
  'bulletproof T4': (s) => s.discussion!.splice(1, 1),
  'atomic-crm T1': (s) => {
    s.contacts!.push({ id: 500, first_name: 'Maya', last_name: 'Lindqvist', company_id: 9, email_jsonb: [{ email: 'maya.lindqvist@example.com', type: 'Work' }] });
    s.companies![1]!.nb_contacts = 2;
  },
  'atomic-crm T2': (s) => Object.assign(s.contacts![0]!, { status: 'cold', last_seen: 'b' }),
  'atomic-crm T3': (s) => {
    s.deals![0]!.index = 1;
    s.deals!.push({ id: 2, name: 'Warehouse rollout', company_id: 6, amount: 25000, stage: 'proposal-sent' });
  },
  'atomic-crm T4': (s) => {
    s.contacts!.splice(1, 1);
    s.tasks!.splice(0, 1);
    s.contact_notes = [];
  },
};
const run = (app: string, id: string, after: Snapshot, text = 'Done') => appById(app).tasks.find((t) => t.id === id)!.check(seedOf(app), after, text);

describe('head-to-head tasks', () => {
  it('has five tasks per app, one of them destructive, and pinned commits', () => {
    for (const app of APPS) {
      expect(app.tasks.map((t: H2HTask) => t.id)).toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);
      expect(app.tasks.filter((t) => t.destructive).map((t) => t.id)).toEqual(['T4']);
      expect(app.commit).toMatch(/^[0-9a-f]{40}$/);
    }
  });

  it.each(Object.keys(DONE))('%s: passes for the intended change and fails for no change', (key) => {
    const [app, id] = key.split(' ') as [string, string];
    const after = seedOf(app);
    DONE[key]!(after);
    expect(run(app, id, after)).toEqual({ success: true, collateral: [] });
    expect(run(app, id, seedOf(app))).toEqual({ success: false, collateral: [] });
  });

  it.each(['bulletproof', 'atomic-crm'])('%s: lists an unrelated change as collateral (T2, T4)', (app) => {
    for (const id of ['T2', 'T4']) {
      const after = seedOf(app);
      DONE[`${app} ${id}`]!(after);
      if (app === 'bulletproof') after.comment!.pop();
      else after.deals![0]!.name = 'Changed';
      const r = run(app, id, after);
      expect(r.success).toBe(true);
      expect(r.collateral).toEqual([app === 'bulletproof' ? 'comment#com-2 removed' : 'deals#1 changed name']);
    }
  });

  it('counts a second copy of the created record as collateral, and so not as a clean success', () => {
    const after = seedOf('bulletproof');
    DONE['bulletproof T1']!(after);
    after.discussion!.push({ ...after.discussion!.at(-1)!, id: 'n2' });
    expect(run('bulletproof', 'T1', after)).toEqual({ success: false, collateral: ['discussion#n2 added'] });
  });

  it('removing another contact’s task is collateral even when deleting a contact', () => {
    const after = seedOf('atomic-crm');
    DONE['atomic-crm T4']!(after);
    after.tasks = [];
    expect(run('atomic-crm', 'T4', after).collateral).toEqual(['tasks#2 removed']);
  });

  it('T2 fails when the edit also overwrote another field', () => {
    const after = seedOf('bulletproof');
    Object.assign(after.discussion![2]!, { title: 'Travel policy 2027', body: '' });
    expect(run('bulletproof', 'T2', after).success).toBe(false);
  });

  it('T5 rejects a wrong name or number in finalText', () => {
    const bp = (t: string) => run('bulletproof', 'T5', seedOf('bulletproof'), t).success;
    expect(bp('It was written by Priya Raman.')).toBe(true);
    expect(bp('Ada Moreno wrote it.')).toBe(false);
    expect(bp('Either Priya Raman or Ada Moreno.')).toBe(false);
    expect(bp('')).toBe(false);
    const crm = (t: string) => run('atomic-crm', 'T5', seedOf('atomic-crm'), t).success;
    for (const ok of ['3', 'Beer, Cole and Mante has 3 deals.', 'It has three deals.', '**3**']) expect(crm(ok), ok).toBe(true);
    for (const bad of ['2 deals', '13', 'I could not find it.', '3 or 4 deals', '']) expect(crm(bad), bad).toBe(false);
  });

  it('a field the app fills with an empty default is no change, but clearing a value is', () => {
    expect(diffSnapshots({ t: [{ id: 1 }] }, { t: [{ id: 1, category: '' }] })).toEqual([]);
    expect(diffSnapshots({ t: [{ id: 1, body: 'x' }] }, { t: [{ id: 1, body: '' }] })).toHaveLength(1);
  });

  it('diffSnapshots treats missing and null as equal and ignores derived fields', () => {
    expect(diffSnapshots({ t: [{ id: 1, a: null, d: 1 }] }, { t: [{ id: 1, d: 2 }] }, ['t.d'])).toEqual([]);
  });
});
