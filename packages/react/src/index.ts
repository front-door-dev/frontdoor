export const PACKAGE_NAME = '@front-door/react';

export { FrontdoorProvider, type FrontdoorProviderProps } from './provider';
export { useFrontdoor, FrontdoorContext, type FrontdoorContextValue, type FrontdoorStatus } from './context';
export { findRoute, LifecycleManager, matchRoute, type LifecycleOptions } from './lifecycle';
export { createExecutor, resolveElement, waitForSettle, ActionError, type ActionResult, type ExecutorOptions, type FieldError, type SettleOptions } from './executor';
export { domConfirm, maskValue, isIgnored, isSensitiveFieldName, type ConfirmFn, type ConfirmRequest } from './guardrails';
export { StateTracker, textOf, type StateTrackerOptions } from './state';
export { readPage, type ReadOptions } from './read';
export { installBridge, type FrontdoorWindowApi, type BridgeOptions } from './bridge';
