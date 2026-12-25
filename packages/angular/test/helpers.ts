import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyInjections, toPosix, type FrontdoorOptions } from '@front-door/adapter-kit/compiler';
import { analyzeAngular } from '../src/compiler';

/** Analyze an app given as files under `src/`. */
export async function analyze(files: Record<string, string>, options: FrontdoorOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'fd-ng-'));
  try {
    for (const [name, code] of Object.entries(files)) {
      const file = join(root, 'src', name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, code);
    }
    const result = await analyzeAngular(root, options);
    const tagged = (name: string) => {
      const file = `${toPosix(root)}/src/${name}`;
      return applyInjections(files[name]!, file, result.injections)?.code ?? files[name]!;
    };
    const tool = (name: string) => result.manifest.actions.find((a) => a.name === name);
    return { ...result, tagged, tool, names: result.manifest.actions.map((a) => a.name).sort() };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** One routed page with this template and class body. */
export const page = (template: string, body = '', extra = '') => ({
  'main.ts': `import { provideRouter } from '@angular/router';\nimport { Page } from './page';\nprovideRouter([{ path: '', component: Page }]);`,
  'page.html': template,
  'page.ts': `import { Component, inject, input, output, signal } from '@angular/core';\nimport { FormBuilder, Validators } from '@angular/forms';\n${extra}\n@Component({ selector: 'app-page', templateUrl: './page.html' })\nexport class Page {\n${body}\n}`,
});
