import type { AppInfo } from '@front-door/core';

export interface ExpectedMiss {
  /** Relative POSIX path (or suffix) of the file containing the intentionally uncovered element. */
  file: string;
  /** Optional element tag/component name (`div`, `Link`, ...). */
  element?: string;
  /** Optional 1-based line number. */
  line?: number;
  /** Why this element is intentionally not exposed as an agent tool. */
  reason: string;
}

export interface CoverageMiss {
  file: string;
  line: number;
  column: number;
  element: string;
  reason: string;
}

export interface CoverageReport {
  covered: number;
  ignored: number;
  expectedMisses: number;
  uncovered: CoverageMiss[];
}

export interface FrontdoorOptions {
  /** App name/description for the manifest and ai-catalog. Name defaults to package.json name. */
  app?: Partial<AppInfo>;
  /** Source directories to analyze, relative to the Vite root. Default ['src']. */
  srcDirs?: string[];
  /** Public origin used for absolute URLs in ai-catalog.json (e.g. https://shop.example). */
  origin?: string;
  /** Example user requests the app can satisfy (ai-catalog representativeQueries). */
  representativeQueries?: string[];
  /** Fail the build on extraction errors (default: warn). */
  strict?: boolean;
  /** Emit `frontdoor-coverage.json` (true by default in builds; pass a file path to also write on disk, or false to disable). */
  coverageReport?: boolean | string;
  /** Path to an `expected-misses.json` file (relative to project root) or inline list of intentional misses. */
  expectedMisses?: ExpectedMiss[] | string;
  /** Fail the build when `coverage.uncovered` has any unexplained misses (for CI conformance). */
  failOnUncovered?: boolean;
}
