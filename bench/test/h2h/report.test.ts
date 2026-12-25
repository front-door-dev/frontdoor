import { describe, expect, it } from 'vitest';
import type { BuildRecord } from '../../src/h2h/author';
import { decide, renderH2H } from '../../src/h2h/report';
import { planPhase, type H2HRun, type Phase } from '../../src/h2h/run';

type Rates = Partial<Record<Phase, Partial<Record<string, number>>>>;

/** Complete phases in which each arm succeeds in the given share of its runs, spread evenly over apps and builds. */
function runs(rates: Rates, tweak: (r: H2HRun) => H2HRun = (r) => r): H2HRun[] {
  return (['reliability', 'drift-untouched', 'drift-repaired'] as const).flatMap((phase) => {
    const seen: Record<string, number> = {};
    return planPhase(phase).map((p) => {
      const rate = rates[phase]?.[p.arm] ?? 0.5;
      const i = (seen[p.arm] = (seen[p.arm] ?? 0) + 1);
      const success = Math.floor(i * rate + 1e-9) > Math.floor((i - 1) * rate + 1e-9);
      return tweak({
        ...p, success, collateral: [], approvals: 0, ungated: false, ...(success ? {} : { failure: 'silent-wrong' as const }),
        turns: 4, failedCalls: 0, ms: 1000, usd: 0.1, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      });
    });
  });
}
const builds = (repairUsd = 3): BuildRecord[] =>
  ['bulletproof', 'atomic-crm'].flatMap((app) =>
    (['frontdoor', 'claude-code', 'webmcpify'] as const).flatMap((arm) =>
      ([1, 2, 3] as const).flatMap((build) =>
        (arm === 'frontdoor' ? (['initial'] as const) : (['initial', 'repaired'] as const)).map((stage) => ({
          app, arm, build, stage, usd: stage === 'repaired' ? repairUsd : 5, ms: 60_000, linesAdded: 10, linesRemoved: 1, interventions: 0, buildPasses: true, patchFile: 'x',
        })),
      ),
    ),
  );
const WIN: Rates = {
  reliability: { frontdoor: 0.9, 'claude-code': 0.9, webmcpify: 0.9 },
  'drift-untouched': { frontdoor: 0.9, 'claude-code': 0.5, webmcpify: 0.5 },
  'drift-repaired': { 'claude-code': 0.9, webmcpify: 0.9 },
};
const noAtomic = (r: H2HRun): H2HRun => (r.arm === 'frontdoor' && r.app === 'atomic-crm' ? { ...r, success: false } : r);

describe('decide', () => {
  it('advantage: drift well ahead of both rivals, reliability level, repair not cheap', () => {
    expect(decide(runs(WIN), builds())).toBe('advantage');
  });
  it('weak-coverage: drift ahead, reliability 20 points behind a rival', () => {
    expect(decide(runs({ ...WIN, reliability: { frontdoor: 0.6, 'claude-code': 0.9, webmcpify: 0.6 } }), builds())).toBe('weak-coverage');
  });
  it('agents-good-enough: one rival ties on drift, or beats Frontdoor', () => {
    for (const rival of [0.85, 1]) expect(decide(runs({ ...WIN, 'drift-untouched': { frontdoor: 0.7, 'claude-code': rival, webmcpify: 0.1 } }), builds())).toBe('agents-good-enough');
  });
  it('agents-good-enough: a repair under $1 brings a rival level', () => {
    expect(decide(runs(WIN), builds(0.99))).toBe('agents-good-enough');
    expect(decide(runs(WIN), builds(1))).toBe('advantage');
  });
  it('a cheap repair that does not bring a rival level changes nothing', () => {
    expect(decide(runs({ ...WIN, 'drift-repaired': { 'claude-code': 0.6, webmcpify: 0.6 } }), builds(0.5))).toBe('advantage');
  });
  it('narrow-claim: Frontdoor finishes nothing on atomic-crm', () => {
    expect(decide(runs({ ...WIN, 'drift-untouched': { frontdoor: 1, 'claude-code': 0.1, webmcpify: 0.1 } }, noAtomic), builds())).toBe('narrow-claim');
  });
  it('the lower row wins when two match', () => {
    // Ties on drift and no atomic-crm success at all.
    expect(decide(runs({ ...WIN, 'drift-untouched': { frontdoor: 0.5, 'claude-code': 0.5, webmcpify: 0.5 } }, noAtomic), builds(0.5))).toBe('narrow-claim');
  });
  it('a 19-point gap is a tie and a 20-point gap is not', () => {
    const at = (rival: number) => decide(runs({ ...WIN, 'drift-untouched': { frontdoor: 0.8, 'claude-code': rival, webmcpify: 0 } }), builds());
    expect(at(0.6)).toBe('advantage');
    expect(at(37 / 60)).toBe('agents-good-enough');
  });
  it('no matching row gives inconclusive: a phase is missing or was cut short', () => {
    const all = runs(WIN);
    expect(decide(all.slice(0, -1), builds())).toBe('inconclusive');
    expect(decide(all.filter((r) => r.phase !== 'drift-repaired'), builds())).toBe('inconclusive');
    expect(decide(all, [])).toBe('inconclusive');
    expect(decide([], [])).toBe('inconclusive');
  });
});

describe('renderH2H', () => {
  const md = renderH2H(runs(WIN), builds());
  const rows = (arm: string) => md.split('\n').filter((l) => l.startsWith('|') && l.includes(`| ${arm} |`));

  it('shows per-app and per-build success, not only the pooled rate', () => {
    expect(md).toMatch(/\| reliability \| both \| frontdoor \| 81\/90 \(90%\) \|/);
    for (const app of ['bulletproof', 'atomic-crm']) expect(md).toMatch(new RegExp(`\\| reliability \\| ${app} \\| frontdoor \\| \\d+/45 \\(\\d+%\\) \\| \\d+/15, \\d+/15, \\d+/15 \\|`));
  });

  it('prints failures for Frontdoor as prominently as for rivals', () => {
    const failures = md.slice(md.indexOf('## Failures'));
    const cols = (arm: string) => failures.split('\n').filter((l) => l.includes(`| ${arm} |`)).map((l) => l.split('|').length);
    expect(cols('frontdoor').length).toBeGreaterThan(0);
    expect(new Set([...cols('frontdoor'), ...cols('claude-code'), ...cols('webmcpify')]).size).toBe(1);
    expect(rows('frontdoor').length).toBeGreaterThan(5);
  });

  it('names the verdict, limits the claim to these two apps, and renders with no data', () => {
    expect(md).toContain('advantage');
    expect(md).toMatch(/these two apps/);
    expect(renderH2H([], [])).toContain('inconclusive');
    expect(renderH2H([], [], { 'bulletproof/claude-code-1': ['Yes, delete it'] })).toContain('bulletproof/claude-code-1: Yes, delete it');
  });
});
