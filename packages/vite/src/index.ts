export const PACKAGE_NAME = '@front-door/vite';

export { frontdoor, MANIFEST_MODULE_ID, FRONTDOOR_HMR_EVENT } from './plugin';
export { collectSourceFiles } from './files';
export { analyzeProject, type AnalysisResult } from './analyze';
export type { FrontdoorOptions } from './options';
