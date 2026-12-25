import type { AgentUsage } from '../agent';

/** Claude Opus 5.6 list prices in USD per million tokens, 2026-12-23. Cache writes are the 5-minute kind. */
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
export const costUsd = (t: AgentUsage) => (t.input * PRICE.input + t.output * PRICE.output + t.cacheRead * PRICE.cacheRead + t.cacheWrite * PRICE.cacheWrite) / 1e6;
