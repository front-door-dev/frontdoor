export const PACKAGE_NAME = '@front-door/vite';

export { frontdoor, MANIFEST_MODULE_ID, FRONTDOOR_HMR_EVENT, COVERAGE_REPORT_FILENAME, COVERAGE_PATH } from './plugin';
export {
  collectSourceFiles,
  analyzeProject,
  applyInjections,
  type AnalysisResult,
  type AnalyzeContext,
  type FrontdoorOptions,
  type CoverageReport,
  type CoverageMiss,
  type ExpectedMiss,
} from '@front-door/compiler';
