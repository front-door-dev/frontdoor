import type { CreateMessage } from './agent';

/**
 * Rough token estimate (chars / 4) of what one request sends: system, tools
 * and the whole message history. Only for scripted runs, where no real model
 * reports usage; live runs use the API's own `usage`.
 */
export function estimateTokens(params: { system?: unknown; tools?: unknown; messages: unknown }): number {
  return Math.ceil(JSON.stringify({ system: params.system, tools: params.tools, messages: params.messages }).length / 4);
}

export function meter(create: CreateMessage) {
  const m = {
    requests: 0,
    estimatedInput: 0,
    estimatedOutput: 0,
    create: (async (params) => {
      m.requests++;
      m.estimatedInput += estimateTokens(params);
      const res = await create(params);
      m.estimatedOutput += Math.ceil(JSON.stringify(res.content ?? []).length / 4);
      return res;
    }) as CreateMessage,
  };
  return m;
}
