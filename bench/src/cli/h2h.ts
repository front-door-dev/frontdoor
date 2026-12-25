/**
 * Head-to-head benchmark. Everything except `plan` and `report` spends money,
 * so each of those needs --cap: the limit for ALL spending so far plus this step.
 *
 *   pnpm --filter @front-door/bench h2h plan <phase>
 *   pnpm --filter @front-door/bench h2h build <app> <arm> <1|2|3> --cap 40
 *   pnpm --filter @front-door/bench h2h release <app> <arm> <1|2|3>            (free)
 *   pnpm --filter @front-door/bench h2h repair <app> <arm> <1|2|3> --cap 250
 *   pnpm --filter @front-door/bench h2h run <pilot|reliability|drift-untouched|drift-repaired> --cap 250
 *   pnpm --filter @front-door/bench h2h report
 *
 * Credentials: ANTHROPIC_API_KEY. Working files: $H2H_WORK (default <tmp>/frontdoor-h2h).
 * If a build's own confirmation dialog uses an unusual button, list it in $H2H_WORK/approvals.json:
 *   { "bulletproof/claude-code-1": ["Yes, delete it"] }
 */
import Anthropic from '@anthropic-ai/sdk';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appById } from '../h2h/apps';
import { ARMS, author, BUILD_CAP_USD, readBuilds, release, type Arm } from '../h2h/author';
import { workRoot } from '../h2h/prepare';
import { renderH2H } from '../h2h/report';
import { extraApprovals, planPhase, readRuns, runPhase, type Phase } from '../h2h/run';

const MAX_CAP_USD = 250;
const runsFile = () => join(workRoot(), 'runs.jsonl');
const spent = () => [...readRuns(runsFile()), ...readBuilds()].reduce((n, r) => n + r.usd, 0);

function cap(argv: string[]): number {
  const i = argv.indexOf('--cap');
  const n = i < 0 ? NaN : Number(argv[i + 1]);
  if (!(n > 0 && n <= MAX_CAP_USD)) throw new Error(`This step costs money. Pass --cap <usd>, at most ${MAX_CAP_USD}. Spent so far: $${spent().toFixed(2)}.`);
  return n;
}

const PHASES: Phase[] = ['pilot', 'reliability', 'drift-untouched', 'drift-repaired'];
function phaseArg(v: string | undefined): Phase {
  if (!PHASES.includes(v as Phase)) throw new Error(`Phase must be one of ${PHASES.join(', ')}`);
  return v as Phase;
}
function buildArgs(argv: string[]) {
  const [app, arm, n] = argv;
  if (!ARMS.includes(arm as Arm)) throw new Error(`Arm must be one of ${ARMS.join(', ')}`);
  if (!['1', '2', '3'].includes(n ?? '')) throw new Error('Build must be 1, 2 or 3');
  return { app: appById(app ?? ''), arm: arm as Arm, build: Number(n) as 1 | 2 | 3 };
}

async function main([command, ...argv]: string[]) {
  switch (command) {
    case 'plan':
      return console.log(`${planPhase(phaseArg(argv[0])).length} runs`);
    case 'build':
    case 'repair': {
      const b = buildArgs(argv);
      if (spent() + BUILD_CAP_USD > cap(argv)) throw new Error(`A build may cost up to $${BUILD_CAP_USD}, and $${spent().toFixed(2)} is already spent: over the cap.`);
      return console.log(await author({ ...b, stage: command === 'build' ? 'initial' : 'repaired' }));
    }
    case 'release': {
      const b = buildArgs(argv);
      return console.log(await release(b.app, b.arm, b.build));
    }
    case 'run': {
      const phase = phaseArg(argv[0]);
      const capUsd = cap(argv);
      const client = new Anthropic();
      const r = await runPhase({
        phase,
        capUsd,
        create: (p) => client.beta.messages.create(p),
        out: runsFile(),
        onRun: (x, usd) => console.log(`${x.success ? 'ok  ' : 'FAIL'} ${x.app} ${x.arm}-${x.build} ${x.task} run ${x.run} ${x.failure ?? ''} (total $${usd.toFixed(2)})`),
      });
      return console.log(r);
    }
    case 'report': {
      const md = renderH2H(readRuns(runsFile()), readBuilds(), extraApprovals());
      mkdirSync(workRoot(), { recursive: true });
      writeFileSync(join(workRoot(), 'report.md'), md);
      return console.log(md);
    }
    default:
      throw new Error('Use: plan, build, release, repair, run or report. See the top of src/cli/h2h.ts.');
  }
}

main(process.argv.slice(2)).catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
