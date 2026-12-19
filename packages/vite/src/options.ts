import type { AppInfo } from '@front-door/core';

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
}
