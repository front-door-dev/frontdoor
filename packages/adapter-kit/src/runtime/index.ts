/**
 * Framework-free browser runtime, shared by the Angular, Vue and Svelte adapters.
 * `@front-door/react` has its own copy of these modules; keep behavior changes in step.
 */
export { startFrontdoor, type FrontdoorRuntime, type FrontdoorRuntimeOptions, type FrontdoorStatus } from './start';
export { findRoute, LifecycleManager, matchRoute, type LifecycleOptions } from './lifecycle';
export { createExecutor, resolveElement, waitForSettle, ActionError, type ActionResult, type ExecutorOptions, type FieldError, type SettleOptions } from './executor';
export { domConfirm, maskValue, isIgnored, isSensitiveFieldName, type ConfirmFn, type ConfirmRequest } from './guardrails';
export { StateTracker, textOf, type StateTrackerOptions } from './state';
export { readPage, type ReadOptions } from './read';
export { installBridge, type FrontdoorWindowApi, type BridgeOptions } from './bridge';
