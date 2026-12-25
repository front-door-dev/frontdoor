import { describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type { FrontdoorManifest } from '@front-door/core';
import { runAgent, type CreateMessage, type ToolHost } from '../src/agent';
import { toolsFromManifest } from '../src/frontdoor-tools';

type Msg = Anthropic.Beta.Messages.BetaMessage;

function msg(content: Msg['content'], stop: Msg['stop_reason'], usage: Partial<Msg['usage']> = {}): Msg {
  return {
    id: 'msg_x',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 10, ...usage },
  } as unknown as Msg;
}

const thinking = { type: 'thinking', thinking: '', signature: 'sig' } as unknown as Msg['content'][number];
const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input }) as unknown as Msg['content'][number];
const text = (t: string) => ({ type: 'text', text: t, citations: null }) as unknown as Msg['content'][number];

function host(results: Record<string, { content: string; isError?: boolean }>): ToolHost & { calls: [string, unknown][] } {
  const calls: [string, unknown][] = [];
  return {
    calls,
    tools: () => [{ name: 'search', description: 'Search', input_schema: { type: 'object', properties: {} } }],
    call: async (name, input) => {
      calls.push([name, input]);
      return results[name] ?? { content: `unknown tool ${name}`, isError: true };
    },
  };
}

describe('runAgent', () => {
  it('runs the tool loop, preserves assistant content verbatim and sums usage', async () => {
    const responses = [
      msg([thinking, toolUse('t1', 'search', { q: 'x' }), toolUse('t2', 'nope', {})], 'tool_use'),
      msg([text('Booked BK-ABC123')], 'end_turn'),
    ];
    const seen: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming[] = [];
    const create: CreateMessage = vi.fn(async (p) => {
      seen.push(structuredClone(p));
      return responses.shift()!;
    });
    const h = host({ search: { content: '{"ok":true}' } });

    const r = await runAgent({ create, host: h, task: 'Book a flight' });

    expect(r.stopReason).toBe('end_turn');
    expect(r.finalText).toBe('Booked BK-ABC123');
    expect(r.turns).toBe(2);
    expect(h.calls).toEqual([['search', { q: 'x' }], ['nope', {}]]);
    expect(r.toolCalls).toEqual([
      { name: 'search', input: { q: 'x' }, isError: false },
      { name: 'nope', input: {}, isError: true },
    ]);
    expect(r.usage).toEqual({ input: 200, output: 40, cacheRead: 100, cacheWrite: 20 });

    const second = seen[1]!;
    expect(second.messages[1]).toEqual({ role: 'assistant', content: [thinking, toolUse('t1', 'search', { q: 'x' }), toolUse('t2', 'nope', {})] });
    expect(second.messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't1', content: '{"ok":true}', is_error: false },
        { type: 'tool_result', tool_use_id: 't2', content: 'unknown tool nope', is_error: true },
      ],
    });
  });

  it('sends Opus 5.5 defaults: explicit effort, refusal fallbacks, cached tools', async () => {
    const create: CreateMessage = vi.fn(async () => msg([text('done')], 'end_turn'));
    await runAgent({ create, host: host({}), task: 'x' });
    const p = vi.mocked(create).mock.calls[0]![0];
    expect(p.model).toBe('claude-opus-5-5');
    expect(p.output_config).toEqual({ effort: 'medium' });
    expect(p.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(p.fallbacks).toBe('default');
    expect(p.tool_choice).toBeUndefined();
    expect(p.cache_control).toEqual({ type: 'ephemeral' });
    expect(p.thinking).toBeUndefined();
  });

  it('stops on refusal and on the turn limit without running tools', async () => {
    const refusal = vi.fn<CreateMessage>(async () => msg([], 'refusal'));
    expect((await runAgent({ create: refusal, host: host({}), task: 'x' })).stopReason).toBe('refusal');

    const looping = vi.fn<CreateMessage>(async () => msg([toolUse('t', 'search', {})], 'tool_use'));
    const h = host({ search: { content: 'ok' } });
    const r = await runAgent({ create: looping, host: h, task: 'x', maxTurns: 3 });
    expect(r.stopReason).toBe('max_turns');
    expect(r.turns).toBe(3);
    expect(h.calls).toHaveLength(3);
  });

  it('a max_tokens stop never runs a possibly truncated tool call', async () => {
    const create = vi.fn<CreateMessage>(async () => msg([toolUse('t', 'search', {})], 'max_tokens'));
    const h = host({ search: { content: 'ok' } });
    const r = await runAgent({ create, host: h, task: 'x' });
    expect(r.stopReason).toBe('max_tokens');
    expect(h.calls).toEqual([]);
  });
});

const manifest = {
  irVersion: 1,
  app: { name: 'Shop' },
  routes: [],
  actions: [
    { id: 'action:find', name: 'find', description: 'Find things', kind: 'form', routeId: 'home', bindingId: 'fd-a', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }, guardrails: {} },
    { id: 'action:pay', name: 'pay', description: 'Pay now', kind: 'click', routeId: 'pay', bindingId: 'fd-b', inputSchema: { type: 'object', properties: {} }, guardrails: { confirm: true, confirmMessage: 'Charge?' } },
  ],
} as unknown as FrontdoorManifest;

describe('toolsFromManifest', () => {
  it('declares every action plus frontdoor_state and frontdoor_read, stable and schema-faithful', () => {
    const tools = toolsFromManifest(manifest);
    expect(tools.map((t) => t.name)).toEqual(['find', 'pay', 'frontdoor_state', 'frontdoor_read']);
    expect(tools[0]).toMatchObject({ description: expect.stringContaining('Find things'), input_schema: manifest.actions[0]!.inputSchema });
    expect(tools[1]!.description).toMatch(/human must approve/i);
    expect(tools[2]!.input_schema).toEqual({ type: 'object', properties: {} });
    expect(tools[3]!.input_schema).toMatchObject({ type: 'object', properties: { section: { type: 'string' } } });
    expect(toolsFromManifest(manifest)).toEqual(tools);
  });
});
