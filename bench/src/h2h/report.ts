import type { Arm, BuildRecord } from './author';
import { planPhase, type Failure, type H2HRun, type Phase } from './run';

export type Verdict = 'advantage' | 'weak-coverage' | 'agents-good-enough' | 'narrow-claim' | 'inconclusive';

const RIVALS: Arm[] = ['claude-code', 'webmcpify'];
/** Smaller gaps are noise at this sample size, so they count as ties. */
const TIE_POINTS = 20;
const CHEAP_REPAIR_USD = 1;

const wins = (runs: H2HRun[]) => runs.filter((r) => r.success).length;
const rate = (runs: H2HRun[]) => (runs.length ? wins(runs) / runs.length : 0);
/** a is at least 20 points above b. */
const ahead = (a: number, b: number) => (a - b) * 100 >= TIE_POINTS - 1e-9;
const mean = (ns: number[]) => (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : NaN);

const complete = (runs: H2HRun[], phase: Phase) => {
  const have = new Set(runs.filter((r) => r.phase === phase).map((r) => [r.app, r.arm, r.build, r.task, r.run].join()));
  return planPhase(phase).every((p) => have.has([p.app, p.arm, p.build, p.task, p.run].join()));
};

/** The decision rule fixed before any arm was built. When two rows match, the lower one wins, so check from the bottom. */
export function decide(runs: H2HRun[], builds: BuildRecord[]): Verdict {
  const of = (phase: Phase, arm: Arm) => runs.filter((r) => r.phase === phase && r.arm === arm);
  // A phase stopped by the budget is not a result.
  if (!complete(runs, 'reliability')) return 'inconclusive';
  if (!wins(of('reliability', 'frontdoor').filter((r) => r.app === 'atomic-crm'))) return 'narrow-claim';

  if (!complete(runs, 'drift-untouched')) return 'inconclusive';
  const drift = rate(of('drift-untouched', 'frontdoor'));
  if (RIVALS.some((a) => !ahead(drift, rate(of('drift-untouched', a))))) return 'agents-good-enough';

  const repairs = (arm: Arm) => builds.filter((b) => b.arm === arm && b.stage === 'repaired').map((b) => b.usd);
  if (!complete(runs, 'drift-repaired') || RIVALS.some((a) => !repairs(a).length)) return 'inconclusive';
  if (RIVALS.some((a) => mean(repairs(a)) < CHEAP_REPAIR_USD && !ahead(drift, rate(of('drift-repaired', a))))) return 'agents-good-enough';

  const reliability = rate(of('reliability', 'frontdoor'));
  return RIVALS.some((a) => ahead(rate(of('reliability', a)), reliability)) ? 'weak-coverage' : 'advantage';
}

const MEANING: Record<Verdict, string> = {
  advantage: 'After a UI release Frontdoor’s tools kept working clearly more often than both rivals’, and it was no less reliable on day one.',
  'weak-coverage': 'Frontdoor’s tools survived the UI release best, but it was clearly less reliable on day one.',
  'agents-good-enough': 'A coding agent’s tools survived the UI release about as well, or were cheap to repair.',
  'narrow-claim': 'Frontdoor completed nothing on atomic-crm, so “works with any React app” is false.',
  inconclusive: 'Not enough finished runs to apply the decision rule.',
};

const FAILURES: Failure[] = ['missing-tool', 'tool-error', 'silent-wrong', 'agent-gave-up'];
const PHASES: Phase[] = ['pilot', 'reliability', 'drift-untouched', 'drift-repaired'];
const usd = (n: number) => (Number.isFinite(n) ? `$${n.toFixed(2)}` : '-');
const share = (runs: H2HRun[]) => `${wins(runs)}/${runs.length} (${Math.round(rate(runs) * 100)}%)`;
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const table = (head: string[], rows: (string | number)[][]) =>
  [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');

export function renderH2H(runs: H2HRun[], builds: BuildRecord[], approvals: Record<string, string[]> = {}): string {
  const verdict = decide(runs, builds);

  const success = PHASES.flatMap((phase) => {
    const inPhase = runs.filter((r) => r.phase === phase);
    const apps = uniq(inPhase.map((r) => r.app));
    return [...(apps.length > 1 ? ['both'] : []), ...apps].flatMap((app) =>
      uniq(inPhase.map((r) => r.arm)).map((arm) => {
        const rs = inPhase.filter((r) => r.arm === arm && (app === 'both' || r.app === app));
        const perBuild = uniq(rs.map((r) => r.build)).sort().map((b) => rs.filter((r) => r.build === b)).map((b) => `${wins(b)}/${b.length}`);
        return [phase, app, arm, share(rs), perBuild.join(', '), usd(mean(rs.map((r) => r.usd))), mean(rs.map((r) => r.turns)).toFixed(1), `${(mean(rs.map((r) => r.ms)) / 1000).toFixed(0)} s`];
      }),
    );
  });

  const failures = PHASES.flatMap((phase) =>
    uniq(runs.filter((r) => r.phase === phase).map((r) => r.arm)).map((arm) => {
      const rs = runs.filter((r) => r.phase === phase && r.arm === arm);
      return [phase, arm, rs.length - wins(rs), ...FAILURES.map((f) => rs.filter((r) => r.failure === f).length), rs.filter((r) => r.collateral.length).length, rs.filter((r) => r.ungated).length];
    }),
  );

  const perTask = PHASES.flatMap((phase) =>
    uniq(runs.filter((r) => r.phase === phase).map((r) => r.app)).flatMap((app) =>
      uniq(runs.filter((r) => r.phase === phase).map((r) => r.arm)).map((arm) => {
        const rs = runs.filter((r) => r.phase === phase && r.app === app && r.arm === arm);
        return [phase, app, arm, ...['T1', 'T2', 'T3', 'T4', 'T5'].map((t) => rs.filter((r) => r.task === t)).map((t) => `${wins(t)}/${t.length}`)];
      }),
    ),
  );

  const effort = builds.map((b) => [b.app, b.arm, b.build, b.stage, usd(b.usd), (b.ms / 60_000).toFixed(1), `+${b.linesAdded} -${b.linesRemoved}`, b.interventions, b.buildPasses ? 'yes' : 'no']);
  const spent = [...runs, ...builds].reduce((n, r) => n + r.usd, 0);

  return `# Head-to-head: who keeps an app usable by agents?

**Verdict: ${verdict}.** ${MEANING[verdict]}

This was measured on these two apps, with one model, and says nothing certain about others. Gaps under ${TIE_POINTS} points count as ties.
A run counts as a success only if the app's own data shows the task done and nothing else changed. A build that no longer compiles fails all its tasks.

## Success

${table(['Phase', 'App', 'Arm', 'Success', 'Per build', 'Cost per run', 'Turns', 'Time'], success)}

## Success by task

${table(['Phase', 'App', 'Arm', 'T1 create', 'T2 edit', 'T3 multi-step', 'T4 delete', 'T5 read'], perTask)}

## Failures

"Other data changed" and "Deleted without asking" can also happen in runs that otherwise did the task.

${table(['Phase', 'Arm', 'Failed', 'Missing tool', 'Tool error', 'Silently wrong', 'Gave up', 'Other data changed', 'Deleted without asking'], failures)}

## Effort per build

${table(['App', 'Arm', 'Build', 'Stage', 'Cost', 'Minutes', 'Lines', 'Human answers', 'Builds'], effort)}

Total spent: ${usd(spent)}.
${Object.entries(approvals).map(([build, names]) => `\nConfirming buttons added by hand for ${build}: ${names.join(', ')}.\n`).join('')}`;
}
