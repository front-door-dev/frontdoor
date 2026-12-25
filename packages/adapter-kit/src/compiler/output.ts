import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { AI_CATALOG_PATH, generateAiCatalog, MANIFEST_PATH, type Diagnostic } from '@front-door/core';
import type { FrontdoorOptions } from '@front-door/compiler';
import type { AppAnalysis } from './analyze';

export const MANIFEST_MODULE_ID = 'virtual:frontdoor/manifest';
export const COVERAGE_REPORT_FILENAME = 'frontdoor-coverage.json';
export const COVERAGE_PATH = '/.well-known/frontdoor/coverage.json';
/** Custom HMR event carrying the new manifest whenever it changes in dev. */
export const FRONTDOOR_HMR_EVENT = 'frontdoor:update';

/** Files Frontdoor publishes with the app, keyed by URL path. */
export function outputFiles(result: AppAnalysis, options: FrontdoorOptions): Map<string, string> {
  const files = new Map([
    [AI_CATALOG_PATH, JSON.stringify(generateAiCatalog(result.manifest, { origin: options.origin }), null, 2)],
    [MANIFEST_PATH, JSON.stringify(result.manifest, null, 2)],
  ]);
  if (options.coverageReport !== false) files.set(`/${COVERAGE_REPORT_FILENAME}`, JSON.stringify(result.coverage, null, 2));
  return files;
}

/** Write the published files into a build output folder. */
export async function writeOutput(outDir: string, result: AppAnalysis, options: FrontdoorOptions): Promise<void> {
  for (const [path, body] of outputFiles(result, options)) {
    const file = join(outDir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, body, 'utf8');
  }
}

/** Write the coverage report to the path given as `coverageReport`, if any. */
export async function writeCoverageReport(root: string, result: AppAnalysis, options: FrontdoorOptions): Promise<void> {
  if (typeof options.coverageReport !== 'string') return;
  const file = resolve(root, options.coverageReport);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(result.coverage, null, 2), 'utf8');
}

export const formatDiagnostic = (d: Diagnostic) => `[frontdoor] ${d.message}${d.source ? ` (${d.source.file}:${d.source.line})` : ''}`;

export const uncoveredError = (result: AppAnalysis, options: FrontdoorOptions): string | undefined =>
  options.failOnUncovered && result.coverage.uncovered.length > 0 ? `[frontdoor] Coverage check failed: ${result.coverage.uncovered.length} uncovered interactive element(s).` : undefined;
