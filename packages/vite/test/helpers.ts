import { fileURLToPath } from 'node:url';
import { build, type Rollup } from 'vite';
import { frontdoor, type FrontdoorOptions } from '../src/index';

export const MINI = fileURLToPath(new URL('./fixtures/mini', import.meta.url));

/** Build the fixture in memory and return the rollup output. */
export async function buildFixture(options: FrontdoorOptions = {}, input = 'src/manifest-probe.ts', root = MINI) {
  const out = (await build({
    root,
    logLevel: 'silent',
    configFile: false,
    plugins: [frontdoor({ app: { name: 'Mini Shop' }, ...options })],
    build: { write: false, minify: true, rollupOptions: { input: `${root}/${input}`, preserveEntrySignatures: 'strict' } },
  })) as Rollup.RollupOutput;
  return out;
}

export const chunkCode = (out: Rollup.RollupOutput) => out.output.filter((o): o is Rollup.OutputChunk => o.type === 'chunk').map((c) => c.code).join('\n');
export const asset = (out: Rollup.RollupOutput, fileName: string) => {
  const a = out.output.find((o): o is Rollup.OutputAsset => o.type === 'asset' && o.fileName === fileName);
  return a ? JSON.parse(String(a.source)) : undefined;
};
